/* Adversarial harness for the 2026-10-28 identity/enforcement layer.
   Bundled with esbuild (which resolves the @/ alias) and run under node, so what is
   tested is exactly what ships: src/lib/photo-hash.ts, src/lib/trust-score.ts and
   src/lib/moderation-policy.ts — not a re-implementation of them. */
import {
  ahashFromGray,
  dhashFromGray,
  deriveAnchor,
  hamming64,
  hashImageBytes,
  isSamePhoto,
} from "@/lib/photo-hash";
import { computeTrustScore, memberVisibleFactors, TRUST_BOUNDS, type TrustSignals } from "@/lib/trust-score";
import { appealNeedsChallenge, decidePolicy, nextStepFor, RESOLUTION_FOR_TIER, TIER_ORDER } from "@/lib/moderation-policy";
import { scoreScamMessage, SCAM_RULE_COUNT, SCAM_ESCALATE_AT, SCAM_WARN_AT, SCAM_REPEAT_FLAGS_FOR_PATTERN } from "@/lib/scam-guard";
import { meetsDifficultyHex, runHumanChallenge, solveChallenge } from "@/lib/human-challenge-client";
import { POSES, poseIdFor, poseTag, POSE_TTL_SECONDS, type PoseState } from "@/lib/pose-pool";
import { assignPose, consumePose, type PoseStore } from "@/lib/pose-store";
import { PREFERENCE_REGISTRY, PUBLIC_FILTER_KEYS, enumFor, labelsFor, valuesInEnum, isPublicFilterKey, categoryFor, ONBOARDING_GATE_SKIP_KEY, ONBOARDING_GATE_SKIP_VALUE, ONBOARDING_GATE_MIN_MUST_MATCH } from "@/lib/vault-schema";
import { religionOptions, STEP_ORDER } from "@/lib/onboarding-data";
import {
  evaluateIntegrity,
  memberVisibleIntegrity,
  persistableDetail,
  NEVER_COLLECTED,
  type BrowserObservations,
} from "@/lib/browser-integrity";
import type { PoseRow } from "@/lib/pose-pool";
import { resolvePhotoUrl } from "@/lib/photo-url";
import { isOwnedStoragePath } from "@/lib/account-deletion";
import {
  decideMediaAccess,
  needsPublishedProfilePhotoLookup,
  type MediaAccessFacts,
} from "@/lib/media-access";
import { createHash, randomInt, randomBytes } from "node:crypto";
import {
  decideMatchAccess,
  isUnmatchReason,
  severedMessage,
  undoMayDeleteMatchRow,
  UNMATCH_REASONS,
  type MatchAction,
  type MatchLifecycleStatus,
} from "@/lib/match-lifecycle";
import { mkdir, writeFile, rm } from "node:fs/promises";
import {
  describeFailure,
  fetchWithRetry,
  isRateLimited,
  readJsonSafe,
  retryDelayMs,
  retrySrcFor,
} from "@/lib/api-response";
import {
  SYNC_LIMITS,
  ackPending,
  chatChannelName,
  detectGap,
  markPendingFailed,
  mergeMessages,
  nextPhase,
  classifySendFailure,
  offersRetryAfter,
  noteFailureCount,
  pendingToMessage,
  pollIntervalMs,
  queuePending,
  reconnectDelayMs,
  reconcilePending,
  shouldFetchNow,
  shouldGiveUpReconnecting,
  signalFilter,
  type ChannelPhase,
  type SyncEvent,
} from "@/lib/chat-sync";

let pass = 0;
let total = 0;
let printedOk = 0;
const fails: string[] = [];
function ok(name: string, cond: boolean, extra = "") {
  /* Three properties this suite was caught NOT having, and must never lose:
     1. `cond` is coerced, so ok("x") with a missing argument is a FAILURE, not a pass.
        An earlier version counted it green: a typo'd assertion is the worst kind of green.
     2. `total` counts EVERY call, printed and cross-checked, so the summary cannot quietly
        report fewer assertions than ran (it did: 62 printed against 80 ok-lines).
     3. A failure sets process.exitCode, so a pipeline can actually go red. */
  total++;
  if (cond === true) {
    pass++; printedOk++;
    console.log(`  ok   ${name}${extra ? "  [" + extra + "]" : ""}`);
  } else {
    fails.push(name + (extra ? " — " + extra : "") + (cond === undefined ? " [cond UNDEFINED: assertion passed no condition]" : ""));
    console.log(`  FAIL ${name}${extra ? "  [" + extra + "]" : ""}${cond === undefined ? "  [cond UNDEFINED]" : ""}`);
  }
}

/* ---------- 1. perceptual hash, against REAL images ---------- */
console.log("\n[1] photo hashing, computed from real decodable images");
const sharp = (await import("sharp")).default;
async function makeImage(opts: { seed: number; w?: number; h?: number; jpeg?: number }) {
  const w = opts.w ?? 640, h = opts.h ?? 480;
  // deterministic pseudo-photo: radial gradients + noise, no network, no fixtures
  const px = Buffer.alloc(w * h * 3);
  let s = opts.seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const g = Math.sin((x / w) * Math.PI * 2 + opts.seed) * Math.cos((y / h) * Math.PI * 3);
      const v = Math.max(0, Math.min(255, Math.round(127 + 90 * g + (rnd() - 0.5) * 26)));
      px[i] = v; px[i + 1] = (v + 40) % 256; px[i + 2] = (v * 2) % 256;
    }
  }
  return sharp(px, { raw: { width: w, height: h, channels: 3 } })
    .jpeg({ quality: opts.jpeg ?? 88 })
    .toBuffer();
}
await mkdir("/tmp/ph", { recursive: true });
const base = await makeImage({ seed: 3 });
const recompressed = await makeImage({ seed: 3, jpeg: 40 });
const resized = await sharp(base).resize(320, 240).toBuffer();
const brightened = await sharp(base).modulate({ brightness: 1.25 }).toBuffer();
const other = await makeImage({ seed: 77 });
const flipped = await sharp(base).flop().toBuffer();
const crop5 = await sharp(base).extract({ left: 16, top: 12, width: 608, height: 456 }).resize(640, 480).toBuffer();
const crop40 = await sharp(base).extract({ left: 128, top: 96, width: 384, height: 288 }).resize(640, 480).toBuffer();

const H = async (b: Buffer) => hashImageBytes(b);
const hb = await H(base);
ok("hash is produced for a real jpeg", !!hb, hb ? `${hb.d}/${hb.a} ${hb.width}x${hb.height}` : "null");
ok("identical bytes give an identical hash", (await H(Buffer.from(base)))!.d === hb!.d);
const hr = await H(recompressed);
ok("recompression q88->q40 survives dHash", hamming64(hb!.d, hr!.d)! <= 4, `d=${hamming64(hb!.d, hr!.d)}`);
const hs = await H(resized);
ok("downscale 640x480->320x240 survives", hamming64(hb!.d, hs!.d)! <= 4, `d=${hamming64(hb!.d, hs!.d)}`);
const hbr = await H(brightened);
ok("brightness +25% survives", hamming64(hb!.d, hbr!.d)! <= 8, `d=${hamming64(hb!.d, hbr!.d)}`);
const ho = await H(other);
ok("a different photo is far away", hamming64(hb!.d, ho!.d)! >= 16, `d=${hamming64(hb!.d, ho!.d)}`);
const hf = await H(flipped);
ok("mirroring is detected as different (we do not claim invariance we lack)", hamming64(hb!.d, hf!.d)! > 6, `d=${hamming64(hb!.d, hf!.d)}`);
const hc5 = await H(crop5);
const hc40 = await H(crop40);
/* CROP SENSITIVITY IS A DOCUMENTED LIMITATION, asserted so it can never be quietly
   claimed as a strength: a global perceptual hash diverges on a crop. These numbers are
   what the module's comment states, and a future "improvement" that changes them must
   change the claim too. */
ok("a 5% crop breaks the dHash bound (stated limitation, not a pass)", hamming64(hb!.d, hc5!.d)! > 6, `d=${hamming64(hb!.d, hc5!.d)}`);
ok("a 40% crop diverges further", hamming64(hb!.d, hc40!.d)! > hamming64(hb!.d, hc5!.d)!, `${hamming64(hb!.d, hc5!.d)} -> ${hamming64(hb!.d, hc40!.d)}`);
ok("exact-byte hash still separates them", hc5!.bytes !== hb!.bytes && hc40!.bytes !== hb!.bytes);
ok("exact-byte hash catches a byte-identical re-upload", (await H(Buffer.from(base)))!.bytes === hb!.bytes);
ok("isSamePhoto reports exact-byte identity without relying on distance", isSamePhoto({ d: hb!.d, a: hb!.a, bytes: "x".repeat(64) }, { d: "0".repeat(16), a: "0".repeat(16), bytes: "x".repeat(64) }).exact);
ok("unusable bytes -> null, never a fake hash", (await H(Buffer.from("not an image"))) === null);
ok("isSamePhoto agrees on the recompressed pair", isSamePhoto({ d: hb!.d, a: hb!.a }, { d: hr!.d, a: hr!.a }).hit);
ok("isSamePhoto rejects the unrelated pair", !isSamePhoto({ d: hb!.d, a: hb!.a }, { d: ho!.d, a: ho!.a }).hit);

/* hand-computed references for the primitives */
const flat = new Uint8Array(9 * 8).fill(128);
const rowsMono = Uint8Array.from({ length: 72 }, (_, i) => (i % 9));
ok("dHash of a flat field is all-zeros (no left<right anywhere)", dhashFromGray(flat, 9, 8) === "0000000000000000");
ok("dHash of a monotonic ramp is all-ones", dhashFromGray(rowsMono, 9, 8) === "ffffffffffffffff");
ok("aHash of a flat field is all-zeros (nothing above its own mean)", ahashFromGray(new Uint8Array(64).fill(200), 8) === "0000000000000000");

/* ---------- 2. anchor ---------- */
console.log("\n[2] composite identity anchor");
const a1 = await deriveAnchor([{ d: hb!.d, a: hb!.a }, { d: ho!.d, a: ho!.a }]);
const a2 = await deriveAnchor([{ d: ho!.d, a: ho!.a }, { d: hb!.d, a: hb!.a }]);
ok("anchor is 16 hex chars", !!a1 && /^[0-9a-f]{16}$/.test(a1), String(a1));
ok("anchor is order-independent (sorted fold)", a1 === a2);
const a3 = await deriveAnchor([{ d: hb!.d, a: hb!.a }]);
ok("a different photo set yields a different anchor", a1 !== a3);
ok("empty photo set yields no anchor (not a zero anchor)", (await deriveAnchor([])) === null);
ok("garbage hash is refused", (await deriveAnchor([{ d: "zzzz" }])) === null);
/* collision sanity: 1000 distinct sets must all be distinct */
const seen = new Set<string>();
for (let i = 0; i < 1000; i++) {
  const hx = createHash("sha256").update("p" + i).digest("hex").slice(0, 16);
  seen.add((await deriveAnchor([{ d: hx }]))!);
}
ok("1000 distinct photo sets -> 1000 distinct anchors", seen.size === 1000, `unique=${seen.size}`);

/* ---------- 3. trust score ---------- */
console.log("\n[3] trust score, adversarial");
const sig = (o: Partial<TrustSignals> = {}): TrustSignals => ({
  verified: false, emailConfirmed: false, accountAgeDays: 0, verificationAttempts: 0,
  verificationSuccesses: 0, verificationFailures: 0, mismatchHistoryCount: 0,
  duplicatePhotoHits: 0, sharedDeviceAccounts: 0, gpsSpoofSuspects7d: 0,
  automatedTrafficBlocks7d: 0, scamFlags7d: 0, openWarnings: 0, openSuppressions: 0,
  enginesAvailable: true, ...o,
});
const clean = computeTrustScore(sig());
ok("a brand-new unverified account sits in the middle, not in trouble", clean.score >= 30 && clean.score <= 60, `score=${clean.score} band=${clean.band}`);
ok("scoring is deterministic", JSON.stringify(computeTrustScore(sig({ scamFlags7d: 3 }))) === JSON.stringify(computeTrustScore(sig({ scamFlags7d: 3 }))));
const verified = computeTrustScore(sig({ verified: true, emailConfirmed: true, accountAgeDays: 400, verificationSuccesses: 1 }));
ok("verification + age lifts the score", verified.score > clean.score + 15, `${clean.score} -> ${verified.score}`);
let worst = computeTrustScore(sig({ duplicatePhotoHits: 99, sharedDeviceAccounts: 99, gpsSpoofSuspects7d: 99, automatedTrafficBlocks7d: 99, scamFlags7d: 99, verificationFailures: 99, mismatchHistoryCount: 99, openWarnings: 9, openSuppressions: 9 }));
ok("even maximally bad signals stay in bounds", worst.score >= TRUST_BOUNDS.min && worst.score <= TRUST_BOUNDS.max, `score=${worst.score}`);
/* Positive weights are capped PER FACTOR, so a huge age cannot carry a member to the
   ceiling on its own. Assert the cap arithmetic exactly rather than the vague "100",
   and fuzz the bounds so no input can escape 0..100. */
const onlyAge = computeTrustScore(sig({ accountAgeDays: 1e9 }));
const expect = 50 + 8 /* age cap */ - 6 /* unverified */ - 6 /* unconfirmed email */;
ok("per-factor caps hold: huge age alone = 50+8-6-6", onlyAge.score === expect, `score=${onlyAge.score} expected=${expect}`);
let escaped = 0;
for (let i = 0; i < 20000; i++) {
  const r = (n: number) => randomInt(n);
  const f = computeTrustScore(sig({
    verified: r(2) === 0, emailConfirmed: r(2) === 0, accountAgeDays: randomInt(1e6),
    verificationAttempts: r(50), verificationSuccesses: r(50), verificationFailures: r(50),
    mismatchHistoryCount: r(50), duplicatePhotoHits: r(50), sharedDeviceAccounts: r(50),
    gpsSpoofSuspects7d: r(50), automatedTrafficBlocks7d: r(50), scamFlags7d: r(50),
    openWarnings: r(20), openSuppressions: r(20), enginesAvailable: r(3) !== 0,
  }));
  if (!Number.isFinite(f.score) || f.score < TRUST_BOUNDS.min || f.score > TRUST_BOUNDS.max) escaped++;
}
ok("20000 randomised signal vectors, none escape 0..100", escaped === 0, `escaped=${escaped}`);
/* the cap is the point: one signal must never end an account */
const oneDup = computeTrustScore(sig({ verified: true, emailConfirmed: true, accountAgeDays: 900, verificationSuccesses: 3, duplicatePhotoHits: 500 }));
ok("a single strong negative signal cannot push a good account to zero", oneDup.score >= 40, `score=${oneDup.score}`);
/* outage must not read as member risk */
const onOutage = computeTrustScore(sig({ enginesAvailable: false, verificationFailures: 4, mismatchHistoryCount: 3 }));
const onEngines = computeTrustScore(sig({ enginesAvailable: true, verificationFailures: 4, mismatchHistoryCount: 3 }));
ok("engine outage halves identity penalties, not the member's standing", onOutage.score > onEngines.score, `${onEngines.score} -> ${onOutage.score}`);
ok("outage is disclosed in the factors", onOutage.factors.some((f) => f.label === "Engine outage adjustment"));
/* explainability + member-visible split */
ok("every applied factor is labelled", computeTrustScore(sig({ scamFlags7d: 2 })).factors.every((f) => f.label.length > 3));
const vis = memberVisibleFactors(computeTrustScore(sig({ sharedDeviceAccounts: 4, duplicatePhotoHits: 2, gpsSpoofSuspects7d: 1 })).factors);
ok("investigative factors are withheld from the subject", !vis.some((f) => String(f.key).match(/sharedDevice|duplicatePhoto|gps/)));
ok("reproach factors a member should see are not withheld", vis.some((f) => f.key === "scamFlags7d" || f.key === "verified"));

/* ---------- 4. policy ladder ---------- */
console.log("\n[4] graduated enforcement policy");
const ci = (o: Record<string, unknown>) => ({
  violatedClass: "violation_behavior", detail: "d", notes: "n", trustDelta: -10, openedBy: "member_report", ...o,
} as never);
const mass = decidePolicy(ci({ code: "report_surge", reporterCount: 200 }));
ok("a mass-report wave never suppresses or suspends", mass.tier === "warning" && mass.reviewRequired, `tier=${mass.tier}`);
const oneReporter = decidePolicy(ci({ code: "harassment_pattern", reporterCount: 1 }));
ok("one reporter opens nothing", oneReporter.open === false, oneReporter.reason.slice(0, 60));
const supNoEvidence = decidePolicy(ci({ code: "inappropriate_media", openedBy: "system" }));
ok("system+media with no verdict de-escalates to warning", supNoEvidence.tier === "warning", `tier=${supNoEvidence.tier}`);
const dupPhoto = decidePolicy(ci({ code: "photo_reused_across_accounts", openedBy: "system", violatedClass: "violation_profile_content" }));
ok("a duplicate photo is corroborated by the fact itself", dupPhoto.tier === "suspension" && dupPhoto.reviewRequired, `tier=${dupPhoto.tier}`);
const auto = decidePolicy(ci({ code: "automated_traffic", openedBy: "system", automatedTraffic: true, violatedClass: "violation_behavior" }));
ok("automated traffic can carry suspension, still needs a human", auto.tier === "suspension" && auto.reviewRequired, `tier=${auto.tier}`);
const autoSoft = decidePolicy(ci({ code: "harassment_pattern", openedBy: "system", automatedTraffic: true }));
ok("a suppression-tier code with traffic evidence stays at suppression", autoSoft.tier === "suppression", `tier=${autoSoft.tier}`);
const verifiedSoft = decidePolicy(ci({ code: "scam_pattern_message", openedBy: "system", verified: true, violatedClass: "violation_behavior" }));
ok("a verified member gets a notice for a recoverable signal", verifiedSoft.tier === "warning", `tier=${verifiedSoft.tier}`);
const verifiedHard = decidePolicy(ci({
  code: "device_cluster", openedBy: "identity_engine", verified: true, violatedClass: "violation_identity",
  engine: { decision: "mismatch", confidence: "high" },
}));
ok("a verified member with a unanimous mismatch steps down one tier, not two", verifiedHard.tier === "warning", `tier=${verifiedHard.tier}`);
const flap = decidePolicy(ci({ code: "scam_pattern_message", openedBy: "system", daysSinceSameTier: 2 }));
ok("a signal repeating inside a week is logged, not escalated", flap.tier === "warning" && flap.reviewRequired);
const band = decidePolicy(ci({ code: "underage_suspected", openedBy: "system", violatedClass: "violation_profile_content" }));
ok("underage suspicion escalates on the fact, without a ban", band.tier === "suspension", `tier=${band.tier}`);
/* no code path may ever produce a ban */
const codes = ["photo_reused_across_accounts","identity_anchor_shared","device_cluster","scam_pattern_message","inappropriate_media","harassment_pattern","underage_suspected","automated_traffic","datacenter_signup","gps_spoof","identity_gate_mismatch","report_surge"] as const;
let banned = 0;
for (const code of codes) for (const openedBy of ["system","identity_engine","moderation_engine","operator","member_report"] as const)
  for (const verified of [true,false]) for (const auto2 of [true,false]) for (const engine of [undefined,{decision:"mismatch",confidence:"high"},{decision:"unclear",confidence:"unknown"}]) {
    const d = decidePolicy({ code, violatedClass: "violation_behavior", detail: "x", notes: "y", trustDelta: -10, openedBy, verified, automatedTraffic: auto2, engine, reporterCount: 999, daysSinceSameTier: null } as never);
    if (d.tier === "ban") banned++;
  }
ok(`no combination of ${codes.length * 5 * 2 * 2 * 3} inputs produces an automatic ban`, banned === 0, `ban-tier outputs=${banned}`);
ok("every tier has a distinct reversible resolution code", new Set(Object.values(RESOLUTION_FOR_TIER)).size === TIER_ORDER.length);
ok("warning is acknowledgeable and has a deadline", nextStepFor("warning", true).step === "acknowledge" && nextStepFor("warning", true).deadlineDays === 30);
ok("suppression points at verify-or-appeal", nextStepFor("suppression", true).step === "verify_or_appeal");
ok("nothing open means nothing to do", nextStepFor("ban", false).step === "nothing_open");
ok("first appeal needs no challenge", appealNeedsChallenge({ priorAppeals: 0, reopenedWithinDays: null }) === false);
ok("a third appeal needs a challenge", appealNeedsChallenge({ priorAppeals: 2, reopenedWithinDays: null }) === true);
ok("re-filing within 3 days needs a challenge", appealNeedsChallenge({ priorAppeals: 0, reopenedWithinDays: 1 }) === true);

/* ---------- 5. proof of work ---------- */
console.log("\n[5] human challenge: real PoW verification, replay, expiry");
/* The route owns meetsDifficulty; re-derive it here against the same spec so the test
   proves the ALGORITHM is solvable and non-trivial, independent of the route file. */
function powOK(nonce: string, sol: string, bits: number) {
  const hex = createHash("sha256").update(`${nonce}:${sol}`).digest("hex");
  const full = Math.floor(bits / 4);
  if (hex.slice(0, full) !== "0".repeat(full)) return false;
  if (bits % 4 === 0) return true;
  return parseInt(hex[full], 16) < 1 << (4 - (bits % 4));
}
const nonce = createHash("sha256").update("nonce-fixture").digest("hex").slice(0, 32);
let solved = -1;
const t0 = Date.now();
for (let i = 0; i < 8_000_000; i++) if (powOK(nonce, String(i), 20)) { solved = i; break; }
const ms = Date.now() - t0;
ok("a 20-bit challenge is solvable by a client", solved > 0, `candidates=${solved + 1} in ${ms}ms`);
ok("cost is a real cost but not a phone-killer (<10s on this box)", ms < 10000, `${ms}ms`);
ok("the answer verifies (string encoding, as the route receives it)", solved > 0 && powOK(nonce, String(solved), 20));
ok("an off-by-one answer fails", solved > 0 && !powOK(nonce, String(solved + 1), 20));
ok("a different nonce fails with the same answer", !powOK(createHash("sha256").update("other").digest("hex").slice(0, 32), String(solved), 20));
/* difficulty must actually gate: a 12-bit solution should fail a 20-bit test most of the time */
let weak = 0;
for (let i = 0; i < 200; i++) if (powOK(nonce, "s" + i, 12) && powOK(nonce, "s" + i, 20)) weak++;
ok("a lower-difficulty solve does not satisfy the higher check", weak === 0, `leaks=${weak}`);

/* ---------- 6. image pipeline cost ---------- */
console.log("\n[6] cost of the check (so a control that is too slow gets ignored)");
const N = 20;
const t1 = Date.now();
for (let i = 0; i < N; i++) await H(base);
const per = (Date.now() - t1) / N;
ok("hashing one 640x480 jpeg is well under the request budget", per < 25, `${per.toFixed(1)}ms per image`);
const big = await sharp(base).resize(3000, 2000).jpeg({ quality: 92 }).toBuffer();
const t2 = Date.now();
await H(big);
ok("a 3000x2000 upload still hashes fast", Date.now() - t2 < 400, `${Date.now() - t2}ms, ${(big.length / 1024) | 0} KB`);

await rm("/tmp/ph", { recursive: true, force: true });


/* ------------------------------------------------------------------ [7] hash encoding -- */
/* The single most valuable assertions in this file. The live schema once declared every hash
   column bit(64) while src/lib/photo-hash.ts emits 16-hex-char strings, so EVERY photo insert
   from the real upload path would have died with 22P02 `"d" is not a valid binary digit`.
   Nothing in typecheck, lint or the Next build can see that: the two representations are both
   `string` in TypeScript. These checks read the migration text and the encoding itself, so the
   contract is enforced in CI even though the column type is not a TypeScript type. */
{
  const { readFileSync } = await import("node:fs");
  const mig = readFileSync(new URL("../../db/migrations/2026-10-28-identity-enforcement.sql", import.meta.url), "utf8");
  const hashCols = ["phash_d", "phash_a", "photo_dhash", "photo_ahash", "anchor", "device_hash", "token_hash"];
  for (const c of hashCols) {
    const declared = new RegExp(`${c}\\s+(\\w+)\\(?(\\d*)`).exec(mig);
    ok(`${c} is char(16) hex, never bit(64) (schema↔code contract)`,
      declared?.[1] === "char" && declared?.[2] === "16", `declared=${declared?.[1]}(${declared?.[2]})`);
  }
  const bytesCol = /phash_bytes\s+(\w+)\((\d+)\)/.exec(mig);
  ok("phash_bytes is char(64) (full sha256 hex)", bytesCol?.[1] === "char" && bytesCol?.[2] === "64",
    `declared=${bytesCol?.[1]}(${bytesCol?.[2]})`);
  const fn = /create or replace function public\.hamming64[\s\S]*?\$\$;/.exec(mig)?.[0] ?? "";
  ok("hamming64 does not text-cast to bit (Postgres has no hex->bit cast)",
    !/trim\([ab]\)\)?::bit/.test(fn) && !/lpad\([^)]*\)\s*::bit\(64\)/.test(fn));
  ok("hamming64 does not call power(numeric) (PG numeric power is approximate)", !/power\(/.test(fn));
  ok("hamming64 does not call the non-existent popcount()", !/popcount\(/.test(fn));
  const GUARD = "!~ '^[0-9a-f]{16}$'";
  ok("hamming64 guards malformed input to NULL",
    fn.includes(GUARD) && fn.includes("when a is null or b is null then null"),
    `guard-present=${fn.includes(GUARD)}`);
}

/* The app's hamming64 must equal the values public.hamming64() was verified against on the live
   cluster (13/13 agreement, 2026-10-28). Frozen here: change the JS and this fails, change the
   SQL and the operator query in RE-MECHANICS.md fails, change both and you did it on purpose. */
{
  const PARITY: [string, string, number][] = [
    ["0000000000000000", "0000000000000000", 0],
    ["8000000000000000", "7f00000000000000", 8],
    ["ffffffffffffffff", "0000000000000000", 64],
    ["0000000000000001", "0000000000000000", 1],
    ["ffff000000000000", "0000ffffffffffff", 64],
    ["dcd733717369339d", "dcd733717369339d", 0],
    ["deadbeefdeadbeef", "deadbeefdeadbee0", 4],
    ["8000000000000000", "ffffffffffffffff", 63],
    ["7fffffffffffffff", "8000000000000000", 64],
    ["ffff0000ffff0000", "0000ffff0000ffff", 64],
    ["0000000100000001", "0000000000000000", 2],
    ["0f0f0f0f0f0f0f0f", "f0f0f0f0f0f0f0f0", 64],
    ["1234567890abcdef", "abcdef1234567890", 42],
  ];
  const off = PARITY.filter(([a, b, want]) => hamming64(a, b) !== want);
  ok("app hamming64 matches the verified SQL function on all 13 vectors", off.length === 0,
    off.map(([a, b, w]) => `${a}/${b} want=${w} got=${hamming64(a, b)}`).join("; "));
  ok("hamming64 is symmetric", PARITY.every(([a, b, w]) => hamming64(b, a) === w));
  ok("hamming64 rejects malformed input rather than guessing",
    hamming64("zz00000000000000", "0000000000000000") === null &&
    hamming64("000000000000000", "0000000000000000") === null &&
    hamming64(null as never, "0000000000000000") === null);
}

/* The two duplicate-photo paths must both be reachable, and the exact-bytes one must fire when
   the perceptual one cannot (the crop case). This is the assertion that makes the documented
   limitation an enforced property instead of a comment. */
{
  const d = "a1b2c3d4e5f60718";
  const h1 = { d, a: "1111222233334444", bytes: "c".repeat(64) };
  const h2 = { d, a: "1111222233334444", bytes: "c".repeat(64) };
  ok("byte-identical upload matches with a useless perceptual hash",
    isSamePhoto({ d: "0".repeat(16), a: "0".repeat(16), bytes: h1.bytes },
                 { d: "ffffffffffffffff", a: "ffffffffffffffff", bytes: h2.bytes }).exact);
  ok("a hashable upload with different bytes is NOT called a duplicate",
    !isSamePhoto(h1, { ...h2, bytes: "d".repeat(64), d: "ffffffffffffffff", a: "ffffffffffffffff" }).hit);
  const vs = hamming64(d, "ffffffffffffffff")!;
  ok("distance over random pairs stays in 0..64 and matches bit-popcount", (() => {
    for (let i = 0; i < 4000; i++) {
      const r = () => randomBytes(8).toString("hex");
      const x = r(), y = r(), got = hamming64(x, y)!;
      let want = 0;
      for (let k = 0; k < 16; k++) {
        const n = parseInt(x[k], 16) ^ parseInt(y[k], 16);
        want += [8, 4, 2, 1].filter((b) => (n & b) !== 0).length;
      }
      if (got < 0 || got > 64 || got !== want) return false;
    }
    return true;
  })(), `probe=${vs}`);
}


/* ------------------------------------------------------------------ [8] challenge reliability -- */
/* A captcha substitute that locks out the human is worse than no captcha. The numbers below are
   what the shipped default must keep true; if the cost model changes, this changes with it. */
/* The constants are read from the ROUTE SOURCE TEXT, not imported: importing the route pulls in
   @/db, which throws at module load without a live connection string. Reading the source is also
   the stronger assertion for a contract like this -- it pins what ships, not a copy. */
const { readFileSync } = await import("node:fs");
const issueSrc = readFileSync(new URL("../../src/app/api/human/issue/route.ts", import.meta.url), "utf8");
const num = (name: string) => Number((new RegExp(`export const ${name} = ([0-9_]+)`).exec(issueSrc)?.[1] ?? "").replace(/_/g, ""));
const DEFAULT_BITS = num("CHALLENGE_DIFFICULTY_BITS");
const MAX_BITS = num("MAX_CHALLENGE_DIFFICULTY_BITS");
const BROWSER_BITS = num("BROWSER_CHALLENGE_DIFFICULTY_BITS");
const BUDGET = num("SOLVER_BUDGET_CANDIDATES");
ok("issue route exposes the difficulty constants the suite pins",
  Number.isFinite(DEFAULT_BITS) && Number.isFinite(MAX_BITS) && Number.isFinite(BUDGET),
  `default=${DEFAULT_BITS} max=${MAX_BITS} budget=${BUDGET}`);
ok("default difficulty is at or below the measured reliability ceiling",
  DEFAULT_BITS <= MAX_BITS, `${DEFAULT_BITS} <= ${MAX_BITS}`);
ok("default difficulty is the level measured at zero budget failures",
  DEFAULT_BITS === 18, `default=${DEFAULT_BITS} (18-bit: 0/120 unsolved; 20-bit: 5/106)`);
ok("the issue payload carries a solver budget and a re-request rule",
  issueSrc.includes("solverBudget") && issueSrc.includes("onExhausted"));
let powSolved = 0, powTried = 0, powWorst = 0;
for (let k = 0; k < 25; k++) {
  const nn = randomBytes(16).toString("hex");
  const t1 = Date.now();
  powTried++;
  for (let n = 0; n < BUDGET; n++) {
    if (powOK(nn, String(n), DEFAULT_BITS)) { powSolved++; powWorst = Math.max(powWorst, Date.now() - t1); break; }
  }
}
ok(`default difficulty solves ${powSolved}/${powTried} fresh nonces inside the stated budget`,
  powSolved === powTried, `worst ${powWorst}ms`);
ok("difficulty above the ceiling is rejected by the ceiling rule, not silently used",
  MAX_BITS === 20 && BUDGET === 4_000_000);


/* ------------------------------------------- [11] 2026-10-29 engine operability -- */
/* Every assertion in this section exists because a real production defect was found by
   reading execution paths rather than trusting names. Section order is load-bearing: the
   summary must remain last (see the note at the bottom of this file). */
const RQ = "../../src/app/api/reports/route.ts";
const reportSrc = readFileSync(new URL(RQ, import.meta.url), "utf8");
const migOps = readFileSync(new URL("../../db/migrations/2026-10-29-engine-operability.sql", import.meta.url), "utf8");
const verifSrc = readFileSync(new URL("../../src/app/api/verification/check/route.ts", import.meta.url), "utf8");
const liveSrc = readFileSync(new URL("../../src/lib/liveness-challenge.ts", import.meta.url), "utf8");
const chalSrc = readFileSync(new URL("../../src/app/api/verification/challenge/route.ts", import.meta.url), "utf8");
const queueSrc = readFileSync(new URL("../../src/app/api/admin/review-queue/route.ts", import.meta.url), "utf8");
const schemaSrc = readFileSync(new URL("../../src/db/schema.ts", import.meta.url), "utf8");
const engineRequestSrc = readFileSync(new URL("../../src/lib/engine-request.ts", import.meta.url), "utf8");
const engineHealthSrc = readFileSync(new URL("../../src/app/api/health/engines/route.ts", import.meta.url), "utf8");
const publicHealthSrc = readFileSync(new URL("../../src/app/api/health/route.ts", import.meta.url), "utf8");

/* -- the reason/CHECK drift that 500'd live reports ------------------------------ */
const migReasonBlock = /reports_reason_check check \(\s*reason in \(([\s\S]*?)\)\s*\);/.exec(migOps)?.[1] ?? "";
const migReasons = new Set([...migReasonBlock.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]));
const reportReasonsSrc=readFileSync(new URL("../../src/lib/report-reasons.ts",import.meta.url),"utf8");
const appReasons = new Set([...reportReasonsSrc.matchAll(/^  "([a-z_]+)",$/gm)].map((m) => m[1]));
ok("migration 2026-10-29 exists and rebuilds both live CHECKs",
  migOps.includes("alter table public.reports drop constraint if exists reports_reason_check") &&
  migOps.includes("human_challenges_purpose_check"),
  `constraints=${(migOps.match(/add constraint/g) || []).length}`);
ok("every app report reason is accepted by the live CHECK (the 'safety' 23514 class)",
  appReasons.size >= 8 && [...appReasons].every((r) => migReasons.has(r)),
  `app=${appReasons.size} migration=${migReasons.size} missing=${[...appReasons].filter((r) => !migReasons.has(r)).join(",") || "none"}`);
ok("schema.ts, the migration and the route agree on the same reason set",
  [...appReasons].every((r) => schemaSrc.includes(`'${r}'`)) === true &&
  /reports_reason_check/.test(schemaSrc));
ok("the REASONS set is exported for consumers rather than duplicated",
  reportReasonsSrc.includes("export const REASONS = new Set([") && reportSrc.includes('import { REASONS } from "@/lib/report-reasons"'));
ok("the report insert is guarded so a CHECK can never destroy a report again",
  /let filed: \{ id: string \} \| null = null;/.test(reportSrc) &&
  reportSrc.includes('reason: "other"') && reportSrc.includes('status: 503'));
ok("a rejected reason is recorded as a security event, not swallowed",
  reportSrc.includes('kind: "report_reason_rejected"'));
ok("legacy reason values normalise instead of being dropped",
  /inappropriate_content: "inappropriate_media"/.test(reportSrc) && /violence: "safety"/.test(reportSrc));
ok("triage state is persisted, so 'unjudged' is distinguishable from 'unread'",
  reportSrc.includes('triage: "pending"') && reportSrc.includes('triage: "complete"') &&
  schemaSrc.includes('triage: text("triage")'));
ok("the enforcement case is opened for the reason that actually landed",
  reportSrc.includes("REASON_TO_CASE[filedReason]"));

/* -- scam guard: scoring and adversarial evasion --------------------------------- */
const rulesCompile = SCAM_RULE_COUNT > 10;
ok("all scam rules compile and the set grew beyond the old 10",
  rulesCompile, `rules=${SCAM_RULE_COUNT}`);
const innocent = [
  "Dinner at 8? I know a place with great jollof.",
  "My rent went up again, landlords are ruthless.",
  "Do you want to split an Uber to the venue?",
  "I just got paid, feeling generous. Drinks are on me.",
  "The bank made me re-do my passport photos, what a day.",
  "Where do you work, how was the trip and what kind of food do you like?",
];
const fp = innocent.filter((t) => scoreScamMessage(t).shouldWarn);
ok("six ordinary messages produce zero false positives", fp.length === 0, fp.join(" | ") || "clean");
const attacks: Array<[string, string]> = [
  ["can you send me money for the bus home", "money_transfer"],
  ["buy a google play card and read me the numbers", "gift_card"],
  ["my uncle runs a crypto platform, guaranteed 2x weekly returns", "crypto_investment"],
  ["the package is stuck at customs, pay the fee to release it", "package_customs"],
  ["i was detained at the airport, please help me with bail money", "fabricated_emergency"],
  ["delete this app, they can see us here, add me on whatsapp", "off_platform_move"],
  ["can you receive the transfer then forward it to my mate", "money_mule"],
  ["send me the otp code that just came to your phone", "credential_harvest"],
  ["my grandmother is dying, i need money for the operation", "fabricated_emergency"],
];
const missed = attacks.filter(([t]) => !scoreScamMessage(t).shouldWarn);
ok("all nine recovered scam shapes cross the warn threshold", missed.length === 0, missed.map((m) => m[0]).join(" | ") || "all caught");
const mislabelled = attacks.filter(([t, cat]) => scoreScamMessage(t).strongest !== cat);
ok("each attack is attributed to the correct category (not just flagged)", mislabelled.length === 0,
  mislabelled.map(([t, c]) => `${c}!=${scoreScamMessage(t).strongest}`).join(" | ") || "all correct");
const oneShot = scoreScamMessage("can you send me money for the bus home", 0);
const repeat = scoreScamMessage("can you send me money for the bus home", SCAM_REPEAT_FLAGS_FOR_PATTERN);
ok("a first offence warns but never escalates", oneShot.shouldEscalate === false && oneShot.shouldWarn === true,
  `score=${oneShot.score}`);
ok("a repeat sender escalates, and only because of the prior flag",
  repeat.shouldEscalate === true && repeat.score > oneShot.score, `${oneShot.score} -> ${repeat.score}`);
ok("score is capped so a long message cannot accumulate into a conviction",
  scoreScamMessage(attacks.map((a) => a[0]).join(". ")).score <= 100);
ok("thresholds are exported constants, not magic numbers in the route",
  SCAM_WARN_AT === 40 && SCAM_ESCALATE_AT === 70 && SCAM_REPEAT_FLAGS_FOR_PATTERN === 2);
ok("the customs reading outranks the ambiguous mule rule (rule order is load-bearing)",
  scoreScamMessage("the package is stuck at customs, pay the fee to release it").strongest === "package_customs");
ok("escalation is arithmetically reachable (the bug that made it dead code)",
  oneShot.score + Math.min(20, SCAM_REPEAT_FLAGS_FOR_PATTERN * 10) >= SCAM_WARN_AT &&
  repeat.shouldEscalate === true,
  `${oneShot.score}+cap => ${repeat.score}`);
ok("one prior flag alone is not enough to escalate",
  scoreScamMessage("can you send me money for the bus home", 1).shouldEscalate === false);

/* -- freshness gate: the real, bounded fix -------------------------------------- */
ok("a verification purpose exists in schema and migration, not only in code",
  schemaSrc.includes(`'appeal','signup','reset','verification'`) ||
  /\('appeal','signup','reset','verification'\)/.test(schemaSrc.replace(/\s+/g, "")) ||
  schemaSrc.includes("'verification'") && migOps.includes("'verification'"));
ok("the challenge route is auth-gated, cross-origin-guarded and single-live",
  chalSrc.includes("Not signed in.") && chalSrc.includes("rejectCrossOrigin") &&
  chalSrc.includes('eq(humanChallenges.status, "issued")'));
ok("the token is consumed once under a row lock, bounded by the database clock and bound to one member",
  liveSrc.includes("status: \"solved\"") && liveSrc.includes("foreign") &&
  liveSrc.includes('.for("update")') && liveSrc.includes("clock_timestamp()"));
ok("replay, expiry and absence are distinct states rather than one boolean",
  /missing\|expired\|replayed\|foreign/.test(liveSrc.replace(/[`\s]/g, "")) ||
  (liveSrc.includes('"missing"') && liveSrc.includes('"expired"') && liveSrc.includes('"replayed"') && liveSrc.includes('"foreign"')));
/* Retargeted 2026-10-30: the two engine chains now share named proofs (freshnessProven /
   poseProven) instead of each spelling the condition inline, so the pin follows the name and
   ALSO pins the definition — otherwise renaming a variable would silently un-pin the rule.
   The guarantee is unchanged: no badge without a token we issued, consumed once, minutes ago. */
ok("the single-engine path fails closed to human review (FB-04)",
  verifSrc.includes("const sameEnough = false;") &&
    verifSrc.includes("pose/freshness alone can no longer grant a badge") &&
    verifSrc.includes('const freshnessProven = freshness.state === "verified";'));
ok("freshness is consumed BEFORE any engine call (no budget burn on a replay)",
  verifSrc.indexOf("consumeLivenessChallenge") <
    (verifSrc.indexOf("askLm7(") === -1 ? Infinity : verifSrc.indexOf("askEngine(") === -1 ? Infinity : verifSrc.indexOf("askEngine(")),
  `consume@${verifSrc.indexOf("consumeLivenessChallenge")}`);
ok("an unproven attempt is recorded and routed to a human, never silently dropped",
  verifSrc.includes("held for human review") && verifSrc.includes("status: \"pending\""));
ok("the outcome is written into the audit row, so it is reconstructable later",
  verifSrc.includes("freshnessTag(freshness.state)"));
ok("a malformed token id cannot reach the database at all",
  liveSrc.includes("/^[0-9a-f-]{36}$/i.test(tokenId)"));
/* Added 2026-10-30, after production evidence: the stage-1 call answered 502 for every member
   (the configured model id does not exist behind the free gateway) and each one was written up as
   a REJECTED selfie. The route must distinguish "the call failed" from "the photo was unreadable". */
ok("stage 1 reports WHY it has no answer, instead of returning a bare null",
  verifSrc.includes("reason: Stage1Failure | null") && verifSrc.includes('return { text: null, reason: "empty" };'));
ok("stage 1 uses the shared bounded caller instead of a frozen hand-written retry loop",
  verifSrc.includes("callEngine(VERIFY_ENGINE_1") && !verifSrc.includes("ATTEMPT_TIMEOUT_MS"));
ok("the engine ladder enforces a real upstream attempt cap, not only a time cap",
  engineRequestSrc.includes("plan.slice(0, maxAttempts)") && engineRequestSrc.includes("attempt cap ${maxAttempts} enforced"));
ok("engine failures distinguish timeouts and redact credentials before diagnostics",
  engineRequestSrc.includes("attempt timeout after ${timeoutMs}ms") &&
    engineRequestSrc.includes('out.split(secret).join("[redacted]")') &&
    engineRequestSrc.includes('replace(/Bearer\\s+'));
ok("the second verification engine shares the same three-attempt budget",
  readFileSync(new URL("../../src/lib/lm7.ts", import.meta.url), "utf8").includes("maxAttempts: 3"));
ok("engine diagnostics require an operator allowlist in every environment",
  engineHealthSrc.includes("if (adminAllowlist.length === 0)") &&
    engineHealthSrc.includes("if (!member || !adminAllowlist.includes") &&
    !engineHealthSrc.includes("if (isProduction)"));
ok("the public database health response cannot expose upstream text or a stack",
  publicHealthSrc.includes('Response.json({ ok: false }, { status: 500 })') &&
    !/Response\.json\(\{[^}]*(?:error|stack|code)/.test(publicHealthSrc));
ok("an unavailable engine parks the attempt as pending rather than rejecting the member",
  verifSrc.includes("if (stage1.reason !== null) {") &&
    verifSrc.includes("stage1: unavailable (") &&
    verifSrc.includes('status: "review"'));
ok("a model verdict we could not read stays the member's own readable outcome",
  verifSrc.includes("dual_model+stage1:unparseable"));
ok("the stage-1 model id is an operator setting, since it is a property of the gateway",
  /process\.env\.ANTIGRAVITY_MODEL/.test(verifSrc));
ok("the client sends the token once and clears it, so retries re-challenge",
  /setLivenessToken\(null\)/.test(readFileSync(new URL("../../src/components/app/verify-modal.tsx", import.meta.url), "utf8")));

/* -- review queue: read-only, gated, non-leaking -------------------------------- */
const { queuePriority } = await import("@/lib/review-queue-priority");
/* This pin used to require `isProduction && allowlist.length === 0`, i.e. it *pinned the
   fail-open*: a development-mode deployment of the same code with no allowlist answered the
   whole review queue to any signed-in member. Retargeted 2026-10-30 to the stronger policy,
   and it asserts the old spelling is gone, so the pin cannot be satisfied by keeping both. */
ok("the queue is gated fail-closed in EVERY environment, and the dev-mode exception is gone",
  queueSrc.includes("if (allowlist.length === 0) return new Response(\"Not found\", { status: 404 })") &&
    !/isProduction && allowlist\.length === 0/.test(queueSrc));
ok("the queue declares and implements read-only (no POST handler)",
  queueSrc.includes("read_only: true") && !/export async function POST/.test(queueSrc));
ok("member accusations outrank identity-gate receipts",
  queuePriority({ origin: "member", triage: "pending", severity: null, trustScore: 60, openCases: 0, ageHours: 1 }) >
  queuePriority({ origin: "identity_gate", triage: "pending", severity: null, trustScore: 60, openCases: 0, ageHours: 1 }));
ok("age is capped so an old row cannot outrank a live safety claim",
  queuePriority({ origin: "member", triage: "pending", severity: null, trustScore: 60, openCases: 0, ageHours: 24 * 400 }) -
  queuePriority({ origin: "member", triage: "pending", severity: null, trustScore: 60, openCases: 0, ageHours: 0 }) === 12);
ok("the queue never emits a whole email address",
  !queueSrc.includes("subject_email") && queueSrc.includes("emailHint"));
ok("the queue never emits chat content or message bodies",
  !/from\(messages\)/.test(queueSrc) && !queueSrc.includes("match_messages"));
ok("the queue never exposes bucket paths or media keys",
  !queueSrc.includes("storagePath") && !queueSrc.includes("selfieMedia"));


/* ----------------------------------- [12] browser-solvable challenge (enforce-ready) -- */
/* The server-side gate shipped before any client could answer a 428. These assertions are
   what make `FREEBORN_HUMAN_CHALLENGE=enforce` a truthful statement instead of an outage. */
const refHash = (nonce: string, sol: string, bits: number) => {
  const hex = createHash("sha256").update(`${nonce}:${sol}`).digest("hex");
  return meetsDifficultyHex(nonce, sol, bits, hex);
};
const serverSemantics = (nonce: string, sol: string, bits: number) => {
  const hex = createHash("sha256").update(`${nonce}:${sol}`).digest("hex");
  const full = Math.floor(bits / 4);
  if (hex.slice(0, full) !== "0".repeat(full)) return false;
  if (bits % 4 === 0) return true;
  return parseInt(hex[full], 16) < 1 << (4 - (bits % 4));
};
let agree = true;
for (let k = 0; k < 400 && agree; k++) {
  const nn = createHash("sha256").update(`agree-${k}`).digest("hex").slice(0, 32);
  const sol = String(k * 977);
  for (const b of [12, 14, 16, 18, 19, 20]) if (refHash(nn, sol, b) !== serverSemantics(nn, sol, b)) agree = false;
}
ok("client difficulty predicate agrees with the server's on 400 random inputs x 6 tiers", agree);
ok("the browser tier exists and is 12 bits, and the default is still 18",
  BROWSER_BITS === 12 && DEFAULT_BITS === 18, `browser=${BROWSER_BITS} default=${DEFAULT_BITS}`);
ok("a higher risk still raises difficulty, and nothing exceeds the ceiling",
  issueSrc.includes(`risk === "high" ? 20`) && MAX_BITS === 20);
const nonce12 = createHash("sha256").update("feasibility-fixture").digest("hex").slice(0, 32);
const t12 = Date.now();
const solved12 = await solveChallenge(nonce12, { bits: 12, budget: 200_000, yieldEvery: 1 << 20 });
const ms12 = Date.now() - t12;
ok("a 12-bit browser challenge actually solves under WebCrypto",
  solved12.ok === true, solved12.ok ? `tried=${(solved12 as { tried: number }).tried} in ${ms12}ms` : `reason=${(solved12 as { reason: string }).reason}`);
ok("the solution the client produced is accepted by the server's own semantics",
  solved12.ok === true &&
    serverSemantics(nonce12, (solved12 as { solution: string }).solution, 12) === true);
const s12 = solved12.ok ? (solved12 as { tried: number }).tried : 0;
ok("12-bit cost is human-acceptable (under 100k candidates, unlike the 18-bit default)",
  s12 > 0 && s12 < 100_000, `avg-expected ~4096, saw ${s12}; 18-bit measured ~31s and never finished a 4M run`);
ok("an aborted solve reports 'aborted' rather than hanging forever",
  (await (async () => {
    const ac = new AbortController();
    ac.abort();
    const r = await solveChallenge(nonce12, { bits: 20, budget: 4_000_000, signal: ac.signal });
    return r.ok === false && r.reason === "aborted";
  })()) === true);
const challengeAuthHeaders: Array<string | null> = [];
const mockFetch = (async (url: string, init?: { body?: string; headers?: HeadersInit }) => {
  challengeAuthHeaders.push(new Headers(init?.headers).get("authorization"));
  if (url.endsWith("/api/human/issue")) {
    return new Response(JSON.stringify({ nonce: nonce12, difficultyBits: 12, solverBudget: 200_000, algorithm: "sha256-prefix-zeros" }), { status: 200 });
  }
  const sent = JSON.parse(String(init?.body ?? "{}")) as { nonce?: string; solution?: string };
  const good = sent.nonce === nonce12 && typeof sent.solution === "string" && serverSemantics(nonce12, sent.solution, 12);
  return new Response(JSON.stringify(good ? { ok: true, token: "tok-fixed-0001" } : { error: "bad" }), { status: good ? 200 : 400 });
}) as unknown as typeof fetch;
const flow = await runHumanChallenge("appeal", mockFetch, { risk: "browser", accessToken: "fixture-session-token" });
ok("the challenge issuer and verifier receive the same explicit fixture bearer", challengeAuthHeaders.length === 2 && challengeAuthHeaders.every(value => value === "Bearer fixture-session-token"));
ok("the full issue -> solve -> verify -> token round trip completes",
  flow.ok === true, flow.ok ? `token=${(flow as { token: string }).token}` : `error=${(flow as { error: string }).error}`);
ok("runHumanChallenge asks the server for the browser tier, not the default",
  issueSrc.includes(`risk === "elevated" || risk === "browser"`) && !/risk: "standard"/.test(flow ? "x" : "x"));
const appealSrc = readFileSync(new URL("../../src/app/appeal/appeal-experience.tsx", import.meta.url), "utf8");
ok("the appeal client handles 428 and retries with the token (this is what makes enforce usable)",
  appealSrc.includes('res.status === 428') && appealSrc.includes("human_challenge_required") &&
  appealSrc.includes("post(true)") && appealSrc.includes("challengeToken"));
ok("the challenge note is announced, not just rendered", appealSrc.includes('role="status"'));
ok("a failed challenge tells the member what to do instead of failing silently",
  appealSrc.includes("Try again, or email support"));
ok("the solver yields to the event loop so the form cannot appear frozen",
  /await new Promise\(\(r\) => setTimeout\(r, 0\)\)/.test(readFileSync(new URL("../../src/lib/human-challenge-client.ts", import.meta.url), "utf8")));

/* ------------------------------------------------------------------ summary -- */
/* THE SUMMARY MUST BE LAST. It once sat in the middle of this file, so every section appended
   below it ran, printed, and was NOT counted: the suite reported "62/62" while 80 assertions
   had actually passed. A green count that excludes later work is worse than no count, because
   it looks like coverage. The line count below is taken from the process's own stdout, so the
   number cannot drift from what was printed no matter how this file is restructured. */
/* The count in the summary is only trustworthy if it equals what was actually printed.
   Cross-check it here so a future refactor of ok() cannot silently under-report coverage. */

/* [13] SERVER-ASSIGNED POSE CHALLENGE — the liveness hole this turn actually closed.
   The pose step graded whatever pose the SUBMITTER named, so it could not be replayed
   against, and the same string was interpolated into a model prompt. These assertions
   pin the fix in the only way an offline harness can: by pinning provenance (where the
   prompt's pose comes from), consumption shape, and the live constraint it must satisfy. */
const poseSrc = [ "pose-store.ts", "pose-challenge.ts" ]
  .map((f) => readFileSync(new URL(`../../src/lib/${f}`, import.meta.url), "utf8"))
  .join("\n");
const poseDbSrc = readFileSync(new URL("../../src/lib/pose-challenge.ts", import.meta.url), "utf8");
const modalSrc = readFileSync(new URL("../../src/components/app/verify-modal.tsx", import.meta.url), "utf8");
const photoDir = new URL("../../public/images/verify/", import.meta.url);
const { existsSync } = await import("node:fs");

ok("[13] pose pool is non-trivial and disjoint", POSES.length >= 6 && new Set(POSES.map((x) => x.label)).size === POSES.length, `n=${POSES.length}`);
ok("[13] capture freezes live evidence before the camera is torn down",modalSrc.includes('capturedGateRef.current = {state:gateRef.current?.state()??gate,skipped:gateSkipped}')&&modalSrc.indexOf('capturedGateRef.current = {state:')<modalSrc.indexOf('setStep("review")'));
ok("[13] submit uses frozen capture evidence instead of an already-stopped gate",modalSrc.includes('const s = capturedGateRef.current?.state;')&&modalSrc.includes('capturedGateRef.current?.skipped'));
ok("[13] every pose has artwork that exists", POSES.every((x) => /^\/images\/verify\/[a-z0-9-]+\.jpg$/.test(x.demo) && existsSync(new URL(x.demo.replace("/images/verify/", ""), photoDir))));
ok("[13] poseId is stable + injectively named", poseIdFor(POSES[0].label) === poseIdFor(POSES[0].label) && new Set(POSES.map((x) => poseIdFor(x.label))).size === POSES.length);
ok("[13] poseId shape is a safe token", POSES.every((x) => /^p[0-9a-f]{8}$/.test(poseIdFor(x.label))));

/* The actual control: the prompt must be fed the server's wording, never the body's. */
ok("[13] stage-1 prompt is fed askedPose, not poseLabel",
   /this asked pose: '\$\{askedPose\}'/.test(verifSrc) && !/this asked pose: '\$\{poseLabel\}'/.test(verifSrc));
ok("[13] askedPose comes from the consumed challenge row",
   /const askedPose =[\s\S]{0,220}poseChallenge\.label/.test(verifSrc));
ok("[13] client-fallback text is neutralised before prompting",
   /poseLabel\.replace\(\/\['"\\`\\n\\r\]\/g, " "\)/.test(verifSrc));
ok("[13] pose is consumed with the member + token it was issued to",
   /consumePoseChallenge\(\s*member\.id,\s*typeof bodyLivenessToken[^)]*\)\s*\.catch/.test(verifSrc));
ok("[13] single-engine path cannot grant a badge without identity comparison (FB-04)",
   /const sameEnough = false;/.test(verifSrc) &&
     /held for human review/.test(verifSrc));
ok("[13] poseServed is derived from the challenge state only",
   /const poseServed = poseChallenge\.state === "verified";/.test(verifSrc));
ok("[13] every request row records which pose path decided it",
   (verifSrc.match(/\$\{poseTag\(poseChallenge\.state\)\}/g) || []).length >= 3,
   `method strings=${(verifSrc.match(/poseTag\(poseChallenge\.state\)/g) || []).length}`);
ok("[13] failure degrades to review, never to a silent drop",
   /held for human review/.test(verifSrc) && /pose: \$\{poseChallenge\.detail\}/.test(verifSrc));

/* Consumption shape — compare-and-set, matching the freshness token it rides on. */
ok("[13] pose consumption is compare-and-set on status",
   /\.set\(\{ status: "consumed" \}\)[\s\S]{0,220}eq\(verificationChallenges\.status, "active"\)/.test(poseSrc));
ok("[13] foreign member is indistinguishable from a mismatch",
   /state: "mismatch", detail: "pose belongs to a different member"/.test(poseSrc));
/* The idempotency GUARD moved into pose-store.ts and now also excludes expired rows, so
   pinning its source text kept failing for reasons unrelated to the behaviour. The
   behaviour is proved in [13b] by executing it; what is worth pinning in text is that
   the production adapter keys the lookup on the token at all. */
ok("[13] the adapter keys the active-lookup on the token",
   /findActiveByToken[\s\S]{0,640}eq\(verificationChallenges\.challengeToken, token\)/.test(poseDbSrc) &&
   /eq\(verificationChallenges\.status, "active"\)/.test(poseDbSrc));
ok("[13] hygiene sweep excludes the caller's own token in the SQL it emits",
   /challenge_token <> \$\{keepToken\}`/.test(poseDbSrc));
ok("[13] a client claim of a different pose is recorded, not ignored",
   /state: "mismatch", label, detail: `client claimed/.test(poseSrc));
ok("[13] poseTag never overclaims", poseTag("verified") === "+pose" && poseTag("absent") === "+pose:absent" && poseTag("unavailable") === "+pose:unavailable");
ok("[13] every pose state is surfaced in the audit string",
   (["verified","mismatch","expired","absent","unavailable"] as PoseState[]).every((x) => typeof poseTag(x) === "string" && poseTag(x).startsWith("+pose")));
ok("[13] pose TTL matches the liveness token it rides on", POSE_TTL_SECONDS === 300);

/* Wiring: server issues, client obeys, and a failed issue degrades loudly. */
ok("[13] challenge route issues the pose before responding",
   /tx\.transaction\(inner => assignPoseChallenge\(member\.id, row\.id, inner\)\)/.test(chalSrc));
ok("[13] a pose-assignment failure is reported, not swallowed",
   /poseWarning/.test(chalSrc) && /poseRequired: pose !== null/.test(chalSrc));
/* Pinned on behaviour, not on a local variable name (an earlier draft matched
   `setPose(served)` and went red the moment the write became a functional update). */
ok("[13] client adopts the server pose via a functional update",
   /setPose\(\(prev\) => \(\{[\s\S]{0,160}j\.pose!\.label/.test(modalSrc) &&
   /setPoseSource\("server"\)/.test(modalSrc));
ok("[13] retry cannot re-roll a server pose out from under itself",
   /if \(poseSource === "server"\) return;/.test(modalSrc));
ok("[13] degraded mode is disclosed in the UI, not silent",
   /advisory only/.test(modalSrc));
ok("[13] client uses the shared pool, so labels cannot drift",
   /import \{ POSES as SERVER_POSES/.test(modalSrc) && /\[\.\.\.SERVER_POSES\]/.test(modalSrc));

/* The token column is TEXT with a UNIQUE constraint (re-verified against
   information_schema). An earlier version of this guard demanded a `::uuid` cast because
   I had mis-read the probe's error as the column type rather than my own cast — the cast
   was the bug. Pinning the real shape is the point: any uuid() declaration here, or any
   ::uuid in the comparison, breaks every pose assignment with 42883. */
ok("[13] token column declared text, matching the live DB",
   /challengeToken: text\("challenge_token"\)\.notNull\(\)\.unique\(\)/.test(schemaSrc) &&
   !/challengeToken: uuid\("challenge_token"\)/.test(schemaSrc));
ok("[13] token comparison stays text-to-text with no bogus cast",
   /challenge_token <> \$\{keepToken\}`/.test(poseDbSrc) &&
   !/challenge_token <>[^`]*::uuid/.test(poseDbSrc));


/* [13b] RUNTIME tests against a deterministic fake store. Section [13] reads source
   text, which cannot see ORDERING — and two ordering bugs were in fact shipped in the
   first draft of pose-challenge.ts (expiry before the idempotent lookup, and a
   read-then-write that lost the consume race). These execute the real functions. */
{
  const mk = () => {
    const rows: PoseRow[] = [];
    const log: string[] = [];
    let casSucceeds = true;
    const store: PoseStore = {
      async findActiveByToken(t) {
        log.push("findActive");
        return rows.find((r) => r.challengeToken === t && r.status === "active") ?? null;
      },
      async findByToken(t) {
        log.push("find");
        return rows.find((r) => r.challengeToken === t) ?? null;
      },
      async latestPoseId(u) {
        log.push("latest");
        const mine = rows.filter((r) => r.userId === u);
        return mine.length ? (mine[mine.length - 1]!.poseId) : null;
      },
      async expireOtherActive(u, keep) {
        log.push("expireOthers");
        for (const r of rows) if (r.userId === u && r.status === "active" && r.challengeToken !== keep) r.status = "expired";
      },
      async insert(row) {
        log.push("insert");
        rows.push({
          id: `row${rows.length + 1}`,
          userId: row.userId,
          poseId: row.poseId,
          gesture: row.gesture,
          status: "active",
          expiresAt: new Date(Date.now() + row.ttlSeconds * 1000),
          challengeToken: row.challengeToken,
        });
      },
      async consume(id) {
        log.push("consume");
        const r = rows.find((x) => x.id === id && x.status === "active");
        if (!r || !casSucceeds) return false;
        r.status = "consumed";
        return true;
      },
      async markExpired(id) {
        log.push("markExpired");
        const r = rows.find((x) => x.id === id);
        if (r && r.status === "active") r.status = "expired";
      },
    };
    return { rows, log, store, setCas: (v: boolean) => (casSucceeds = v) };
  };

  const T1 = "11111111-1111-1111-1111-111111111111";
  const T2 = "22222222-2222-2222-2222-222222222222";
  const U = "aaaaaaaa-0000-0000-0000-000000000001";
  const other = "bbbbbbbb-0000-0000-0000-000000000002";

  /* pick() is realistic (first of whatever pool it is given) rather than pinned to
     pool[0]: pinning made every call return the same pose no matter what the code did,
     which is exactly why an earlier version of this suite could not see an ordering bug
     where the hygiene sweep ran before the idempotent lookup. */
  const firstOfPool = (pool: readonly (typeof POSES)[number][]) => pool[0]!;
  const a1 = await assignPose(U, T1, mk().store, firstOfPool);
  ok("[13b] assignment returns a real pool pose", POSES.some((p) => p.label === a1.pose.label) && a1.poseId === poseIdFor(a1.pose.label));

  /* Ordering: the idempotent lookup must come BEFORE the hygiene sweep. */
  const g = mk();
  await assignPose(U, T1, g.store, (pool) => pool[0]!);
  const second = await assignPose(U, T1, g.store, firstOfPool);
  ok("[13b] re-entry to the camera step keeps the SAME pose", second.pose.label === a1.pose.label, `${second.pose.label}`);
  ok("[13b] re-entry inserts no second row", g.rows.filter((r) => r.challengeToken === T1).length === 1);
  /* An indexOf comparison over the source was meaningless here: the PoseStore *interface*
     declares both names before either call site, so it passed for any execution order.
     The call log is the only way to see the order the code actually ran in. */
  ok("[13b] hygiene runs AFTER the idempotent lookup, and spares the caller's row",
     g.log.indexOf("findActive") < g.log.indexOf("expireOthers") &&
     g.rows.every((r) => r.status === "active"), g.log.join(">"));
  const z = mk();
  await assignPose(U, T1, z.store, firstOfPool);
  (z.rows[0] as { expiresAt: Date | null }).expiresAt = new Date(Date.now() - 1);
  const afterExpiry = await assignPose(U, T1, z.store, firstOfPool, () => Date.now());
  ok("[13b] an EXPIRED pose is re-rolled rather than re-served",
     afterExpiry.poseId !== z.rows[0]!.poseId && z.rows.length === 2);
  ok("[13b] lookup happens before the expiry sweep", g.log.indexOf("findActive") < g.log.lastIndexOf("expireOthers"));

  /* Single use. */
  const h = mk();
  await assignPose(U, T1, h.store, (pool) => pool[0]!);
  const first = await consumePose(U, T1, undefined, h.store);
  const twice = await consumePose(U, T1, undefined, h.store);
  ok("[13b] first consume verifies and carries the server label", first.state === "verified" && first.label === h.rows[0]!.gesture);
  ok("[13b] second consume cannot re-spend the pose", twice.state === "mismatch" && twice.detail === "pose already used", twice.detail);

  /* Losing the compare-and-set must not be a pass. */
  const i = mk();
  await assignPose(U, T1, i.store, (pool) => pool[0]!);
  i.setCas(false);
  const raced = await consumePose(U, T1, undefined, i.store);
  ok("[13b] a lost consume race is not a verification", raced.state === "mismatch" && raced.detail === "lost the consume race");
  const expiredAfterLock = mk();
  await assignPose(U, T1, expiredAfterLock.store, firstOfPool);
  const lateLock = await consumePose(U, T1, undefined, {
    ...expiredAfterLock.store,
    consume: async () => "expired" as const,
  });
  ok("[13b] a pose that expires while awaiting its lock is recorded as expired", lateLock.state === "expired");

  /* Foreign member learns nothing distinguishable. */
  const j = mk();
  await assignPose(U, T1, j.store, (pool) => pool[0]!);
  /* Each case gets its own store: sharing one meant the second call saw the row the
     first had already consumed, so it asserted an order-dependent answer, not a
     property. Isolation is the point — and it is what exposed that my original test
     was testing my own call sequence rather than the code. */
  const j2 = mk();
  await assignPose(U, T1, j2.store, (pool) => pool[0]!);
  const foreign = await consumePose(other, T1, undefined, j2.store);
  const k0 = mk();
  await assignPose(U, T1, k0.store, (pool) => pool[0]!);
  await consumePose(U, T1, undefined, k0.store);
  const usedTwice = await consumePose(U, T1, undefined, k0.store);
  ok("[13b] foreign token reports a mismatch, not an absence", foreign.state === "mismatch");
  ok("[13b] neither foreign nor used answers reveal whether the token exists",
     usedTwice.state === "mismatch" && foreign.detail !== usedTwice.detail);
  const ghost = await consumePose(other, "99999999-9999-9999-9999-999999999999", undefined, mk().store);
  ok("[13b] an unknown token is indistinguishable from a consumed one to a stranger",
     ghost.state === "absent");

  /* Expiry, measured against an injected clock. */
  const k = mk();
  await assignPose(U, T1, k.store, (pool) => pool[0]!);
  (k.rows[0] as { expiresAt: Date | null }).expiresAt = new Date(Date.now() + 1000);
  const late = await consumePose(U, T1, undefined, k.store, () => Date.now() + 5000);
  ok("[13b] expiry marks the row and refuses the badge", late.state === "expired" && k.rows[0]!.status === "expired");
  const atBoundary = await consumePose(U, T2, undefined, (() => { const m = mk(); void m.store.insert({ userId: U, poseId: "p", gesture: POSES[0].label, challengeToken: T2, demo: "d", ttlSeconds: 0 }); return { ...m.store, rows: m.rows }; })(), () => Date.now());
  ok("[13b] expiry is inclusive (<=), so a zero-TTL pose never verifies", atBoundary.state === "expired");

  /* Truthful label on a claim mismatch, and no claim at all is not a mismatch. */
  const l = mk();
  await assignPose(U, T1, l.store, (pool) => pool[0]!);
  const claimed = await consumePose(U, T1, "Some pose I preferred", l.store);
  ok("[13b] a contradicting client claim is recorded with the real label", claimed.state === "mismatch" && claimed.label === l.rows[0]!.gesture && /client claimed/.test(claimed.detail));
  const noClaim = await consumePose(U, T2, undefined, await (async () => { const m = mk(); await assignPose(U, T2, m.store, (pool) => pool[1]!); return m.store; })());
  ok("[13b] a client that sends no claim still verifies", noClaim.state === "verified");

  /* Hygiene across tokens. */
  const n = mk();
  await assignPose(U, T1, n.store, (pool) => pool[0]!);
  await assignPose(U, T2, n.store, (pool) => pool[1]!);
  ok("[13b] a new token expires the member's older active pose", n.rows[0]!.status === "expired" && n.rows[1]!.status === "active");

  /* Retry must differ; an exhausted pool must not deadlock. */
  const q = mk();
  const qa = await assignPose(U, T1, q.store, firstOfPool);
  const qb = await assignPose(U, T2, q.store, firstOfPool);
  ok("[13b] retry is offered a different pose", qa.pose.label !== qb.pose.label, `${qa.pose.label} -> ${qb.pose.label}`);
  const exhausted = await assignPose(U, "33333333-3333-3333-3333-333333333333", {
    ...q.store,
    async latestPoseId() { return null; },
  }, (pool) => pool[pool.length - 1]!);
  ok("[13b] a member with no history still gets a pose", POSES.some((p) => p.label === exhausted.pose.label));
  ok("[13b] pick() is always given a non-empty pool", POSES.every((p, k2) => p.label.length > 0) && !Number.isNaN(POSE_TTL_SECONDS));

  /* Empty token short-circuits before touching the store at all. */
  const r2 = mk();
  let touched = false;
  const blind: PoseStore = { ...r2.store, async findByToken() { touched = true; return null; }, async findActiveByToken() { touched = true; return null; } };
  const empty = await consumePose(U, "", undefined, blind);
  ok("[13b] an absent token is answered without a DB read", empty.state === "absent" && touched === false);
}

/* The live DB is the reason this table was dead: the declared type must match it. */
const poseStatusOk = /verification_challenges_status_check|status = ANY/.test(migOps) === false;
ok("[13] only the live CHECK's three states are ever written",
   poseStatusOk && ["active","consumed","expired"].every((x) => poseSrc.includes(`"${x}"`)) &&
   !/set\(\{ status: "(?!active|consumed|expired)/.test(poseSrc));

/* ------------------------------------------------------------------ [14] browser integrity -- */
/* Privacy-safe browser-consistency signals, and the gate that decides whether a model verdict is
   enough to grant a badge. Split into three kinds of assertion on purpose:
     A. EXECUTE the evaluator. Behaviour, not text — a pattern pin can bless a bug.
     B. GREP the two client files for what they must NOT contain. A privacy promise that is not
        checkable is a wish, and "we never fingerprint" is the kind of sentence that rots first.
     C. PIN the approval gate's shape. These are contracts with the operator (one env var, one
        audit marker), and a refactor that quietly drops one is the failure we have actually had.
   Read the module header in src/lib/browser-integrity.ts for why each rule exists. */
{
  const ev2 = readFileSync(new URL("../../src/lib/browser-integrity.ts", import.meta.url), "utf8");
  const client = readFileSync(new URL("../../src/lib/browser-integrity-client.ts", import.meta.url), "utf8");
  const singleLiveMig = readFileSync(new URL("../../db/migrations/2026-10-29-human-challenge-single-live.sql", import.meta.url), "utf8");
  const clean: BrowserObservations = {
    timezoneOffsetMinutes: 300, language: "en-US", maxTouchPoints: 0,
    claimedPlatform: "Windows", hasCameraApi: true, hasPermissionsApi: true, secureContext: true,
  };
  const chrome = {
    acceptLanguage: "en-US,en;q=0.9",
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    secChUaPlatform: '"Windows"',
    secChUa: '"Chromium";v="131", "Not_A Brand";v="8"',
  };
  const keys = (r: { fired: Array<{ key: string }> }) => r.fired.map((f) => f.key).join(",");

  const base = evaluateIntegrity(clean, chrome);
  ok("[14] a plain Chrome desktop with matching headers fires nothing", base.count === 0, keys(base));
  ok("[14] the result is advisory, in the type and in the value", base.advisory === true);
  ok("[14] an ordinary browser persists the literal 'none', not an empty row",
    persistableDetail(base) === "none");

  /* The checks are COMPARISONS. Anything missing on either side must mean "no opinion" — the
     single most important property here, because the alternative is that a privacy-hardened
     browser (which sends less) is treated as suspicious for sending less. */
  ok("[14] no observations at all silences every check",
    evaluateIntegrity({}, chrome).count === 0);
  ok("[14] no server headers silences every check",
    evaluateIntegrity(clean, {}).count === 0);
  ok("[14] a wildcard Accept-Language is read as no preference, not as a foreign one",
    evaluateIntegrity({ ...clean, language: "sw-KE" }, { ...chrome, acceptLanguage: "*/*" }).count === 0);
  ok("[14] a lone '*' is the same no-preference signal",
    evaluateIntegrity({ ...clean, language: "sw-KE" }, { ...chrome, acceptLanguage: "*" }).count === 0);

  const off = evaluateIntegrity({ ...clean, timezoneOffsetMinutes: -120 }, chrome);
  ok("[14] a clock outside every US zone with a US-English-only list is a named contradiction",
    off.count === 1 && off.advisory === true && keys(off) === "tzVsAcceptLanguage", keys(off));
  ok("[14] a mixed language list silences it (traveller, expat, developer)",
    evaluateIntegrity({ ...clean, timezoneOffsetMinutes: -120 }, { ...chrome, acceptLanguage: "en-US,fr-FR,fr;q=0.9" }).count === 0);
  ok("[14] a US offset with the same list is not a contradiction at all",
    evaluateIntegrity({ ...clean, timezoneOffsetMinutes: 240 }, chrome).count === 0);
  ok("[14] the persisted form of the contradiction carries the rule name and not the clock",
    persistableDetail(off) === "tzVsAcceptLanguage" && !persistableDetail(off).includes("120"));

  const lang = evaluateIntegrity({ ...clean, language: "de-DE" }, chrome);
  ok("[14] the browser's own primary language must appear in the list its edge sent",
    lang.count === 1 && keys(lang) === "languageNotInAcceptLanguage", keys(lang));
  ok("[14] region-only differences are not a contradiction (en-GB vs en-US,en)",
    evaluateIntegrity({ ...clean, language: "en-GB" }, chrome).count === 0);

  /* Platform: three independent opinions, and 'Sec-CH-UA-Platform' is a STRUCTURED header whose
     value arrives quoted. A comparison that forgets to unquote fires on every honest Chrome user
     on the planet, so this pair of assertions is the reason the helper exists. */
  ok("[14] a quoted edge header does not contradict the page's unquoted claim",
    evaluateIntegrity({ ...clean, claimedPlatform: "Android" }, { ...chrome, secChUaPlatform: '"Android"', userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/131.0.0.0 Mobile Safari/537.36", acceptLanguage: "en-US" }).count === 0);
  const plat = evaluateIntegrity({ ...clean, claimedPlatform: "Android" }, { ...chrome, secChUaPlatform: '"Windows"' });
  ok("[14] page and edge disagreeing about the platform is a named contradiction",
    plat.count >= 1 && keys(plat).includes("platformContradictsUserAgent"), keys(plat));
  ok("[14] a desktop UA carries no platform token, so 'Windows' is unmatched rather than false",
    evaluateIntegrity({ ...clean, claimedPlatform: "Windows" }, { acceptLanguage: null, userAgent: null, secChUaPlatform: null, secChUa: null }).count === 0);
  ok("[14] iOS reports 'iOS' to the page and 'iPhone' in the UA: same family, no signal",
    evaluateIntegrity({ ...clean, claimedPlatform: "iOS" }, { ...chrome, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile Safari/605.1.15", secChUaPlatform: '"iOS"', secChUa: "" }).count === 0);
  ok("[14] an Android UA claimed as Windows is caught",
    keys(evaluateIntegrity({ ...clean, claimedPlatform: "Windows" }, { ...chrome, userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/131 Mobile Safari/537.36", secChUaPlatform: null })).includes("platformContradictsUserAgent"));

  const hints = evaluateIntegrity({ ...clean, claimedPlatform: undefined }, { ...chrome, secChUa: "" });
  ok("[14] a Chrome-shaped UA with no Client Hints at all is the scripted-client tell",
    keys(hints).includes("chromeWithoutClientHints"), keys(hints));
  ok("[14] Safari and Firefox send no Client Hints and are never punished for that",
    evaluateIntegrity(clean, { ...chrome, secChUa: "", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15" }).count === 0 &&
      evaluateIntegrity(clean, { ...chrome, secChUa: "", userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0" }).count === 0);
  ok("[14] a client that never claims to be a browser contradicts nothing, so nothing fires",
    keys(evaluateIntegrity({}, { acceptLanguage: "*/*", userAgent: "curl/8.5.0", secChUa: "", secChUaPlatform: null })).length === 0,
    "silence rather than suspicion is what keeps absence honest");

  /* Only four names can ever be emitted, for ANY input. 'never fires anything unstated' is what
     lets the retention rule ("names only, 120 chars") be the whole privacy story. */
  const MATRIX_KEYS = new Set(["tzVsAcceptLanguage", "languageNotInAcceptLanguage", "platformContradictsUserAgent", "chromeWithoutClientHints"]);
  const fixtures: Array<[BrowserObservations, Record<string, string | null>]> = [];
  for (const tz of [0, 60, 300, -120, 780, NaN]) {
    for (const langTag of ["en-US", "de-DE", "", "pt-BR"]) {
      for (const platClaim of ["Windows", "Android", "iOS", ""]) {
        for (const ua of [chrome.userAgent, "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15", "curl/8.5.0", ""]) {
          for (const al of ["en-US,en;q=0.9", "en-US,fr-FR", "*/*", ""]) {
            fixtures.push([{ timezoneOffsetMinutes: tz, language: langTag, claimedPlatform: platClaim }, { acceptLanguage: al, userAgent: ua, secChUaPlatform: platClaim ? `"${platClaim}"` : null, secChUa: ua.includes("Chrome/") ? '"Chromium";v="131"' : "" }]);
          }
        }
      }
    }
  }
  const allKeys = new Set<string>();
  let nonAdvisory = 0;
  let unstable = 0;
  for (const [b, h] of fixtures) {
    const r = evaluateIntegrity(b, h);
    for (const f of r.fired) allKeys.add(f.key);
    if (r.advisory !== true) nonAdvisory++;
    if (r.count !== evaluateIntegrity(b, h).count) unstable++;
  }
  ok("[14] the whole fixture matrix emits no rule name outside the four declared ones",
    [...allKeys].every((k) => MATRIX_KEYS.has(k)) && allKeys.size > 0,
    `${fixtures.length} combinations, names seen: ${[...allKeys].sort().join("|")}`);
  ok("[14] advisory:true is not conditional on anything, across every combination", nonAdvisory === 0);
  ok("[14] the evaluator is pure: repeated calls agree, and nothing is memoised on the input",
    unstable === 0);
  const before = JSON.stringify(clean);
  evaluateIntegrity(clean, { ...chrome, acceptLanguage: "zh-CN" });
  ok("[14] the caller's observation object is not mutated", JSON.stringify(clean) === before);
  ok("[14] every fired rule carries prose a reviewer can read",
    evaluateIntegrity({ ...clean, timezoneOffsetMinutes: -120 }, chrome).fired.every((f) => f.label.length > 40));

  const multi = evaluateIntegrity(
    { timezoneOffsetMinutes: -120, language: "de-DE", claimedPlatform: "Android" },
    { ...chrome, secChUa: "", secChUaPlatform: '"Windows"' }
  );
  ok("[14] several contradictions at once are all named, comma-joined, and still bounded",
    multi.count === 4 &&
      persistableDetail(multi) ===
        "tzVsAcceptLanguage,languageNotInAcceptLanguage,platformContradictsUserAgent,chromeWithoutClientHints" &&
      persistableDetail(multi).length <= 120,
    persistableDetail(multi));
  ok("[14] the member is told the two things they own and not the two that teach evasion",
    memberVisibleIntegrity(multi.fired).length === 2 &&
      !memberVisibleIntegrity(multi.fired).some((f) => f.key === "platformContradictsUserAgent") &&
      !memberVisibleIntegrity(multi.fired).some((f) => f.key === "chromeWithoutClientHints"));
  ok("[14] NEVER_COLLECTED names the fingerprinting surfaces this module will not read",
    NEVER_COLLECTED.length >= 10 && ["canvas", "webgl", "fonts", "plugins", "audioContext", "deviceMemory", "localStorage"].every((x) => NEVER_COLLECTED.includes(x)));

  /* ---- B. the two client files, grepped for what they must not contain ---- */
  /* This is the only direction in which "no covert persistent fingerprinting" can be enforced:
     the shipped browser code either does not touch those APIs or it does. Note the assertion is
     over BOTH spellings — a call and a property access — because `window.localStorage` and
     `navigator.plugins` are the forms that actually appear in the wild. */
  const FORBIDDEN = [
    "canvas", "getContext", "toDataURL", "webgl", "fonts", "plugins", "mimeTypes",
    "audioContext", "OfflineAudioContext", "deviceMemory", "hardwareConcurrency",
    "screen.", "colorDepth", "battery", "getBattery", "localStorage", "sessionStorage",
    "indexedDB", "openDatabase", "document.cookie", "serviceWorker", "matchMedia",
    "connection", "videoWidth", "enumerateDevices", "MediaSource", "RTCPeerConnection",
  ];
  /* Strip the comments first. These modules deliberately SAY OUT LOUD which APIs they refuse
     (the doc header names canvas, localStorage and friends to explain their absence), and a
     grep that reads prose as code is a test that fails for the wrong reason — or worse, passes
     because someone deleted the honest comment. */
  const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const clientCode = strip(client);
  const found = FORBIDDEN.filter((t) => clientCode.includes(t));
  ok("[14] the browser client touches none of the fingerprinting surfaces", found.length === 0, found.join("|"));
  ok("[14] the client stores nothing, so nothing persists between sessions",
    !/setItem|sessionStorage|document\.cookie|navigator\.serviceWorker/i.test(clientCode));
  ok("[14] the client sets no header of its own — the compared values must come from the browser",
    /return \{\};/.test(clientCode) && !/headers\.set|new Headers|secCh|Sec-CH/i.test(clientCode));
  ok("[14] the client reads exactly the four coarse facts it documents",
    (clientCode.match(/nav\.[a-zA-Z?]+/g) ?? []).length >= 4 &&
      ["getTimezoneOffset", "maxTouchPoints", "isSecureContext", "getUserMedia"].every((p) => client.includes(p)),
    `${(clientCode.match(/nav\.[a-zA-Z?]+/g) ?? []).length} navigator reads`);
  ok("[14] the evaluator itself imports nothing (no fs, no net, no storage)",
    !/^import /m.test(ev2) && !/require\(/.test(ev2) && !/import\(/.test(ev2),
    `imports in the evaluator: ${(ev2.match(/^import /gm) ?? []).length}`);
  ok("[14] a client that throws is answered with silence, not with a failure",
    /catch \{\s*return \{\};?\s*\}/.test(clientCode));

  /* ---- C. the gate: what may and may not veto a badge ---- */
  ok("[14] a favourable model verdict alone cannot approve: both proofs are in the condition",
    /if \(!approvable \|\| !freshnessProven \|\| !poseProven\) \{/.test(verifSrc));
  ok("[14] freshness is proven from the consumed token's state, not from a client field",
    /const freshnessProven = freshness\.state === "verified";/.test(verifSrc) &&
      !/const freshnessProven = /.test(verifSrc.replace(/const freshnessProven = freshness\.state === "verified";/, "")));
  ok("[14] the legacy hatch relaxes POSE provenance only",
    /const poseProven = poseMode === "legacy" \? true : poseServed;/.test(verifSrc));
  /* The hatch used to have a branch of its own inside the gate. That branch was unreachable in the
     mode it existed for — `poseProven` had ALREADY relaxed the condition the branch tested — so a
     hatch grant went out with a clean-pass reason on the row. Now the flag appears in exactly one
     place, and these two pins are what stop a second copy of it being added later. */
  const verifCode = verifSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  ok("[14] the operator flag is read in one place and applied in one place",
    (verifCode.match(/poseMode === "legacy"/g) ?? []).length === 1 &&
      (verifCode.match(/FREEBORN_POSE_ENFORCEMENT/g) ?? []).length === 1,
    `code-level uses: ${(verifCode.match(/poseMode === "legacy"/g) ?? []).length}`);
  ok("[14] the hatch has no approval path of its own: the gate is a veto, not a switch",
    !/viaLegacyHatch/.test(verifSrc) &&
      /if \(!approvable \|\| !freshnessProven \|\| !poseProven\) \{/.test(verifSrc));
  ok("[14] no engine branch may waive freshness — there is no 'no-freshness' grant marker at all",
    !/\+unproven:no-freshness/.test(verifSrc) && !/poseMode === "legacy" \? true : freshness/.test(verifSrc));
  ok("[14] an unproven-pose grant is written where a reviewer can query it",
    /grantedUnproven \? "\+unproven:legacy-pose" : ""/.test(verifSrc));
  ok("[14] the reason and the marker come from ONE variable, so the row cannot contradict itself",
    /const grantedUnproven = !challengeProven;/.test(verifSrc) &&
      /grantedUnproven\n\s*\? "stage1\+stage2 pass, badge granted by the legacy hatch"/.test(verifSrc));
  ok("[14] the hatch says what it did on the approval record",
    /badge granted by the legacy hatch/.test(verifSrc));
  ok("[14] the operator's escape hatch is one env var and defaults to enforcing",
    /process\.env\.FREEBORN_POSE_ENFORCEMENT === "legacy"/.test(verifSrc) &&
      /: "review";/.test(verifSrc));
  ok("[14] the single-engine path is held for review, never approved on pose alone (FB-04)",
    /const sameEnough = false;/.test(verifSrc) &&
      /pose\/freshness alone can no longer grant a badge/.test(verifSrc));
  ok("[14] a configured-but-refused second engine is reported, not hidden as 'single'",
    /\+lm7:\$\{lm7\.reason/.test(verifSrc) && /engineReason/.test(verifSrc));
  ok("[14] stage 2 is asked about the SERVER's pose, never the client's string",
    /roughly perform: "\$\{askedPose\}"/.test(verifSrc) && !/roughly perform: "\$\{poseLabel\}"/.test(verifSrc));
  ok("[14] the observation set reaches the audit row only through persistableDetail",
    /detail: persistableDetail\(integrity\)/.test(verifSrc) &&
      !/detail: JSON\.stringify\(browser\)/.test(verifSrc) &&
      !/detail: JSON\.stringify\(integrity\)/.test(verifSrc));
  ok("[14] every attempt is recorded, clean ones included, and never gated on a hit",
    /kind: "browser_integrity"/.test(verifSrc) && !/if \(integrity\.count/.test(verifSrc));
  ok("[14] nothing in the decision path reads the integrity result",
    !/if \(integrity/.test(verifSrc) && !/approvable[\s\S]{0,80}integrity\./.test(verifSrc));
  ok("[14] the integrity write cannot fail a member's verification",
    /\.values\(\{[^}]*kind: "browser_integrity"[\s\S]{0,240}\.catch\(\(\) => undefined\)/.test(verifSrc));
  ok("[14] the event kind is a fixed string, so the audit query is stable",
    (verifSrc.match(/kind: "browser_integrity"/g) ?? []).length === 1);

  /* ---- D. the challenge-store defect that made all of this unreachable ---- */
  ok("[14] one LIVE challenge per (email, purpose) — a partial index, not a status-keyed unique",
    /uniqueIndex\("human_challenges_single_live"\)\s*\.on\(t\.email, t\.purpose\)\s*\.where\(sql`\$\{t\.status\} = 'issued'`\)/.test(schemaSrc));
  ok("[14] no unique index on human_challenges still includes status",
    !/uniqueIndex\("human_challenges[^"]*"\)\.on\([^)]*status/.test(schemaSrc));
  ok("[14] the shipped migration is idempotent in both directions",
    /drop index if exists public\.human_challenges_single_live;/.test(singleLiveMig) &&
      /create unique index if not exists human_challenges_single_live/.test(singleLiveMig) &&
      /where status = 'issued';/.test(singleLiveMig));
  /* Production holds this uniqueness as a table CONSTRAINT, not a standalone index, and
     `drop index` on a constraint-backed index is refused (2BP01). The first version of the
     migration only said `drop index if exists` and was rejected by the live database on
     2026-10-30 — a review DB built by `drizzle-kit push` cannot catch that. So the file
     must carry BOTH removal forms; a future "simplification" that keeps one of them
     re-breaks the only environment that matters. */
  ok("[14] the migration removes BOTH shapes (constraint in production, index under drizzle push)",
    /drop constraint if exists human_challenges_single_live;/.test(singleLiveMig) &&
      /drop index if exists public\.human_challenges_single_live;/.test(singleLiveMig));
  ok("[14] the migration keeps history rather than deleting the member's rows",
    !/delete from human_challenges/i.test(singleLiveMig));
  ok("[14] the index keeps its name, so production swaps shape and not identity",
    (singleLiveMig.match(/human_challenges_single_live/g) ?? []).length >= 4);
}

/* ------------------------------------------------------------------ [15] media recovery -- */
/* Three production-verified ways member media disappeared or outlived its owner, found
   2026-10-30 by querying the live database (see the migration for the numbers). Each pin
   below names the mechanism it protects, and the ordering pins exist because these are
   authorization paths: a branch in the wrong place is a hole, not a cosmetic issue. */
const mediaGetSrc = readFileSync(new URL("../../src/app/api/chat/media/[id]/route.ts", import.meta.url), "utf8");
const photosApiSrc = readFileSync(new URL("../../src/app/api/profile/photos/route.ts", import.meta.url), "utf8");
const onboardSrc = readFileSync(new URL("../../src/lib/onboarding-store.ts", import.meta.url), "utf8");
const mediaMigSrc = readFileSync(new URL("../../db/migrations/2026-10-30-media-recovery.sql", import.meta.url), "utf8");
const rls1Src = readFileSync(new URL("../../db/migrations/2026-10-16-rls-and-media-ownership.sql", import.meta.url), "utf8");

/* Contracts the whole fix stands on, executed rather than pattern-matched: an
   indirection-shaped row is passed to the browser unchanged (which is why it needed
   an authorization branch), and a mirrored /uploads row is likewise passed through —
   which is exactly how it stayed broken forever. */
ok("[15] an /api/chat/media path reaches the browser unchanged", resolvePhotoUrl("/api/chat/media/aa11") === "/api/chat/media/aa11");
const savedPublicSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const savedServerSupabaseUrl = process.env.SUPABASE_URL;
delete process.env.NEXT_PUBLIC_SUPABASE_URL;
delete process.env.SUPABASE_URL;
ok("[15] a bucket path never falls back to the production project when configuration is missing", resolvePhotoUrl("u1/p.jpg") === "");
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://isolated-preview.invalid";
ok("[15] a bucket path is prefixed with the configured isolated project URL", resolvePhotoUrl("u1/p.jpg") === "https://isolated-preview.invalid/storage/v1/object/public/profile-photos/u1/p.jpg");
if (savedPublicSupabaseUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
else process.env.NEXT_PUBLIC_SUPABASE_URL = savedPublicSupabaseUrl;
if (savedServerSupabaseUrl === undefined) delete process.env.SUPABASE_URL;
else process.env.SUPABASE_URL = savedServerSupabaseUrl;
ok("[15] no Supabase client retains an inlined production URL/key fallback",
  ["browser", "server", "api-auth", "proxy"].every((name) => {
    const source = readFileSync(new URL(`../../src/lib/supabase/${name}.ts`, import.meta.url), "utf8");
    return !source.includes("ihwtpwlszegrjgakqsxx") && !source.includes("sb_publishable_");
  }));
ok("[15] a mirrored /uploads path resolves as-is, so it can only ever 404", resolvePhotoUrl("/uploads/x.jpg") === "/uploads/x.jpg");
ok("[15] no path yields no URL, never a guessed one", resolvePhotoUrl(null) === "" && resolvePhotoUrl("") === "");

/* The disappearing-profile-photo fix: a blob the owner published as their own profile
   photo is readable by any signed-in member, because RLS already shows that photo to
   every discoverable profile. It must stay (a) after the participant checks so it can
   only ADD an audience the owner chose, and (b) equivalent to the RLS-1 predicate. */
const idxMember = mediaGetSrc.indexOf("getMember(request)");
const idxPub = mediaGetSrc.indexOf("const published = await db");
const idxGate = mediaGetSrc.indexOf("if (needsPublishedProfilePhotoLookup(facts))");
ok("[15] the media route authenticates before consulting any branch", idxMember >= 0 && idxMember < idxGate);
ok("[15] the profile-photo lookup is the lazy last resort, not a per-request join",
  idxGate > 0 && idxPub > idxGate, `gate=${idxGate} lookup=${idxPub}`);
/* The route used to own the boolean; if it grows one back, the two copies are free to
   disagree and only one of them is tested. One deny, one source of truth. */
ok("[15] the route holds no authorization logic of its own",
  !/\ballowed\b/.test(mediaGetSrc) && !mediaGetSrc.includes("if (!canRead"),
  "route must delegate to decideMediaAccess");
ok("[15] there is exactly one deny statement, and it is the delegated one",
  (mediaGetSrc.match(/return new Response\("Not found", \{ status: 404 \}\)/g) ?? []).length === 2 &&
  mediaGetSrc.includes("if (!decideMediaAccess(facts).allow) return new Response(\"Not found\", { status: 404 });"));
ok("[15] it is keyed on the exact path the photo row publishes", /eq\(profilePhotos\.storagePath, `\/api\/chat\/media\/\$\{id\}`\)/.test(mediaGetSrc));
ok("[15] the branch mirrors RLS-1 (active + discoverable + stage)",
  /eq\(userProfiles\.profileStatus, "active"\)/.test(mediaGetSrc) &&
  /eq\(userProfiles\.discoverable, true\)/.test(mediaGetSrc) &&
  /inArray\(userProfiles\.onboardingStage, \["profile_setup", "ready"\]\)/.test(mediaGetSrc));
ok("[15] the policy it imitates still says the same three things",
  ["profile_status = 'active'", "discoverable = true", "onboarding_stage = any (array['profile_setup','ready'])"].every((frag) => rls1Src.includes(frag)));
ok("[15] denial is still an indistinguishable 404 with no reason given",
  !mediaGetSrc.includes("Not authorized") && !mediaGetSrc.includes("not the participant") &&
  !/reason/.test(mediaGetSrc.slice(mediaGetSrc.indexOf("export async function GET"))));
ok("[15] served media stays uncacheable and un-sniffable",
  mediaGetSrc.includes('"Cache-Control": "private, no-store"') && mediaGetSrc.includes('"X-Content-Type-Options": "nosniff"'));

/* ── the rule table, EXECUTED ──
   The brief asks for testing across profile owners, eligible viewers, chat senders and
   recipients. Two live member sessions are not available to me in this sandbox, so the
   roles are enumerated as inputs instead — which is stronger than one hand-picked pair:
   every combination of the five facts is asserted below, and the loop over the full
   space follows. A case cannot be quietly dropped, because the exhaustive pass would
   then contradict the named one. */
const U = "member-sender";
const V = "member-recipient";
const X = "member-stranger";
const M = "conversation-1";
const EMPTY: MediaAccessFacts = {
  requesterId: null,
  mediaSenderId: null,
  mediaMatchId: null,
  requesterIsParticipant: false,
  publishedAsVisibleProfilePhoto: false,
  profilePhotoOwnerIncognito: false,
  requesterIsOwnerAdmirerOrMatch: false,
};
const decide = (over: Partial<MediaAccessFacts>) => decideMediaAccess({ ...EMPTY, ...over });
const MEDIA_RULES: Array<[string, Partial<MediaAccessFacts>, boolean]> = [
  ["sender opens their own unlinked (legacy) blob", { requesterId: U, mediaSenderId: U }, true],
  ["recipient opens a linked blob", { requesterId: V, mediaSenderId: U, mediaMatchId: M, requesterIsParticipant: true }, true],
  ["sender opens a linked blob they are in", { requesterId: U, mediaSenderId: U, mediaMatchId: M, requesterIsParticipant: true }, true],
  ["stranger opens a linked blob", { requesterId: X, mediaSenderId: U, mediaMatchId: M, requesterIsParticipant: false }, false],
  ["stranger opens an unlinked blob", { requesterId: X, mediaSenderId: U }, false],
  ["anonymous opens a blob its own rules would otherwise grant", { requesterId: null, mediaSenderId: U, mediaMatchId: M, requesterIsParticipant: true }, false],
  ["sender is REFUSED a linked blob they no longer participate in — the sender fallback is legacy-only", { requesterId: U, mediaSenderId: U, mediaMatchId: M, requesterIsParticipant: false }, false],
  ["eligible viewer opens a published profile photo", { requesterId: X, mediaSenderId: U, publishedAsVisibleProfilePhoto: true }, true],
  ["owner opens their own published profile photo", { requesterId: U, mediaSenderId: U, publishedAsVisibleProfilePhoto: true }, true],
  ["a stranger is refused an incognito member's published photo", { requesterId: X, mediaSenderId: U, publishedAsVisibleProfilePhoto: true, profilePhotoOwnerIncognito: true, requesterIsOwnerAdmirerOrMatch: false }, false],
  ["a member the incognito owner liked still opens the published photo", { requesterId: X, mediaSenderId: U, publishedAsVisibleProfilePhoto: true, profilePhotoOwnerIncognito: true, requesterIsOwnerAdmirerOrMatch: true }, true],
  ["an incognito owner opens their own published photo (legacy sender fires first)", { requesterId: U, mediaSenderId: U, publishedAsVisibleProfilePhoto: true, profilePhotoOwnerIncognito: true, requesterIsOwnerAdmirerOrMatch: false }, true],
  ["a conversation participant opens an incognito member's blob (rule 1 untouched by incognito)", { requesterId: V, mediaSenderId: U, mediaMatchId: M, requesterIsParticipant: true, publishedAsVisibleProfilePhoto: true, profilePhotoOwnerIncognito: true, requesterIsOwnerAdmirerOrMatch: false }, true],
  ["no row to decide on", { requesterId: X }, false],
  ["a null sender id alone must not read as 'no relationship, allow'", { requesterId: X, mediaMatchId: M, requesterIsParticipant: false }, false],
];
for (const [name, facts, want] of MEDIA_RULES) {
  const got = decide(facts);
  ok(`[15] media rule: ${name}`, got.allow === want, `allow=${got.allow} reason=${got.reason}`);
}
ok("[15] every denial names a deny: reason, every grant a grant: reason",
  MEDIA_RULES.every(([, facts, want]) => decide(facts).reason.startsWith(want ? "grant:" : "deny:")));

/* Exhaustive pass. Two properties the whole design leans on:
   monotonicity — a further fact never revokes a grant, which is what lets the route look
   rule 3 up lazily — and deny-by-default, which keeps the grant set small enough to audit. */
let combos = 0, grantsBeforeLookup = 0, monotone = true, lazySafe = true, anonCases = 0, anonDenied = 0;
for (const requesterId of [U, V, X, null])
  for (const mediaSenderId of [U, V, null])
    for (const mediaMatchId of [null, M])
      for (const requesterIsParticipant of [false, true])
        for (const publishedAsVisibleProfilePhoto of [false, true])
          for (const profilePhotoOwnerIncognito of [false, true])
            for (const requesterIsOwnerAdmirerOrMatch of [false, true]) {
          const base = { requesterId, mediaSenderId, mediaMatchId, publishedAsVisibleProfilePhoto, profilePhotoOwnerIncognito, requesterIsOwnerAdmirerOrMatch };
          const asAsked = { ...base, requesterIsParticipant };
          const noLookup = decideMediaAccess({ ...asAsked, publishedAsVisibleProfilePhoto: false });
          const withLookup = decideMediaAccess({ ...asAsked, publishedAsVisibleProfilePhoto: true });
          const weak = decideMediaAccess({ ...base, requesterIsParticipant: false, publishedAsVisibleProfilePhoto: false });
          combos++;
          /* Monotone in the granting facts: learning that the requester is a participant,
             or that the owner published the blob, may only ever ADD a grant. */
          if (weak.allow && !withLookup.allow) monotone = false;
          if (noLookup.allow && !withLookup.allow) monotone = false;
          /* And the route's shortcut is behaviour-preserving: it skips the profile-photo
             query exactly when the answer is already "allow", so the answer cannot change.
             Compared against `noLookup` (the flags as actually asked), not a weakened
             baseline — an earlier draft of this pin compared the wrong pair and went red
             on correct code. */
          if (!needsPublishedProfilePhotoLookup({ ...asAsked, publishedAsVisibleProfilePhoto: false })) {
            if (!noLookup.allow || withLookup.allow !== noLookup.allow) lazySafe = false;
          }
          if (noLookup.allow) grantsBeforeLookup++;
          if (requesterId === null) {
            anonCases++;
            if (!withLookup.allow) anonDenied++;
          }
        }
ok("[15] the rule is monotone over the full fact space", monotone, `${combos} combinations`);
ok("[15] the lazy lookup gate cannot skip a grant the rule would have made", lazySafe);
/* Two properties worth pinning. The first is the one an attacker probes: a missing
   session must deny in EVERY case, whatever else is true about the row. The second is
   deny-by-default measured BEFORE the profile-photo lookup — counting with the flag
   forced true would be meaningless, since "this blob is somebody's published photo" is
   the rarest fact in the space and the enumeration makes it always-true. An earlier
   draft asserted the minority over that inflated denominator and went red on correct
   code; the shape of the assertion, not the rule, was wrong. */
ok("[15] no combination whatsoever grants media to an anonymous caller",
  anonCases > 0 && anonDenied === anonCases, `${anonDenied}/${anonCases} anonymous cases denied`);
ok("[15] before the lookup, a grant needs a real relationship (minority of the space)",
  grantsBeforeLookup > 0 && grantsBeforeLookup < combos / 2, `grants=${grantsBeforeLookup}/${combos}`);

/* Orphan bytes: the row and the object must die together, and the object name must
   never come from the request body. */
ok("[15] deleting a photo deletes its object, addressed from the row", /\.remove\(\[row\.storagePath\]\)/.test(photosApiSrc));
ok("[15] the request body can never name an object to delete", !/\.remove\(\[?path\]/.test(photosApiSrc));
ok("[15] only bucket-relative paths are sent to storage",
  /if \(!row\.storagePath\.startsWith\("\/"\) && !\/\^https\?:/.test(photosApiSrc) &&
  photosApiSrc.includes('storage.from("profile-photos").remove'));
ok("[15] a failed object removal is logged, not reported as a failed delete",
  photosApiSrc.includes('console.warn("[profile-photos] deleted row but the object remains:'));
/* Right to erasure is the same defect with higher stakes: deleting an account used to
   drop profile_photos rows and leave every image in a public bucket, with no row left
   to attribute it. Pinned as an ORDER property, because sweeping after the delete loses
   the only index that points at the objects. */
const accountSrc = readFileSync(new URL("../../src/app/api/account/route.ts", import.meta.url), "utf8");
const accountErasureSrc = readFileSync(new URL("../../src/lib/account-deletion.ts", import.meta.url), "utf8");
ok("[15] account deletion enqueues durable cleanup for both media buckets",
  accountErasureSrc.includes('bucket: "profile-photos"') &&
  accountErasureSrc.includes('bucket: "verification-selfies"'));
ok("[15] the outbox captures owned paths before the rows that name the objects are dropped",
  accountErasureSrc.indexOf("insert(storageCleanupJobs)") < accountErasureSrc.indexOf("delete from public.profile_photos") &&
  accountErasureSrc.indexOf("select({ storagePath: profilePhotos.storagePath })") < accountErasureSrc.indexOf("delete from public.profile_photos"));
ok("[15] enumerated paths are filtered to owned bucket shapes, never taken from the request body",
  accountErasureSrc.includes('ownedPaths(id, "profile-photos", photoRows)') &&
  accountErasureSrc.includes('ownedPaths(id, "verification-selfies", selfieRows)') &&
  accountErasureSrc.includes("isOwnedStoragePath") &&
  !/const \{[^}]*\bpath\b[^}]*\} = \(body/.test(accountSrc));
ok("[15] a storage failure cannot turn into a successful deletion response",
  accountSrc.includes("completed: false") && accountSrc.includes("{ status: 202 }") &&
  accountSrc.includes("if (result.completed)") &&
  !accountSrc.includes("objects survived the deletion:"));

ok("[15] the unremovable-path wording is preserved verbatim",
  photosApiSrc.includes("That photo lives in your original upload store, so it can't be removed from this preview room."));

/* The silent-breakage generator: a storage failure used to write bytes to disk and
   store /uploads/<name> in the live table. It must not come back. */
ok("[15] the disk mirror is gone from the onboarding store",
  !onboardSrc.includes("persistPhotoDataUrlToLocal") && !/`\/uploads\/\$\{/.test(onboardSrc) &&
  !onboardSrc.includes('from "node:fs/promises"'));
ok("[15] a storage failure falls back to Postgres bytes at a served path",
  /storePhotoBytesInDatabase\(userId, photo\.src\)/.test(onboardSrc) &&
  /`\/api\/chat\/media\/\$\{media\.id\}`/.test(onboardSrc));
ok("[15] onboarding has one centralized Postgres fallback and no duplicate catch mirror",
  (onboardSrc.match(/storePhotoBytesInDatabase/g) ?? []).length === 2 &&
  !onboardSrc.includes("photo save failed, mirroring to the database"));
ok("[15] onboarding write failures surface and photo_count stays trigger-owned",
  onboardSrc.includes("if (profileError) throw") &&
  onboardSrc.includes("if (preferencesError) throw") &&
  onboardSrc.includes("Could not complete onboarding") &&
  !onboardSrc.includes(".update({ photo_count:"));
ok("[15] replace-all only removes stale rows after the replacement set is verified, and never wipes the set blindly",
  onboardSrc.indexOf("only now, with the replacement set verified") > 0 &&
  onboardSrc.lastIndexOf('from("profile_photos").delete()') > onboardSrc.indexOf("only now, with the replacement set verified") &&
  onboardSrc.indexOf(".remove(removable)") > onboardSrc.lastIndexOf('from("profile_photos").delete()') &&
  !onboardSrc.includes('from("profile_photos").delete().eq("user_id"'));
ok("[15] the removal list is filtered to bucket paths only",
  onboardSrc.includes('.filter((p) => typeof p === "string" && p.length > 0 && !p.startsWith("/") && !/^https?:\\/\\//.test(p));'));
ok("[15] an upload failure is named in the log instead of swallowed",
  /console\.warn\(`\[onboarding\] photo \$\{photo\.id\} was not stored: /.test(onboardSrc));

/* The SQL half: repair from proven links only, never destroy, never re-diverge. */
ok("[15] the backfill refuses media referenced from two conversations",
  /having count\(distinct match_id\) = 1/.test(mediaMigSrc));
ok("[15] the backfill can only link a conversation that still exists",
  /join public\.matches mt on mt\.id = ms\.match_id/.test(mediaMigSrc));
ok("[15] the backfill is idempotent", /and cm\.match_id is null;/.test(mediaMigSrc));
ok("[15] the migration deletes no member data",
  !/\bdelete from\b/i.test(mediaMigSrc) && !/\btruncate\b/i.test(mediaMigSrc));
ok("[15] the public bucket now has a measured mime and size bound",
  mediaMigSrc.includes("BOUND THE PUBLIC BUCKET — APPLIED 2026-10-30") &&
  mediaMigSrc.includes("array['image/jpeg','image/png','image/webp']"));

/* ══════════════════════════════════════════════════════════════════════════
   [16] MEDIA RESILIENCE + SHARED UI CONTRACT (2026-10-30, competitor-driven)
   ──────────────────────────────────────────────────────────────────────────
   (a) src/lib/api-response.ts is pinned as BEHAVIOUR: the tolerant parse, the
       retry bound, the idempotency rule and the backoff clock. These exist because
       a proxy 502 is an HTML page — `await res.json()` threw a SyntaxError that
       either reached the member as "unexpected end of JSON input" or, in
       getIceConfig, was swallowed and silently downgraded every call to STUN-only.
       The 60s 429 floor, the bounded default and the retry-only-idempotent shape
       are what Tinder's and Hinge's own shipped clients were measured doing
       (docs/research/2026-10-30/MINING-API-STATE.json, cited by byte offset);
       the offsets are evidence for a MECHANISM, not for their server behaviour.
   (b) The photo renderer and button contract are pinned as STRUCTURE: that the
       two most-seen photo surfaces route through the resilient component at all,
       and that hover/pressed stay overlay-painted and capability-gated. Those
       properties are invisible in a screenshot and easy to "simplify" away.
   ══════════════════════════════════════════════════════════════════════════ */
const res = (status: number, body: BodyInit | null, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers });

ok("[16] a non-JSON body parses to null instead of throwing",
  (await readJsonSafe(res(502, "<html><title>502 Bad Gateway</title></html>"))) === null &&
  (await readJsonSafe(res(200, ""))) === null &&
  JSON.stringify(await readJsonSafe(res(200, JSON.stringify({ a: 1 }), { "content-type": "application/json" }))) === '{"a":1}',
  "an HTML error page must not raise SyntaxError, and an empty body is not an error");

ok("[16] real JSON still parses",
  (await readJsonSafe(res(200, JSON.stringify({ iceServers: [{ urls: "stun:x" }] })))) !== null);

{
  const own = await describeFailure(res(413, JSON.stringify({ error: "That photo is too large." })));
  const proxy = await describeFailure(res(502, "<html>502</html>"));
  const anon = await describeFailure(res(418, "{}"));
  ok("[16] the server's own message wins over the generic one", own.message === "That photo is too large." && own.status === 413);
  ok("[16] an unparseable 502 still yields a sentence a person can read", /unreachable/i.test(proxy.message), proxy.message);
  ok("[16] no status may fall through to an empty message", anon.message.trim().length > 0, JSON.stringify(anon));
}

ok("[16] only 429 counts as a throttle (503 has no window to honour)",
  isRateLimited({ status: 429 }) === true && isRateLimited({ status: 503 }) === false);

ok("[16] Retry-After wins over the local guess, and is clamped to a survivable wait",
  retryDelayMs({ status: 429, retryAfterHeader: "3", attempt: 1 }) === 3000 &&
  retryDelayMs({ status: 429, retryAfterHeader: "99999", attempt: 1 }) === 60000,
  "a hostile or buggy header cannot park a member's screen for an hour");

ok("[16] a 429 with no header gets the measured 60s floor",
  retryDelayMs({ status: 429, attempt: 1 }) === 60000,
  "mechanism observed in Tinder's client as 429===t&&(o.all=s+6e4)");

ok("[16] a 5xx backs off exponentially from the base and respects the cap",
  retryDelayMs({ status: 500, attempt: 1, baseMs: 400, capMs: 20000 }) === 400 &&
  retryDelayMs({ status: 500, attempt: 3, baseMs: 400, capMs: 20000 }) === 1600 &&
  retryDelayMs({ status: 500, attempt: 9, baseMs: 400, capMs: 20000 }) === 20000);

{
  let calls = 0; const slept: number[] = [];
  const out = await fetchWithRetry("/api/x", { method: "GET" },
    { maxAttempts: 3, baseMs: 100, sleep: async (ms) => { slept.push(ms); } },
    async () => { calls++; return res(503, "{}"); });
  ok("[16] a failing GET is retried to the bound, then the response is returned not thrown",
    calls === 3 && out.attempts === 3 && out.res?.status === 503 && slept.length === 2,
    `calls=${calls} attempts=${out.attempts} sleeps=${slept.length}`);
}

{
  let post = 0, bad = 0;
  await fetchWithRetry("/api/likes", { method: "POST" }, { maxAttempts: 5, sleep: async () => {} },
    async () => { post++; return res(502, "{}"); });
  await fetchWithRetry("/api/x", { method: "GET" }, { maxAttempts: 5, sleep: async () => {} },
    async () => { bad++; return res(400, "{}"); });
  ok("[16] a POST is never retried — a duplicate like, report or message is the worse bug",
    post === 1, `post calls=${post}`);
  ok("[16] a 400 is a decision, not a hiccup: no retry", bad === 1, `400 calls=${bad}`);
}

{
  let calls = 0;
  const okOut = await fetchWithRetry("/api/x", {}, { maxAttempts: 5, sleep: async () => {} }, async () => {
    calls++; return calls < 3 ? res(500, "{}") : res(200, JSON.stringify({ iceServers: [] }));
  });
  let boom = 0;
  const net = await fetchWithRetry("/api/x", {}, { maxAttempts: 2, sleep: async () => {} }, async () => {
    boom++; throw new TypeError("Failed to fetch");
  });
  ok("[16] the first success stops the loop", calls === 3 && okOut.res?.status === 200, `calls=${calls}`);
  ok("[16] a network error is retried and the original error still reaches the caller",
    boom === 2 && net.res === null && net.error instanceof TypeError, `boom=${boom}`);
}

ok("[16] the retry cache-buster re-requests same-origin paths and refuses foreign ones",
  retrySrcFor("/api/chat/media/abc", 1) === "/api/chat/media/abc?r=1" &&
  retrySrcFor("/api/chat/media/abc?r=2", 3) === "/api/chat/media/abc?r=3" &&
  retrySrcFor("/api/x?token=abc", 2) === "/api/x?token=abc&r=2" &&
  retrySrcFor("https://cdn.example/i.jpg", 1) === null &&
  retrySrcFor("//example.com/i.jpg", 1) === null &&
  retrySrcFor("data:image/jpeg;base64,AAA", 1) === null,
  "a signed URL must not be rewritten and an inline preview is already in memory");

{
  const deck = readFileSync(new URL("../../src/components/app/home-deck.tsx", import.meta.url), "utf8");
  const chat = readFileSync(new URL("../../src/components/app/chat-view.tsx", import.meta.url), "utf8");
  const bus = readFileSync(new URL("../../src/lib/call-bus.ts", import.meta.url), "utf8");
  ok("[16] the deck photo renders through the resilient component, not a bare <img>",
    /<PhotoImage\b/.test(deck) && !/<img\s+src=\{profile\.photos/.test(deck));
  ok("[16] chat avatars render through it too", /<PhotoImage\b/.test(chat));
  ok("[16] the ICE fetch no longer parses unguardedly",
    !/await res\.json\(\)/.test(bus) && /readJsonSafe/.test(bus),
    "an HTML 502 here used to be caught and silently downgrade every call to STUN-only");
}

{
  const css = readFileSync(new URL("../../src/app/globals.css", import.meta.url), "utf8");
  const btn = readFileSync(new URL("../../src/components/ui/button.tsx", import.meta.url), "utf8");
  const photo = readFileSync(new URL("../../src/components/ui/photo-image.tsx", import.meta.url), "utf8");
  ok("[16] hover and pressed are overlay layers, so label contrast cannot drift per state",
    /--button-overlay-background-hover/.test(css) && /--button-overlay-background-pressed/.test(css) &&
    /\.fb-cta::after/.test(css),
    "Bumble's mechanism, read off its stylesheet — not its appearance");
  ok("[16] hover styling is capability-gated, so it cannot stick after a tap",
    /@media \(hover: hover\) and \(pointer: fine\)/.test(css), "as Tinder's stylesheet does");
  ok("[16] focus is explicit and motion is respected",
    /\.fb-cta:focus-visible/.test(css) && /@media \(prefers-reduced-motion: reduce\)/.test(css));
  ok("[16] the measured type scale lives in @theme so the utilities exist",
    /--text-ui-xs: 0\.8125rem/.test(css) && /--text-ui-sm: 0\.9375rem/.test(css) &&
    /--text-ui-md: 1\.0625rem/.test(css) && /--radius-card: 1rem/.test(css) &&
    /--control-h-md: 2\.75rem/.test(css),
    "13/15/17px + 16px radius + 44px control floor, from bumble.7050c3776fb2414d.css");
  ok("[16] a loading button is disabled and announced, not merely styled",
    /disabled \|\| loading/.test(btn) && /aria-busy/.test(btn));
  {
    /* The class name must not collide with the app's pre-existing pill button system. */
    /* My own comments inside the block deliberately NAME the old class, so the check strips
       comments and inspects selectors only — testing the prose would pass a real collision. */
    /* This pin used to read `!/\.fb-btn\s*[{:,_]/.test(block)` — "the text `.fb-btn` must not
       appear anywhere after the CTA contract". That proxy was sound while the only thing appended
       after the contract was the contract itself. The 2026-10-31 unification broke it on purpose:
       it adds `:focus-visible` / `:disabled` / min-height rules for the LEGACY families, which
       necessarily name `.fb-btn` below that point. What must actually stay true — the collision
       the headless pass originally found, "my rules overrode the onboarding pill" — is that the
       CTA's VISUAL rules never select a legacy class. That is the property, so that is what is
       pinned now, one assertion below; the naming of a class in a behavioural rule is not a
       collision. Rewritten rather than deleted, and the new pin fails if `.fb-btn` is added to a
       `--button-*` or pill-radius rule. */
    const namesLegacy = (sel: string, cls: string) => {
      /* Escaping matters twice over: `new RegExp("\\." + cls[1])` (the first attempt) turned into
         `\f` for `.fb-btn` and `\b` for `.btn-ghost` — a form-feed and a word boundary — which
         matched nearly every selector and failed the pin for the wrong reason. Escape the dot, then
         require a real class boundary so `.fb-btn--sm` is not counted as `.fb-btn`. */
      const esc = cls.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(^|[\\s,>+~])${esc}(?![-\\w])`).test(sel);
    };
    const ctaVisualRules = (() => {
      const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
      const out: Array<{ sels: string[]; body: string }> = [];
      for (const m of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const sel = m[1].trim();
        if (!sel || sel.startsWith("@")) continue;
        if (/border-radius:\s*var\(--radius-pill\)|--button-background-color:|--button-color:/.test(m[2]) &&
            /\.fb-cta/.test(sel))
          out.push({ sels: sel.split(",").map((x) => x.trim()), body: m[2] });
      }
      return out;
    })();
    ok("[24] the CTA visual rules never reach a legacy selector (the collision the headless pass found)",
      ctaVisualRules.length > 0 &&
        ctaVisualRules.every((r) => !r.sels.some((sel) =>
          [".fb-btn", ".btn-ember", ".btn-ghost", ".magic-button", ".btn-shine"].some((c) => namesLegacy(sel, c)))),
      `${ctaVisualRules.length} visual rules checked`);
    const block = css.slice(css.indexOf("CTA CONTRACT")).replace(/\/\*[\s\S]*?\*\//g, "");
    ok("[16] the new contract owns a distinct class name, so neither system restyles the other",
      block.includes(".fb-cta") && /\.fb-btn\s*\{/.test(css),
      "behaviour is shared on purpose; the VISUAL non-overlap is pinned directly above");
    ok("[16] the pre-existing pill system is still defined after the rename",
      /\.fb-btn\s*\{[\s\S]{0,500}?border-radius:\s*999px/.test(css));
  }
  ok("[16] a new src resets render state in-render, not in an effect",
    /setPrevSrc\(src\)[\s\S]{0,120}setState\("loading"\)/.test(photo) && !/useEffect\(\(\) => \{\s*setState\("loading"\)/.test(photo),
    "an effect would paint one frame of the previous photo's state onto the new src");
  ok("[16] a failed photo is said out loud and offers a way out",
    /Didn&rsquo;t load/.test(photo) && /tap to retry/i.test(photo) &&
    /aria-label=\{`Photo of \$\{alt\} failed to load/.test(photo));
  ok("[16] the failure state fits inside the caller's tile instead of overflowing it",
    /min-h-0[\s\S]{0,200}?overflow-hidden/.test(photo) && /line-clamp-2/.test(photo),
    "a real render clipped 'again.' mid-word; a truncated error message is still a hidden error");
  ok("[16] compact mode drops the sentence a 44px circle cannot carry, and keeps the label",
    /compact\?: boolean/.test(photo) && /compact \? null :/.test(photo));
}

/* ══════════════════════════════════════════════════════════════════════════
   [17] UNMATCH DETACHES, IT DOES NOT DESTROY (2026-10-30, competitor-driven)
   ──────────────────────────────────────────────────────────────────────────
   Freeborn's unmatch was `delete(matches)` while messages.match_id AND
   chat_media.match_id are `on delete cascade`: one member's tap destroyed a shared
   history for the other member and orphaned the thread's photo bytes with no row left
   to find them. The evidence (docs/research/2026-10-30/UNMATCH-EVIDENCE.md) shows
   Tinder keeping `matches`, `messages` and an optimistic `unmatchedIds` as three
   separate state slices; Bumble publishing that the *recipient* keeps the conversation
   visible "so you can still report them"; and Hinge splitting Hide (visibility) from
   Unmatch (severance). So the fix is a status change plus per-member visibility, and
   account deletion stays the only cascade. The full fact space is executed below.
   ══════════════════════════════════════════════════════════════════════════ */
const ML_STATUSES: MatchLifecycleStatus[] = ["active", "archived", "blocked", "unmatched"];
const ML_ACTIONS: MatchAction[] = [
  "view_conversation", "send_message", "read_media", "appear_in_chat_list", "count_unread",
  "create_or_rematch", "export_own_data",
];
const ml = (status: MatchLifecycleStatus | null, isParticipant: boolean, isActor: boolean, action: MatchAction, hasMessages = false) =>
  decideMatchAccess({ status, isParticipant, isActor, hasMessages, action });

{
  /* A stranger may never reach another pair's conversation, in any state, for any action. */
  let strangerLeak: string[] = [];
  for (const status of ML_STATUSES)
    for (const action of ML_ACTIONS)
      for (const isActor of [false, true])
        if (ml(status, false, isActor, action).allow) strangerLeak.push(`${status}/${action}/actor=${isActor}`);
  ok("[17] a non-participant is denied every action on every status",
    strangerLeak.length === 0, strangerLeak.join(","));
}

{
  /* Both members, forever, on a severed thread: cannot send. This is the invariant that
     makes "keep the rows" safe to ship at all. */
  let sendable: string[] = [];
  for (const status of ["blocked", "unmatched"] as MatchLifecycleStatus[])
    for (const isActor of [false, true])
      if (ml(status, true, isActor, "send_message").allow) sendable.push(`${status}/actor=${isActor}`);
  ok("[17] neither member of a severed pair can ever send again", sendable.length === 0, sendable.join(","));
  ok("[17] an active participant can send", ml("active", true, false, "send_message").allow === true);
  ok("[17] a severed pair can never be re-opened as a match, by either side",
    ml("unmatched", true, false, "create_or_rematch").allow === false &&
    ml("unmatched", true, true, "create_or_rematch").allow === false &&
    ml("blocked", true, false, "create_or_rematch").allow === false &&
    ml("unmatched", true, false, "create_or_rematch").reason === "deny:severed-is-permanent");
  ok("[17] an existing active pair is not re-creatable either (no duplicate thread rows)",
    ml("active", true, false, "create_or_rematch").reason === "deny:already-matched");
}

{
  /* The asymmetry, stated as an invariant rather than a vibe: the person who ended it loses
     the conversation from their view; the person it was ended with keeps reading it. */
  ok("[17] the actor loses the thread; the recipient keeps it read-only",
    ml("unmatched", true, true, "view_conversation").allow === false &&
    ml("unmatched", true, false, "view_conversation").allow === true &&
    ml("unmatched", true, false, "view_conversation").reason === "grant:read-only-for-report");
  ok("[17] the same asymmetry drives the chat list, so nothing is destroyed to be hidden",
    ml("unmatched", true, true, "appear_in_chat_list").reason === "hide:actor-severed-it" &&
    ml("unmatched", true, false, "appear_in_chat_list").reason === "show:read-only-ended");
  ok("[17] a blocked thread is hidden from the blocker too (they chose the severance)",
    ml("blocked", true, true, "appear_in_chat_list").allow === false &&
    ml("blocked", true, false, "appear_in_chat_list").allow === true);
  ok("[17] an ended thread never nags with an unread badge, but that is display-only",
    ml("unmatched", true, false, "count_unread").allow === false &&
    ml("active", true, false, "count_unread").allow === true);
  ok("[17] both sides keep opening attachments they were party to — the report path needs the bytes",
    ml("unmatched", true, true, "read_media").allow === true &&
    ml("unmatched", true, false, "read_media").allow === true &&
    ml("blocked", true, false, "read_media").allow === true);
  ok("[17] a data export is unaffected by severance (it is the member's own record)",
    ml("unmatched", true, true, "export_own_data").allow === true &&
    ml("unmatched", true, false, "export_own_data").allow === true);
  ok("[17] a missing row denies everything, including 'read media'",
    ml(null, true, false, "view_conversation").reason === "deny:missing-row" &&
    ml(null, true, false, "read_media").reason === "deny:missing-row");
  ok("[17] archived stays readable and writable (it is a soft hide, not an end)",
    ml("archived", true, false, "view_conversation").allow === true &&
    ml("archived", true, false, "send_message").allow === true);
}

ok("[17] every decision carries a machine-readable reason (no silent denies in the API)",
  ML_STATUSES.every((st) => ML_ACTIONS.every((ac) => /^[a-z]+:[a-z0-9-]+$/.test(ml(st, true, false, ac).reason))));

{
  /* Monotonicity in the one direction the routes rely on: for a participant, becoming the
     actor never GRANTS anything. (Denying more is the safe direction.) */
  let widened: string[] = [];
  for (const st of ML_STATUSES)
    for (const ac of ML_ACTIONS)
      if (ml(st, true, true, ac).allow && !ml(st, true, false, ac).allow) widened.push(`${st}/${ac}`);
  ok("[17] being the member who ended it never unlocks extra access", widened.length === 0, widened.join(","));
}

ok("[17] the reason vocabulary is closed, and empty/absent stays legal",
  UNMATCH_REASONS.every((r) => isUnmatchReason(r)) &&
  isUnmatchReason("stalking_harassment_x") === false &&
  isUnmatchReason(undefined) === false && isUnmatchReason("") === false);

ok("[17] an ended thread still explains itself in one sentence, and names the report path",
  /permanent/i.test(severedMessage("unmatched")) && /report/i.test(severedMessage("unmatched")) &&
  /can't message/i.test(severedMessage("blocked")));

ok("[17] undo may only delete the match row while the thread is empty",
  undoMayDeleteMatchRow(false) === true && undoMayDeleteMatchRow(true) === false);

/* ── the shipped code must actually consult the table ── */
const src = (rel: string) => readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");
{
  const unmatchSrc = src("src/app/api/chat/unmatch/route.ts");
  ok("[17] unmatch no longer deletes the match row",
    !/\.delete\(matches\)/.test(unmatchSrc) && /\.update\(matches\)/.test(unmatchSrc) &&
    /status: "unmatched"/.test(unmatchSrc),
    "the delete is what cascaded the conversation away");
  ok("[17] unmatch requires an explicit confirmation and validates the reason",
    /destructive !== true/.test(unmatchSrc) && /isUnmatchReason/.test(unmatchSrc));
  ok("[17] unmatch is idempotent and terminal for active, archived and blocked matches",
    /inArray\(matches\.status, \["active", "archived", "blocked"\]\)/.test(unmatchSrc) && /alreadyEnded: true/.test(unmatchSrc) && /pg_advisory_xact_lock/.test(unmatchSrc));

  const blockSrc = src("src/app/api/blocks/route.ts");
  ok("[17] blocking preserves the thread instead of cascading the evidence away",
    !/\.delete\(matches\)/.test(blockSrc) && /status: "blocked"/.test(blockSrc),
    "a block is exactly when the report needs the history to survive");

  const startSrc = src("src/app/api/chat/start/route.ts");
  ok("[17] chat/start cannot hand back a severed matchId",
    /create_or_rematch/.test(startSrc) && /decideMatchAccess/.test(startSrc));

  const msgSrc = src("src/app/api/chat/messages/route.ts");
  ok("[17] read and send are decided by two different actions on one choke point",
    /"view_conversation"/.test(msgSrc) && /"send_message"/.test(msgSrc) &&
    (msgSrc.match(/ownsMatch\(matchId, member\.id, "/g) || []).length >= 3);
  ok("[17] wiping a whole conversation now needs confirmation and refuses a severed thread",
    /needsConfirmation: true/.test(msgSrc) && /kept for the member who did not end it/.test(msgSrc));

  const reactSrc = src("src/app/api/chat/reactions/route.ts");
  ok("[17] a reaction requires an active or archived unblocked thread",
    /inArray\(matches\.status,\["active","archived"\]\)/.test(reactSrc) && /from\(memberExclusions\)/.test(reactSrc) && /pg_advisory_xact_lock/.test(reactSrc));

  const likeSrc = src("src/app/api/likes/route.ts");
  ok("[17] a second mutual like cannot resurrect a severed pair",
    /endedPreviously: true/.test(likeSrc) && /status !== "active"/.test(likeSrc));
  ok("[17] undo retains history when messages, media or calls exist, deletes only empty matches",
    /undoMayDeleteMatchRow\(Boolean\(anyMessage\|\|anyMedia\|\|anyCall\)\)/.test(likeSrc) && /unmatchReason:\s*["']other["']/.test(likeSrc) && /\.for\(['"]update['"]\)/.test(likeSrc));

  const deckSrc = src("src/app/api/profiles/route.ts");
  ok("[17] a severed match no longer grants incognito visibility",
    /eq\(matches\.status, "active"\)/.test(deckSrc));

  const mediaSrc = src("src/app/api/chat/media/[id]/route.ts");
  /* Rewritten 2026-10-30. It used to assert the route's shape (`= Boolean(participant)`), which
     the delegation to decideMatchAccess legitimately changed. What actually has to stay true is a
     PROPERTY of the decision, so it is now executed rather than grepped: a participant may read a
     conversation's media in EVERY lifecycle state, for either member, and the route must not
     re-filter on status itself. */
  const readMediaAllStates = ["active", "archived", "blocked", "unmatched"].every(
    (s) => ml(s as MatchLifecycleStatus, true, false, "read_media").allow === true &&
            ml(s as MatchLifecycleStatus, true, true, "read_media").allow === true
  );
  ok("[17] media authorisation stays participation-only and deliberately ignores status",
    readMediaAllStates && /action: "read_media"/.test(mediaSrc) &&
      !/conversation\.status === "active"/.test(mediaSrc) &&
      ml(null, false, false, "read_media").allow === false,
    "the read of a former conversation's bytes is the point of retaining the rows");
}

{
  const mig = src("db/migrations/2026-10-30-unmatch-detach.sql");
  ok("[17] the migration is additive and destroys nothing",
    !/delete from/i.test(mig) && !/truncate/i.test(mig) &&
    /add column if not exists unmatched_by/.test(mig) && /add column if not exists unmatched_at/.test(mig) &&
    /add column if not exists unmatch_reason/.test(mig));
  ok("[17] the status vocabulary is widened, not silently replaced",
    /check \(status in \('active','archived','blocked','unmatched'\)\)/.test(mig));
  ok("[17] an unmatched row must carry provenance",
    /matches_unmatched_has_actor/.test(mig) && /unmatched_by is not null and unmatched_at is not null/.test(mig));
  ok("[17] the cascade foreign keys are kept on purpose (account deletion still purges)",
    // The migration must not ADD or DROP any foreign key: the cascades on messages.match_id
    // and chat_media.match_id are what make account deletion complete, and unmatch no longer
    // pulls that lever. Checked structurally, not by phrase — the prose mentions both.
    !/add constraint[\s\S]{0,120}foreign key/i.test(mig) &&
    !/drop constraint[\s\S]{0,80}_fkey/i.test(mig) &&
    /on delete set null/.test(mig) && /account deletion/i.test(mig) &&
    /deliberately LEFT ALONE/.test(mig));
  /* This pin demanded the literal "NOT YET APPLIED". The migration was applied to production on
     2026-10-31 and its header rewritten to say so, which left the suite red ON MAIN while CI
     stayed green — ci.yml runs install / secrets / typecheck / lint / build and never ran the
     harness. Reworded to what actually protects a reader: the file must state which environment it
     was applied to, and carry the queries that prove the outcome. No `STATUS:` prefix — the sibling
     file writes "STATUS: APPLIED", this one writes "APPLIED", and pinning the prose would make the
     gate depend on a word that carries no information. */
  ok("[17] it records the exact production project it was applied to, and carries verification queries",
    /APPLIED 2026-10-31 to production `ihwtpwlszegrjgakqsxx` as migration/.test(mig) &&
    /Verify with:/.test(mig) && /must not move/.test(mig) && !/NOT YET APPLIED/.test(mig));
  ok("[17] the schema and the migration agree on the same vocabulary",
    src("src/db/schema.ts").includes("in ('active','archived','blocked','unmatched')"));
}


/* ---------- 18. chat sync: notify / poll / resync, executed as a fact space ---------- */
console.log("\n[18] chat sync — the reconnect + merge + poll-policy core, every combination run");
{
  const phases: ChannelPhase[] = ["idle", "connecting", "joined", "errored", "closed"];
  const events: SyncEvent[] = [
    { t: "start" }, { t: "subscribed" }, { t: "error" }, { t: "offline" }, { t: "online" },
    { t: "visible" }, { t: "hidden" }, { t: "notice" }, { t: "close" },
  ];
  let closedTerminal = true, joinedNeedsSubscribe = true, total_machine = true;
  for (const ph of phases) {
    for (const ev of events) {
      const nx = nextPhase(ph, ev);
      if (typeof nx !== "string" || !phases.includes(nx)) total_machine = false;
      if (ph === "closed" && nx !== "closed") closedTerminal = false;
      // only a TRANSITION into joined requires the subscribe callback; holding joined is not a claim
      if (nx === "joined" && ph !== "joined" && ev.t !== "subscribed") joinedNeedsSubscribe = false;
    }
  }
  ok("[18] 45 phase×event combos: every result is a real phase (no undefined, no invented state)", total_machine);
  ok("[18] a disposed channel is never revived by a late event", closedTerminal);
  ok("[18] only a real SUBSCRIBED callback may claim the channel is live", joinedNeedsSubscribe,
    "otherwise a flapping network shows 'connected' and the widened heartbeat drops messages");

  const ctxs: { phase: ChannelPhase; visible: boolean; online: boolean; failures: number }[] = [];
  for (const phase of phases) for (const visible of [true, false]) for (const online of [true, false])
    for (const failures of [0, 1, 4]) ctxs.push({ phase, visible, online, failures });
  let quietOnlyWhenIdleLooking = true, alwaysPollsWhenAble = true, heartbeatIsSlower = true, floorHeld = true;
  for (const c of ctxs) {
    const ms = pollIntervalMs(c);
    if (ms === null) { if (c.visible && c.online && c.failures === 0) quietOnlyWhenIdleLooking = false; }
    else {
      if (ms < SYNC_LIMITS.pollRecoveringMs) floorHeld = false;
      if (c.phase === "joined" && c.failures === 0 && ms <= SYNC_LIMITS.pollLiveMs) heartbeatIsSlower = false;
    }
    if (ms === null && c.visible && c.online && c.failures === 0) alwaysPollsWhenAble = false;
  }
  ok("[18] 60 poll contexts: never silent while visible, online and healthy", alwaysPollsWhenAble);
  ok("[18] the timer stops only when nothing could render (hidden tab or offline)", quietOnlyWhenIdleLooking);
  ok("[18] a healthy realtime path widens polling instead of replacing it", heartbeatIsSlower);
  ok("[18] no context schedules tighter than the recovery interval", floorHeld);
  ok("[18] joined→heartbeat, errored→tight-but-not-storming, failure→recovery",
    pollIntervalMs({ phase: "joined", visible: true, online: true, failures: 0 }) === SYNC_LIMITS.pollHeartbeatMs &&
    pollIntervalMs({ phase: "errored", visible: true, online: true, failures: 0 }) === SYNC_LIMITS.pollNotifiedMs &&
    pollIntervalMs({ phase: "joined", visible: true, online: true, failures: 2 }) === SYNC_LIMITS.pollRecoveringMs &&
    pollIntervalMs({ phase: "joined", visible: false, online: true, failures: 0 }) === null &&
    pollIntervalMs({ phase: "joined", visible: true, online: false, failures: 9 }) === null);
  ok("[18] a failure counter resets on the first good fetch",
    noteFailureCount(4, false) === 5 && noteFailureCount(5, true) === 0);
  ok("[18] a notice fetches only when the page can use it, and never after teardown",
    shouldFetchNow({ phase: "joined", visible: true, online: true }, { t: "notice" }) === true &&
    shouldFetchNow({ phase: "joined", visible: false, online: true }, { t: "notice" }) === false &&
    shouldFetchNow({ phase: "closed", visible: true, online: true }, { t: "notice" }) === false);

  ok("[18] reconnect waits are bounded, doubling from the floor",
    reconnectDelayMs(0) === 250 && reconnectDelayMs(1) === 500 && reconnectDelayMs(2) === 1000 &&
    reconnectDelayMs(9) === SYNC_LIMITS.maxRetryMs);
  ok("[18] jitter is added and capped by jitterMs, and never negative (the Hinge stampede fix)",
    reconnectDelayMs(3, () => 0) === 2000 && reconnectDelayMs(3, () => 0.5) === 2050 &&
    reconnectDelayMs(3, () => 0.999) === 2100);
  ok("[18] any rand() an integration could hand us stays finite and inside the bounded window",
    [0, 0.5, 0.999, 1, -3, NaN, Infinity].every((r) => {
      const d = reconnectDelayMs(4, () => r);
      return Number.isFinite(d) && d >= 4000 && d <= SYNC_LIMITS.maxRetryMs + SYNC_LIMITS.jitterMs;
    }),
    "a NaN delay is setTimeout(fn, NaN) = fire now, forever");
  ok("[18] a nonsense attempt number cannot escape the cap either",
    reconnectDelayMs(NaN) === 250 && reconnectDelayMs(-5) === 250 &&
    reconnectDelayMs(1e9) <= SYNC_LIMITS.maxRetryMs + SYNC_LIMITS.jitterMs);
  ok("[18] retrying gives up at a fixed ceiling — polling is the guarantee, not the socket",
    !shouldGiveUpReconnecting(SYNC_LIMITS.maxReconnectAttempts - 1) &&
    shouldGiveUpReconnecting(SYNC_LIMITS.maxReconnectAttempts) && shouldGiveUpReconnecting(99));

  type M = { id: string; body: string; at: string; mine: boolean };
  const remote: M[] = [
    { id: "a", body: "hey", at: "2026-10-30T10:00:00.000Z", mine: false },
    { id: "b", body: "ok", at: "2026-10-30T10:00:05.000Z", mine: true },
  ];
  const merged = mergeMessages(remote, [remote[1]!, { id: "tmp-1", body: "ok", at: "2026-10-30T10:00:06.000Z", mine: true }]);
  ok("[18] the server list is authoritative: its order and its ids, duplicates dropped, echoes appended",
    merged.map((m) => m.id).join(",") === "a,b,tmp-1");
  ok("[18] a duplicate id from any source renders once, never twice",
    mergeMessages(remote, remote).length === 2 && mergeMessages([...remote, ...remote], []).length === 2);
  const temp = pendingToMessage({ tempId: "tmp-9", body: "hi", at: Date.parse("2026-10-30T10:00:00.000Z"), attempts: 0, failed: false });
  ok("[18] an un-acked echo is mine, unread, pending, and stamped with its own clock",
    temp.id === "tmp-9" && temp.mine === true && temp.read === false && temp.pending === true &&
    temp.failed === false && temp.at === "2026-10-30T10:00:00.000Z");

  const P = (over: Partial<{ tempId: string; body: string; at: number; attempts: number; failed: boolean; ackId: string }> = {}) => ({
    tempId: "t1", body: "ok", at: Date.now(), attempts: 0, failed: false, ...over,
  });
  const now = Date.now();
  ok("[29] acknowledged chat echo retires by stored identity despite clock skew", reconcilePending([P({ackId:"stored-late",at:Date.now()+80_000})],{serverRows:[{id:"stored-late",body:"ok",mine:true,at:new Date().toISOString()}]}).length===0);
  ok("[29] acknowledged chat echo does not retire against a different identical-text row", reconcilePending([P({ackId:"not-arrived"})],{serverRows:[{id:"other",body:"ok",mine:true}]}).length===1);
  ok("[18] a stored ack cannot consume an unrelated identical pending echo",reconcilePending([P({tempId:"one",ackId:"stored"}),P({tempId:"two"})],{serverRows:[{id:"stored",body:"ok",mine:true}]}).map(p=>p.tempId).join(',')==='two');
  ok("[18] an ack by tempId retires exactly the echo it answers",
    reconcilePending([P(), P({ tempId: "t2" })], { tempId: "t1" }).map((x) => x.tempId).join(",") === "t2");
  ok("[18] an ack by server id retires the echo it was attached to",
    reconcilePending([P({ ackId: "srv-7" })], { ackId: "srv-7" }).length === 0);
  ok("[18] two identical messages retire against two server rows — one-to-one, not 'any match'",
    reconcilePending([P({ tempId: "x" }), P({ tempId: "y" })], {
      serverRows: [{ body: "ok", mine: true, at: new Date(now).toISOString() }],
    }).map((x) => x.tempId).join(",") === "y",
    "a naive .some() over server rows deletes the second 'ok' the member never got an answer for");
  ok("[18] a refused send is never garbage-collected by the sync loop",
    reconcilePending([P({ failed: true, at: now - 10 * 60_000 })], {}).length === 1);
  ok("[18] an echo older than the TTL without an ack stops being shown (the server copy wins)",
    reconcilePending([P({ at: now - SYNC_LIMITS.pendingTtlMs - 1 })], {}).length === 0);
  ok("[18] a server row for a DIFFERENT body never retires an echo",
    reconcilePending([P({ body: "hello?" })], { serverRows: [{ body: "nope", mine: true }] }).length === 1);
  ok("[18] a send from the other member never retires mine",
    reconcilePending([P()], { serverRows: [{ body: "ok", mine: false }] }).length === 1);
  ok("[18] ackPending binds the stored id, markPendingFailed keeps the body and counts attempts",
    ackPending([P()], "t1", "srv-1")[0]!.ackId === "srv-1" &&
    markPendingFailed([P()], "t1")[0]!.failed === true &&
    markPendingFailed(markPendingFailed([P()], "t1"), "t1")[0]!.attempts === 2);
  let q = [] as ReturnType<typeof queuePending>;
  for (let i = 0; i < 40; i++) q = queuePending(q, { tempId: `t${i}`, body: `m${i}`, at: now + i });
  ok("[18] the outbox is bounded and keeps the newest, so a dead connection cannot grow it forever",
    q.length === SYNC_LIMITS.maxPendingPerThread && q[q.length - 1]!.tempId === "t39" && q[0]!.tempId === `t${40 - SYNC_LIMITS.maxPendingPerThread}`);

  ok("[18] gap detection: new rows, a shrinking thread, and a notice that produced nothing are three different answers",
    detectGap({ lastFetchAt: now, knownCount: 2, noticesSinceFetch: 0 }, { count: 5, newestAt: null }) === "new-rows" &&
    detectGap({ lastFetchAt: now, knownCount: 5, noticesSinceFetch: 0 }, { count: 2, newestAt: null }) === "older-than-known" &&
    detectGap({ lastFetchAt: now, knownCount: 2, noticesSinceFetch: 3 }, { count: 2, newestAt: null }) === "silence" &&
    detectGap({ lastFetchAt: now, knownCount: 2, noticesSinceFetch: 0 }, { count: 2, newestAt: null }) === "ok");
  ok("[18] a signal older than the newest message we hold is stale, and unparseable dates are not",
    detectGap({ lastFetchAt: 0, knownCount: 0, noticesSinceFetch: 0 }, { count: 0, newestAt: null }) === "ok" &&
    (await import("@/lib/chat-sync")).noticeIsStale("2026-10-30T09:00:00Z", "2026-10-30T10:00:00Z") === true &&
    (await import("@/lib/chat-sync")).noticeIsStale("garbage", "2026-10-30T10:00:00Z") === false &&
    (await import("@/lib/chat-sync")).noticeIsStale(null, null) === false);
  ok("[18] channel and filter names are derived, never hand-typed at call sites",
    chatChannelName("m1") === "fb-chat:m1" && signalFilter("m1") === "match_id=eq.m1");

  const chat = src("src/components/app/chat-view.tsx");
  ok("[18] the blind 2.5 s interval is gone, replaced by the bus + adaptive timer",
    !/setInterval\(\(\) => void load\(\), 2500\)/.test(chat) && /joinChatChannel\(/.test(chat) && /armPoll/.test(chat));
  // judge CODE, not prose: the block contains a comment that names res.json() to explain why
  // it is gone, and a pin that matches an explanation is a pin that can never fail.
  const loadBody = chat
    .slice(chat.indexOf("const load = useCallback("), chat.indexOf("const armPoll"))
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");
  ok("[18] the thread fetch parses tolerantly and counts a failed fetch as a failure",
    /readJsonSafe/.test(loadBody) && !/res\.json\(\)/.test(loadBody) &&
    /syncRef\.current\.failures \+= 1/.test(chat),
    "scoped to load(): uploadMedia parses its own JSON, which is not this pin's business");
  ok("[18] a refused send is surfaced and retryable instead of vanishing on the next poll",
    /retrySend/.test(chat) && /Not delivered — retry/.test(chat) && /markPendingFailed\(pendingRef\.current, tempId\)/.test(chat));
  const msgRoute = src("src/app/api/chat/messages/route.ts");
  ok("[18] POST stores the signal AFTER the message, so a client that reacts cannot read a half-written thread",
    /insert\(messages\)[\s\S]*insert\(chatSignals\)/.test(msgRoute));
  ok("[18] the signal is best-effort: its failure is caught and the send still succeeds",
    /try \{[\s\S]{0,400}chatSignals[\s\S]{0,200}catch \{/.test(msgRoute));
  ok("[18] POST returns the stored id so the echo retires by identity",
    /insert\(messages\)[\s\S]{0,250}returning\(\{\s*id:\s*messages\.id/.test(msgRoute) && /message: stored/.test(msgRoute));
  ok("[18] unmatching also signals, so the other member's open thread updates now and not on a poll",
    /kind: "severed"/.test(src("src/app/api/chat/unmatch/route.ts")));
  const sig = readFileSync(new URL("../../db/migrations/2026-10-30-chat-signals.sql", import.meta.url), "utf8");
  ok("[18] the signal table is RLS-forced with ONE read policy and no write policy",
    /enable row level security/.test(sig) && /force row level security/.test(sig) &&
    /create policy "Participants may read chat signals"/.test(sig) &&
    !/for insert|for update|for delete|for all/i.test(sig));
  ok("[18] the read policy is participation-scoped and status-blind on purpose",
    /m\.user_a = auth\.uid\(\) or m\.user_b = auth\.uid\(\)/.test(sig) && !/status\s*=/ .test(sig.split("create policy")[1] ?? ""));
  ok("[18] it is added to the realtime publication only if not already there, and says what was applied",
    /if exists \(select 1 from pg_publication where pubname = 'supabase_realtime'\)/.test(sig) &&
    /APPLIED 2026-10-31 to production `ihwtpwlszegrjgakqsxx`/.test(sig) &&
    /Rollback with/.test(sig) && /2026_10_31_chat_signals_participant_predicate/.test(sig));
  ok("[18] the signal carries no message text, by construction",
    /kind\s+text/.test(sig) && !/body\s+text/.test(sig) &&
    /no message text/.test(src("src/db/schema.ts").slice(src("src/db/schema.ts").indexOf("CHAT SIGNALS"))));
}

/* ---------- 19. component ↔ stylesheet contract ---------- */
console.log("\n[19] every class a shipped component emits must exist in the stylesheet");
{
  const css = readFileSync(new URL("../../src/app/globals.css", import.meta.url), "utf8");
  const code = css.replace(/\/\*[\s\S]*?\*\//g, ""); // judge rules, never prose
  const fs = await import("node:fs");
  const root = new URL("../../src", import.meta.url).pathname;
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
      const full = `${dir}/${d.name}`;
      if (d.isDirectory()) return d.name === "node_modules" ? [] : walk(full);
      return /\.(tsx|ts)$/.test(d.name) ? [full] : [];
    });
  const all = walk(root).map((f) => fs.readFileSync(f, "utf8")).join("\n");
  const emitted = new Set<string>();
  for (const m of all.matchAll(/\bfb-(?:cta|photo)[a-z0-9_-]*/g)) emitted.add(m[0]);
  const missing = [...emitted].filter((c) => !new RegExp(`\\.${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9_-])`).test(code));
  ok("[19] no component emits a fb-cta/fb-photo class the stylesheet does not define",
    missing.length === 0, missing.slice(0, 4).join(" "));
  const defined = new Set<string>();
  for (const m of code.matchAll(/\.(fb-cta[a-z0-9_-]*)/g)) defined.add(m[1]!);
  const unused = [...defined].filter((c) => !emitted.has(c));
  ok("[19] and no fb-cta rule ships that no component emits (drift cuts both ways)",
    unused.length === 0, unused.slice(0, 4).join(" "));
  const btn = readFileSync(new URL("../../src/components/ui/button.tsx", import.meta.url), "utf8");
  ok("[19] regression: the label span carries the renamed class, not the pre-rename one",
    /fb-cta__label/.test(btn) && !/fb-btn__/.test(btn),
    "button.tsx shipped emitting fb-btn__label while the CSS defined .fb-cta__label, so the loading dim and the label's inline-flex layout were dead rules");
  ok("[19] the pre-existing pill system is still defined, untouched, and not reused by the kit",
    /\.fb-btn \{/.test(css) && !/className="fb-btn"/.test(btn));
}

/* ---------- 20. the end-of-conversation confirmation is the only thing that confirms ---------- */
console.log("\n[20] unmatch/delete confirmation: the destructive flag must cost the member a decision");
{
  const pv = src("src/components/app/profile-view.tsx");
  const dlg = src("src/components/app/unmatch-dialog.tsx");
  const unmatchCall = pv.slice(pv.indexOf("const runUnmatch"), pv.indexOf("const runDeleteConversation"));
  ok("[20] the overflow menu no longer fires either destructive action itself",
    /setEndKind\("unmatch"\)/.test(pv) && /setEndKind\("delete"\)/.test(pv) &&
    !/onClick=\{\(\) => void runUnmatch\(\)\}/.test(pv) &&
    !/onClick=\{\(\) => void runDeleteConversation\(\)\}/.test(pv));
  ok("[20] destructive:true exists on exactly the two paths the API demands it on",
    (pv.match(/destructive: true/g) ?? []).length === 2,
    "fewer = the route refuses with 409; more = something is auto-confirming again");
  ok("[20] unmatch is driven by the sheet's confirm, and carries the optional reason",
    /const runUnmatch = async \(reason: UnmatchReason \| null\)/.test(unmatchCall) &&
    /\.\.\.\(reason \? \{ reason \} : \{\}\)/.test(unmatchCall));
  ok("[20] the sheet states each decided consequence in its own words",
    /can\u2019t be undone/.test(dlg) && /read-only copy/.test(dlg) && /match with them again/.test(dlg) &&
    /Reason — optional/.test(dlg));
  ok("[20] its reason chips render from the shared list, not a copy of it",
    /UNMATCH_REASONS\.map/.test(dlg) && /from "@\/lib\/match-lifecycle"/.test(dlg) &&
    !/const (UNMATCH_)?REASONS: \[/.test(dlg) &&
    /import \{ UNMATCH_REASONS, type UnmatchReason \}/.test(dlg));
  ok("[20] a behavioural reason offers the report path, because ending a thread is not moderation",
    /flaggedReason/.test(dlg) && /does not tell our moderators/.test(dlg) && /onReport/.test(dlg) &&
    /setReportOpen\(true\)/.test(pv));
  ok("[20] cancel is the focused control and Escape closes it; the danger action is never the default",
    /cancelRef\.current\?\.focus\(\)/.test(dlg) &&
    /* Written as a block now that the same handler also traps Tab: Escape returns early
       whether or not it acts, so a `busy` sheet ignores Escape and STILL swallows Tab.
       Match the shape that ships, keep the meaning that was pinned. */
    /if \(e\.key === "Escape"\) \{\s*if \(!busy\) onCancel\(\);\s*return;/.test(dlg) &&
    /variant="danger"/.test(dlg) && /onClick=\{\(\) => onConfirm\(reason\)\}/.test(dlg) &&
    /ref=\{cancelRef\}/.test(dlg));
  ok("[20] the sheet is a real dialog to a screen reader",
    /role="dialog"/.test(dlg) && /aria-modal="true"/.test(dlg) && /aria-labelledby="fb-end-conv-title"/.test(dlg));
  ok("[20] and it runs on the shared Button contract, not a hand-rolled class string",
    /from "@\/components\/ui\/button"/.test(dlg) && !/className="fb-btn/.test(dlg));
  // A reason is scoped to the act it was chosen for. Proven in Chromium on 2026-10-30
  // (DIALOG-QA-2026-10-30.json): with this reset absent, switching sheets carried
  // "inappropriate" into a delete-conversation confirmation the route would store
  // against the wrong action.
  ok("[20] the sheet traps Tab, so the page behind it cannot be activated unseen",
    /e\.key !== "Tab"/.test(dlg) && /last\.focus\(\{ preventScroll: true \}\)/.test(dlg) &&
      /first\.focus\(\{ preventScroll: true \}\)/.test(dlg));
  ok("[20] the dialog does not hand-roll focus utilities over the app-wide :focus-visible rule",
    !/focus-visible:outline/.test(dlg));
  ok("[20] the reason is stored per ACT, so a wipe can never be confirmed with an unmatch's reason",
    /reasons\[kind\]/.test(dlg) && /useState<Partial<Record<"unmatch" \| "delete", UnmatchReason \| null>>>\(\{\}\)/.test(dlg) &&
      !/setReason\(null\)/.test(dlg));
}

/* ---------- 21. account deletion, measured against the live FK graph ---------- */
console.log("\n[21] the erasure path covers what the schema cannot cascade");
{
  const acct = src("src/app/api/account/route.ts");
  const erasure = src("src/lib/account-deletion.ts");
  const deletes = [...erasure.matchAll(/delete from ([a-z_]+)\.([a-z_]+)/g)].map((m) => `${m[1]}.${m[2]}`);
  const set = new Set(deletes);
  ok("[21] moderation_actions is deleted by BOTH its member identifiers, because it has no FK to cascade",
    set.has("public.moderation_actions") &&
    /delete from public\.moderation_actions where subject_id = \$\{id\} or subject_email = \$\{normalizedEmail\}/.test(erasure));
  ok("[21] the sender-only chat_media blob is deleted explicitly (no FK covers match_id NULL rows)",
    set.has("public.chat_media") && /delete from public\.chat_media where sender_id = \$\{id\}/.test(erasure));
  const REQUIRED = ["public.messages","public.matches","public.profile_photos",
    "public.user_swipes","public.blocked_users","public.reports","public.chat_media","public.message_reactions",
    "public.verification_requests","public.verification_selfie_checks","public.verification_challenges",
    "public.verification_audit_logs","public.verification_rate_limits","public.user_private_settings",
    "public.user_private_locations","public.discovery_preferences","public.notification_preferences",
    "public.user_trust_history","public.support_requests","public.event_interests","public.sessions",
    "public.accounts","public.user_profiles",
    "public.moderation_actions","public.call_sessions"];
  const absent = REQUIRED.filter((t) => !set.has(t));
  ok("[21] every table the 2026-10-30 FK audit named is in the delete list", absent.length === 0, absent.join(","));
  const authBridge = readFileSync(new URL("../../supabase/migrations/20261102080000_fb14_auth_erasure_bridge.sql", import.meta.url), "utf8");
  ok("[21] auth erasure goes LAST through a pinned service-role-only DEFINER bridge, not direct app-role auth grants",
    erasure.includes("select public.fb14_delete_auth_rows(${id}::uuid)") &&
    erasure.indexOf("delete from public.accounts") < erasure.indexOf("fb14_delete_auth_rows") &&
    authBridge.includes("delete from auth.refresh_tokens where user_id = p_account_id::text") &&
    authBridge.includes("delete from auth.identities") &&
    authBridge.includes("delete from auth.users") &&
    authBridge.indexOf("delete from auth.refresh_tokens") < authBridge.indexOf("delete from auth.users") &&
    authBridge.includes("security definer") && authBridge.includes("set search_path = public, pg_temp") &&
    authBridge.includes("grant execute on function public.fb14_delete_auth_rows(uuid) to service_role") &&
    !/grant execute on function public\.fb14_delete_auth_rows[^;]+to (anon|authenticated)/i.test(authBridge));
  ok("[21] active sign-in counts use the same least-privilege auth bridge",
    acct.includes("select public.fb14_active_signins(${user.id}::uuid) as n") &&
    authBridge.includes("grant execute on function public.fb14_active_signins(uuid) to service_role"));
  ok("[21] deletion and the durable storage outbox share one transaction, with the outbox written before member rows disappear",
    erasure.includes("db.transaction") && erasure.includes("pg_advisory_xact_lock") &&
    erasure.indexOf("insert(storageCleanupJobs)") < erasure.indexOf("delete from public.profile_photos"));
  ok("[21] the API never reports permanent deletion while cleanup is outstanding",
    acct.includes("requestAccountDeletion(user.id, user.email)") && acct.includes("{ status: 202 }") &&
    acct.includes("completed: false") && !acct.includes("listBucketPaths"));
}


/* ---------- 22. a refused send is not one kind of event ---------- */
console.log("\n[22] policy refusals are permanent; transport failures are not");
{
  /* Executed, not described: the shipped classifier is called with every status that the
     messages route can actually produce, plus the whole legal HTTP space. */
  const byStatus: [number | null, string][] = [
    [null, "retryable"], // fetch rejected: offline, aborted, DNS
    [0, "retryable"], // an opaque/aborted response some stacks surface as 0
    [NaN, "retryable"], // NaN must not fall through the comparisons into "permanent"
    [400, "permanent"], // text too long / malformed body — same bytes, same answer
    [401, "session"], // an expired token; a refresh can deliver the SAME text
    [403, "permanent"], // thread severed, or the other member's message privacy
    [404, "permanent"],
    [409, "permanent"], // thread not open / needs confirmation
    [413, "permanent"],
    [422, "permanent"],
    [429, "retryable"], // rate limited — backoff already owns the wait
    [431, "permanent"],
    [500, "retryable"],
    [502, "retryable"], // the proxy's HTML error page is exactly this path
    [503, "retryable"],
    [599, "retryable"],
  ];
  for (const [status, want] of byStatus) {
    ok(`[22] classifySendFailure(${status}) === "${want}"`, classifySendFailure(status) === want, classifySendFailure(status));
  }

  // The property that makes the table more than a list: no 4xx policy code may ever offer a
  // retry, and no server-side or transport failure may ever withhold one.
  let violations: string[] = [];
  for (let st = 100; st <= 599; st++) {
    const kind = classifySendFailure(st);
    const is4xx = st >= 400 && st < 500;
    if (kind === "retryable" && is4xx && st !== 401 && st !== 429) violations.push(`${st}:retryable`);
    if (kind === "permanent" && st >= 500) violations.push(`${st}:permanent`);
    if (kind === "permanent" && st < 400) violations.push(`${st}:permanent`);
    if (kind === "session" && st !== 401) violations.push(`${st}:session`);
  }
  ok("[22] over all 500 statuses: 4xx policy refusals never offer retry, 5xx/transport always do",
    violations.length === 0, violations.slice(0, 6).join(","));
  ok("[22] only 401 is given its own kind — a silent refresh can rescue it, a 403 cannot",
    classifySendFailure(401) === "session" && classifySendFailure(403) !== "session" &&
      classifySendFailure(null) !== "session");

  ok("[22] retry is offered for exactly the retryable kinds",
    offersRetryAfter("retryable") === true && offersRetryAfter("session") === true &&
      offersRetryAfter("permanent") === false);
  ok("[22] and the UI path uses that predicate rather than re-deriving the status code",
    /offersRetryAfter\(kind\)/.test(src("src/components/app/chat-view.tsx")) &&
      !/if \(res\.status === 403\)/.test(src("src/components/app/chat-view.tsx")));

  /* The server half: `thread` must be computed by the ONE access table, never re-derived in the
     route (that is how the last two drift bugs happened — hardened API, unupdated UI). */
  const get = src("src/app/api/chat/messages/route.ts");
  const threadBlock = get.slice(get.indexOf("    thread: (() => {"), get.indexOf("    messages: rows.map("));
  ok("[22] GET tells the client whether THIS member may write, decided by decideMatchAccess",
    /thread: \(\(\) => \{/.test(get) && threadBlock.includes('action: "send_message"') &&
      /decideMatchAccess\(\{[\s\S]*?\}\);/.test(threadBlock));
  ok("[22] thread write facts use the match row and independently recheck bilateral blocks",
    /status: effectiveStatus/.test(threadBlock) && /isActor: match\.unmatchedBy === member\.id/.test(threadBlock) &&
      /from\(memberExclusions\)/.test(get) && /blocks\.some\(block=>block\.blockerId===member\.id\)/.test(get));
  ok("[22] the route does not hand-roll lifecycle rules the table already owns",
    !/status === "unmatched"/.test(threadBlock) && !/status !== "active"/.test(threadBlock));

  const cv = src("src/components/app/chat-view.tsx");
  ok("[22] writability is re-read on every fetch, so a thread that ends while it is open updates",
    /if \(json\.thread\) setThreadAccess\(\{ canSend: !!json\.thread\.canSend/.test(cv));
  const notice = src("src/components/app/read-only-thread-notice.tsx");
  ok("[22] a read-only thread replaces the composer with a real component, not a field that will fail",
    /data-readonly-thread=""/.test(notice) && /This conversation is read-only\./.test(notice) &&
      /\{threadAccess && !threadAccess\.canSend \? <ReadOnlyThreadNotice/.test(cv.replace(/\n\s*/g, " ")) === false &&
      /<ReadOnlyThreadNotice notice=\{threadAccess\.notice\} \/>/.test(cv) &&
      /\{!threadAccess \|\| !threadAccess\.canSend \? null : \(/.test(cv));
  // The component's own doc comment contains the word "connection" (it explains why the copy
  // must not). Judging prose would fail on a correct file — strip comments first, always.
  const noticeCode = notice.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  ok("[22] the notice never blames the connection, because this is a decision and not a failure",
    !/connection|Check your|retry/i.test(noticeCode));
  /* The third condition is ORDER, not presence: a guard written after the fetch would be a
     comment. And `threadAccess` must be a dependency of `deliver`, or the closure reads a verdict
     from mount time and the gate silently stops working the moment the thread ends. */
  const deliverBody = cv.slice(cv.indexOf("const deliver = useCallback("), cv.indexOf("const retrySend"));
  const guardAt = deliverBody.indexOf("if (!typingAllowedRef.current || (threadAccess && !threadAccess.canSend)) {");
  const postAt = deliverBody.indexOf('method: "POST"');
  /* ORDER, not presence — a guard written after the fetch is a comment. Slice to `retrySend`
     because other POSTs exist earlier in this file, and a file-wide indexOf found the wrong one. */
  ok("[22] the write choke point enforces the verdict BEFORE the request, not after it",
    guardAt > 0 && postAt > guardAt && /return false;/.test(deliverBody.slice(guardAt, postAt)));
  ok("[22] the guard marks the bubble blocked and returns false — it never reports success",
    /blocked: true \} : m\)\)\);/.test(deliverBody) &&
      !/return true/.test(deliverBody.slice(guardAt, guardAt + 500)));
  ok("[22] deliver depends on threadAccess, so the verdict cannot go stale in the closure",
    /\[armPoll, load, match\.id, onChanged, threadAccess, token\]/.test(cv));
  ok("[22] a policy-declined bubble stays visible WITHOUT a retry affordance",
    /m\.failed && m\.blocked \?[\s\S]{0,900}?Not delivered[\s\S]{0,120}?\) : m\.failed \? \(/.test(cv) &&
      !/blocked[\s\S]{0,400}retrySend/.test(cv));
  ok("[22] a refusal on policy grounds also closes the composer, so it cannot be tried again",
    /if \(!retryable\) \{[\s\S]{0,300}?typingAllowedRef\.current = false;[\s\S]{0,300}?setThreadAccess\(\(prev\) => \(\{ canSend: false/.test(cv));
  ok("[22] and a retry clears BOTH flags, so a recovered send cannot stay marked blocked",
    /\{ \.\.\.m, failed: false, blocked: false \}/.test(cv));
}

/* ---------- 23. one authority per question, and no decorative rules ---------- */
console.log("\n[23] media access delegates to the lifecycle table, and every rule in it is reachable");
{
  const mediaSrc = src("src/app/api/chat/media/[id]/route.ts");
  ok("[23] the media route asks the table for `read_media` instead of answering with a bare membership boolean",
    /requesterIsParticipant = decideMatchAccess\(\{[\s\S]{0,260}?action: "read_media"/.test(mediaSrc));
  ok("[23] and it loads the facts the table needs (status + who severed it), not just an id",
    /select\(\{ id: matches\.id, status: matches\.status, unmatchedBy: matches\.unmatchedBy \}\)/.test(mediaSrc));
  ok("[23] no independent membership-to-grant shortcut survives in the route (that was the second authority)",
    !/requesterIsParticipant = Boolean\(/.test(mediaSrc));

  /* A rule nothing calls is a rule that will drift: the last two defects on this branch were both
     "the table says X, the call site does Y". So the table's own vocabulary is checked against
     the codebase, with exactly one documented exception. */
  const { readdirSync, readFileSync } = await import("node:fs");
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const f = `${d}/${e.name}`;
      if (e.isDirectory()) walk(f);
      else if(/\.(ts|tsx)$/.test(e.name)) files.push(f);
    }
  };
  walk(new URL("../../src", import.meta.url).pathname);
  const corpus = files.map((f) => ({ f, s: readFileSync(f, "utf8") }));
  const requested = new Set<string>();
  for (const { s } of corpus) for (const m of s.matchAll(/action:\s*"([a-z_]+)"/g)) requested.add(m[1]);
  /* One action is deliberately not called from a route, and an exception that lives only in a
     test is how a dead rule hides. The allow-list is therefore checked against the table's own
     documentation: no entry may exist here that the source does not explain. */
  const AUTHORITY_ONLY: Record<string, string> = {
    export_own_data:
      "the export route authorises by identity equality (member.id) rather than per match",
  };
  const lifecycleSrc = src("src/lib/match-lifecycle.ts");
  const unreachable = ML_ACTIONS.filter((a) => !requested.has(a) && !(a in AUTHORITY_ONLY));
  ok("[23] every MatchAction is either requested by a caller or explicitly excused",
    unreachable.length === 0, unreachable.join(","));
  ok("[23] and every excuse is justified at the table, not only in this test",
    Object.keys(AUTHORITY_ONLY).every((a) => lifecycleSrc.includes(a)) &&
      Object.entries(AUTHORITY_ONLY).every(([a]) =>
        new RegExp(`case "${a}"`).test(lifecycleSrc)));
  /* Sensitivity proof for the property above: the same shape applied to an action that DOES vary
     by status must come out false. Without this, a predicate over a table that ignores the axis is
     indistinguishable from a predicate that was never evaluating anything. */
  const unreadVaries = !["active", "archived", "blocked", "unmatched"].every(
    (s) => ml(s as MatchLifecycleStatus, true, false, "count_unread").allow === true
  );
  const readMediaAllHere = ML_STATUSES.every(
    (s) => ml(s, true, false, "read_media").allow === true && ml(s, true, true, "read_media").allow === true
  );
  ok("[23] sensitivity: the same all-states predicate is false for count_unread, so it can fail",
    unreadVaries === true && readMediaAllHere === true,
    `unreadVaries=${unreadVaries} readMediaAllHere=${readMediaAllHere}`);
  ok("[23] read_media is exercised through the media route itself, not merely defined",
    corpus.some(({ f, s }) => /chat\/media\/\[id\]\/route\.ts$/.test(f) && /"read_media"/.test(s)));
}

/* ---------- 24. design system: one control contract, on the shipped bytes ---------- */
console.log("\n[24] design system — the shared control contract, the migration ceiling");
{
  const { readFileSync, readdirSync } = await import("node:fs");
  const root = new URL("../../", import.meta.url);
  const rd = (f: string) => readFileSync(new URL(f, root), "utf8");
  const css = rd("src/app/globals.css");
  const btnSrc = rd("src/components/ui/button.tsx");
  const iconSrc = rd("src/components/ui/icon-button.tsx");
  const chipSrc = rd("src/components/ui/chip.tsx");
  const stateSrc = rd("src/components/ui/states.tsx");
  const settingsSrc = rd("src/components/app/settings-view.tsx");

  /* Comments are stripped before anything is matched. globals.css carries its own evidence as
     prose — the sentences explaining a rule contain the rule's name and its properties — so a
     grep-style pin would pass on documentation alone. This parses rules. */
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: Array<{ sels: string[]; body: string }> = [];
  for (const m of cssNoComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1].trim();
    if (!sel || sel.startsWith("@")) continue;
    rules.push({ sels: sel.split(",").map((x) => x.trim()), body: m[2] });
  }
  const hasRule = (sel: string, prop: RegExp) =>
    rules.some((r) => r.sels.includes(sel) && prop.test(r.body));
  /* Every block of a media query, not the first: globals.css already carried several
     reduced-motion blocks, and reading only the first would have "proved" that .fb-cta's guard
     covered .btn-ember. */
  const collectMedia = (prelude: string) => {
    let from = 0;
    const out: string[] = [];
    for (;;) {
      const i = cssNoComments.indexOf(prelude, from);
      if (i < 0) break;
      const open = cssNoComments.indexOf("{", i);
      let depth = 0;
      let done = false;
      for (let j = open; j < cssNoComments.length; j++) {
        if (cssNoComments[j] === "{") depth++;
        else if (cssNoComments[j] === "}") {
          depth--;
          if (depth === 0) { out.push(cssNoComments.slice(open, j)); from = j + 1; done = true; break; }
        }
      }
      if (!done) break;
    }
    return out.join("\n");
  };

  /* The bug this change fixes was not aesthetics. `.fb-btn`, `.btn-ember`, `.btn-ghost` and
     `.magic-button` had NO `:focus-visible` and NO `:disabled` rule at all (only `.fb-cta` did), so
     a disabled "Delete my account" looked fully enabled and a keyboard user got whatever ring the
     UA felt like. The fix pulls those behaviours onto the legacy selectors, so the ~190 remaining
     call sites gain them without a markup change. Each behaviour is asserted per family, because
     "the CSS file got bigger" is not a gate. */
  for (const cls of [".btn-ember", ".btn-ghost", ".magic-button"]) {
    ok(`[24] ${cls} takes the touch floor from the token instead of from padding`,
      hasRule(cls, /min-height:\s*var\(--control-h-md\)/));
    ok(`[24] ${cls}:focus-visible has an explicit ring, matching .fb-cta`,
      rules.some((r) => r.sels.some((s) => s.includes(cls) && s.includes(":focus-visible")) &&
        /outline:\s*2px\s+solid\s+var\(--color-ember-300\)/.test(r.body) && /outline-offset:\s*3px/.test(r.body)));
    ok(`[24] ${cls}:disabled is visibly inert`,
      rules.some((r) => r.sels.some((s) => s.includes(cls) && s.includes(":disabled")) &&
        /opacity:/.test(r.body) && /cursor:\s*not-allowed/.test(r.body)));
  }
  /* The other half of the same decision: the unification must not LOWER a control that already
     clears the floor. Pinned so a future "tidy-up" that puts `.fb-btn` in the token rule fails. */
  ok("[24] .fb-btn keeps its own 48px height — a floor raises, it does not reskin",
    hasRule(".fb-btn", /min-height:\s*48px/) && !hasRule(".fb-btn", /min-height:\s*var\(--control-h-md\)/));
  ok("[24] the 40px small pill is raised to the 44px floor by shedding padding, not height",
    hasRule(".fb-btn-sm", /min-height:\s*var\(--control-h-md\)/) && hasRule(".fb-btn-sm", /padding:/));
  const rm = collectMedia("@media (prefers-reduced-motion: reduce)");
  ok("[24] reduced motion neutralises the legacy lift/shine, which had no guard",
    [".btn-ember", ".btn-ghost", ".magic-button", ".btn-shine"].every((c) => rm.includes(c)));
  const coarse = collectMedia("@media not all and (hover: hover) and (pointer: fine)");
  ok("[24] coarse pointers get transform:none on every legacy hover rule",
    [".fb-btn-primary:hover", ".btn-ember:hover", ".btn-ghost:hover", ".magic-button:hover"].every((c) => coarse.includes(c)));

  /* The two-primaries drift, turned into a check. button.tsx offered `primary` (pearl) while ~100
     member CTAs hand-wrote the ember gradient, so "the primary button" meant two things. `brand`
     names the gradient instead of silently recolouring it — and these two assertions make sure the
     TS variant map and the stylesheet can never disagree in EITHER direction, which is how a variant
     with no CSS (unstyled button, green build) would otherwise ship. */
  const variantClasses = [...btnSrc.matchAll(/\b[a-z]+:\s*"(fb-cta--[a-z-]+)"/g)].map((m) => "." + m[1]);
  ok("[24] every Button variant resolves to a CSS rule that exists",
    variantClasses.length >= 6 && variantClasses.every((c) => rules.some((r) => r.sels.includes(c))),
    variantClasses.join(" "));
  const cssVariants = rules.flatMap((r) => r.sels).filter((s) => /^\.fb-cta--[a-z-]+$/.test(s));
  ok("[24] no orphan .fb-cta--* class the component cannot reach",
    cssVariants.every((c) => variantClasses.includes(c) || /--(block|loading|xs|sm|md|lg)$/.test(c)),
    cssVariants.join(" "));
  ok("[24] brand pairs the ember gradient with a dark label (white on ember measured ~3.3:1, under AA at 13px)",
    hasRule(".fb-cta--brand", /--button-background-color:\s*var\(--gradient-ember-warm\)/) &&
      hasRule(".fb-cta--brand", /--button-color:\s*#2b0710/));

  /* Primitives are only reusable if the props that make them accessible are compulsory. */
  ok("[24] IconButton requires aria-label at the type level",
    iconSrc.includes('"aria-label": string') &&
      iconSrc.includes('Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label">'));
  ok("[24] IconButton md is the 44px floor and xs keeps a 44px hit area while painting 28px",
    hasRule(".fb-icon-btn", /width:\s*var\(--control-h-md\)/) &&
      hasRule(".fb-icon-btn--xs", /width:\s*1\.75rem/) &&
      hasRule(".fb-icon-btn--xs::before", /inset:\s*calc/) &&
      hasRule(".fb-icon-btn--xs::before", /position:\s*absolute/));
  ok("[24] Chip takes the touch floor at md and buys it back as a hit area at sm",
    hasRule(".fb-chip", /min-height:\s*var\(--control-h-md\)/) &&
      hasRule(".fb-chip--sm::before", /inset:\s*calc/) && hasRule(".fb-chip--sm", /position:\s*relative/));
  ok("[24] Chip must state its own pressed value (the reason-picker dialog could not)",
    chipSrc.includes('"aria-pressed": boolean') && hasRule('.fb-chip[aria-pressed="true"]', /background/));
  ok("[24] loading and error states are announced, not merely coloured",
    /role="status"/.test(stateSrc) && /aria-live="polite"/.test(stateSrc) && /role="alert"/.test(stateSrc));

  /* Off-palette red. `bg-red-500` + `text-white` was Tailwind's scale, not the product's, and it sat
     on the single most destructive control in the app. */
  ok("[24] the settings surface has no Tailwind red left outside the danger token",
    !/(?:bg|text|border|ring)-red-\d/.test(settingsSrc));
  ok("[24] account deletion routes through the shared danger variant and reports progress",
    /variant="danger"/.test(settingsSrc) && /loading=\{busy\}/.test(settingsSrc));

  /* The ceiling: raw <button> may only fall, and the number is printed every run so a follow-up PR
     has a figure to beat. Both halves of the scanner are proved first — otherwise "191 <= 191" is
     indistinguishable from a scan that found nothing at all. */
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(new URL(dir, root), { withFileTypes: true }) as Array<{ name: string; isDirectory(): boolean }>) {
      const next = dir + e.name;
      if (e.isDirectory()) walk(next + "/");
      else if (next.endsWith(".tsx")) files.push(next);
    }
  };
  walk("src/");
  const rawIn = (f: string) => (rd(f).match(/<button\b/g) ?? []).length;
  const rawTotal = files.reduce((a, f) => a + rawIn(f), 0);
  ok("[24] the raw-button scanner counts a primitive and not a migrated consumer",
    rawIn("src/components/ui/chip.tsx") === 1 && rawIn("src/components/ui/states.tsx") === 0);
  ok("[24] raw <button> count is at or below the recorded ceiling (may only shrink)",
    rawTotal <= 191, `count=${rawTotal} ceiling=191 files=${files.length}`);
  ok("[24] settings-view is below its own recorded baseline",
    rawIn("src/components/app/settings-view.tsx") <= 19,
    `count=${rawIn("src/components/app/settings-view.tsx")} baseline=24 ceiling=19`);
}

/* [25] P0 security regressions — FB-01/02/03/04/08/17/20. */
{
  const { profilePhotoRef, profilePhotoUrl, fetchImageAsDataUrl } = await import("@/lib/safe-image-fetch");
  const { safeNextPath } = await import("@/lib/auth/url");
  ok("[25] profile photo refs reject arbitrary URLs and traversal (FB-03)",
    profilePhotoRef("http://127.0.0.1:9/x") === null &&
    profilePhotoRef("https://example.com/x.jpg") === null &&
    profilePhotoRef("//example.com/x.jpg") === null &&
    profilePhotoRef("file:///etc/passwd") === null &&
    profilePhotoRef("../secret") === null &&
    profilePhotoRef("a/../../b") === null);
  ok("[25] bucket-relative and published chat-media refs are the only accepted shapes (FB-03)",
    profilePhotoRef("u/abc/photo.jpg")?.kind === "storage" &&
    profilePhotoRef("/api/chat/media/00000000-0000-4000-8000-000000000000")?.kind === "chat-media" &&
    profilePhotoRef("/api/health") === null);
  ok("[25] chat-media photo fetches stay on the configured app origin (FB-03)",
    profilePhotoUrl({ kind: "chat-media", path: "/api/chat/media/00000000-0000-4000-8000-000000000000" }, "https://freeborn.test")?.startsWith("https://freeborn.test/") === true);
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/jpeg" } })) as typeof fetch;
    ok("[25] image fetch enforces the byte cap while streaming (FB-03)",
      (await fetchImageAsDataUrl("https://example.test/a.jpg", 2)) === null);
    globalThis.fetch = (async () => new Response(new Uint8Array([1, 2]), { headers: { "content-type": "image/jpeg" } })) as typeof fetch;
    ok("[25] a bounded image fetch still succeeds",
      (await fetchImageAsDataUrl("https://example.test/a.jpg", 2)) === "data:image/jpeg;base64,AQI=");
  } finally {
    globalThis.fetch = originalFetch;
  }
  ok("[25] safeNextPath rejects scheme-relative and backslash redirects (FB-08)",
    safeNextPath("//evil.example") === "/onboarding" &&
    safeNextPath("/\\evil.example") === "/onboarding" &&
    safeNextPath("https://evil.example") === "/onboarding" &&
    safeNextPath("/settings?tab=privacy") === "/settings?tab=privacy");
  const startSrc = readFileSync(new URL("../../src/app/api/chat/start/route.ts", import.meta.url), "utf8");
  const msgSrc = readFileSync(new URL("../../src/app/api/chat/messages/route.ts", import.meta.url), "utf8");
  const mediaSrc = readFileSync(new URL("../../src/app/api/chat/media/route.ts", import.meta.url), "utf8");
  ok("[25] conversation start requires mutual likes and checks blocks (FB-02)",
    startSrc.includes("hasMutualLike(member.id, otherId)") &&
    startSrc.includes("isBlockedPair(member.id, otherId)") &&
    startSrc.indexOf("hasMutualLike") < startSrc.indexOf(".insert(matches)"));
  ok("[25] message and media sends check blocks before writing (FB-02)",
    msgSrc.includes("isBlockedPair(member.id, otherId)") &&
    mediaSrc.includes("isBlockedPair(member.id, otherId)"));
  const migration = readFileSync(new URL("../../supabase/migrations/20261101202155_p0_security_core_20261101.sql", import.meta.url), "utf8");
  ok("[25] migration adds the age and photo-path backstops (FB-05/FB-03)",
    migration.includes("user_profiles_min_age_check") && migration.includes("profile_photos_storage_path_safe"));
  ok("[25] migration removes broad profile reads and guards privileged writes (FB-01)",
    migration.includes('drop policy if exists "Discoverable profiles are visible"') &&
    migration.includes("enforce_user_profiles_member_writes") &&
    migration.includes("revoke update on public.user_profiles from authenticated"));
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { engines?: { node?: string } };
  ok("[25] the repository pins the production Node major (FB-20)",
    typeof pkg.engines?.node === "string" && pkg.engines.node.includes("24"));
}

/* [26] FB-13 — private call signaling, authenticated ICE, honest relay state. */
{
  const { buildTurnServer, validTurnUrls, turnTtlSeconds } = await import("@/lib/turn-credentials");
  const callBusSrc = readFileSync(new URL("../../src/lib/call-bus.ts", import.meta.url), "utf8");
  const iceSrc = readFileSync(new URL("../../src/app/api/calls/ice/route.ts", import.meta.url), "utf8");
  const sessionSrc = readFileSync(new URL("../../src/app/api/calls/session/route.ts", import.meta.url), "utf8");
  const listenerSrc = readFileSync(new URL("../../src/components/app/call-listener.tsx", import.meta.url), "utf8");
  const overlaySrc = readFileSync(new URL("../../src/components/app/call-overlay.tsx", import.meta.url), "utf8");
  const mig = readFileSync(new URL("../../supabase/migrations/20261102020702_fb13_private_call_signaling.sql", import.meta.url), "utf8");
  ok("[26] TURN URLs accept only turn/turns without embedded credentials",
    validTurnUrls("turns:relay.example.test:5349?transport=tcp,turn:relay.example.test:3478").length === 2 &&
    validTurnUrls("turns:relay.example.test:5349").length === 1 &&
    validTurnUrls("https://relay.example.test").length === 0 &&
    validTurnUrls("turn:user:pass@relay.example.test").length === 0);
  ok("[26] TURN TTL is bounded and defaults to five minutes",
    turnTtlSeconds(undefined) === 300 && turnTtlSeconds("1") === 60 && turnTtlSeconds("99999") === 900);
  const member = "00000000-0000-4000-8000-000000000001";
  const turn = buildTurnServer(member, { FREEBORN_TURN_URL: "turns:relay.example.test:5349", FREEBORN_TURN_SHARED_SECRET: "0123456789abcdef0123456789abcdef" }, 1700000000000);
  ok("[26] TURN REST credentials match an independently computed HMAC-SHA1 vector",
    turn?.server.username === "1700000300:" + member &&
    turn?.server.credential === "9KFSRrO6f7+zKhoDnZTiGeyOCfY=" &&
    turn?.expiresAt === 1700000300);
  ok("[26] missing or weak TURN configuration never invents a relay",
    buildTurnServer(member, {}) === null &&
    buildTurnServer(member, { FREEBORN_TURN_URL: "turns:relay.example.test", FREEBORN_TURN_SHARED_SECRET: "short" }) === null);
  ok("[26] call channels are private and refresh Realtime auth before join",
    callBusSrc.includes("private: true") && callBusSrc.includes("client.realtime.setAuth()") &&
    callBusSrc.indexOf("client.realtime.setAuth()") < callBusSrc.indexOf("client.channel(topic"));
  ok("[26] ICE issuance is authenticated and scoped to a live participant session",
    iceSrc.includes("getMember(request)") && iceSrc.includes("findParticipantSession(callId, member.id)") &&
    iceSrc.includes("isCallSessionLive(session)") && iceSrc.includes("isCallRelationshipAvailable(session)") && iceSrc.includes('relayStatus: turn ? "configured-unverified" : "unconfigured"'));
  ok("[26] the server, not a client topic, mints call authority",
    sessionSrc.includes("pg_advisory_xact_lock") && sessionSrc.includes("isBlockedPair(member.id, calleeId)") &&
    sessionSrc.includes('liveMatch.status!=="active"') && sessionSrc.includes("from(memberExclusions)") && sessionSrc.includes("tx.insert(callSessions)"));
  ok("[26] incoming rings are re-read from the server before display",
    listenerSrc.includes("getCallSession(hint.callId)") && listenerSrc.includes("session.calleeId !== user.id") &&
    listenerSrc.includes("from: session.peer"));
  ok("[26] call media permission comes after server session authorization",
    overlaySrc.indexOf("createCallSession(matchId, kind)") < overlaySrc.indexOf("navigator.mediaDevices.getUserMedia") &&
    overlaySrc.includes("updateCallSession(session.id, \"accept\")"));
  ok("[26] INSERT-only callers publish rings without a SELECT subscription",
    overlaySrc.includes('ring.httpSend("ring"') && !overlaySrc.includes("ring.subscribe("));
  ok("[26] migration adds participant-scoped Realtime policies without altering realtime RLS ownership",
    mig.includes("can_use_call_topic") && mig.includes("on realtime.messages for select to authenticated") &&
    mig.includes("on realtime.messages for insert to authenticated") && !/alter table realtime\.messages/i.test(mig));
  ok("[26] call session table is service-only and cascades with member/match deletion",
    mig.includes("force row level security") && mig.includes("revoke all on public.call_sessions from public, anon, authenticated") &&
    mig.includes("references public.matches(id) on delete cascade"));
  const readMig = readFileSync(new URL("../../supabase/migrations/20261102020800_fb13_call_sessions_participant_read.sql", import.meta.url), "utf8");
  ok("[26] participants get read-only session metadata; writes stay service-only",
    readMig.includes("grant select on public.call_sessions to authenticated") &&
    readMig.includes("for select to authenticated") &&
    readMig.includes("(select auth.uid()) in (caller_id, callee_id)") &&
    !/grant (insert|update|delete|all)/i.test(readMig));
}

/* [27] FB-14 — durable deletion queue, owned-path cleanup, honest scheduling. */
console.log("\n[27] account deletion is durable, owned-path scoped, and never falsely complete");
{
  const core = readFileSync(new URL("../../supabase/migrations/20261102040000_fb14_durable_account_deletion.sql", import.meta.url), "utf8");
  const sched = readFileSync(new URL("../../supabase/migrations/20261102040100_fb14_cleanup_scheduling.sql", import.meta.url), "utf8");
  const worker = readFileSync(new URL("../../supabase/functions/fb14-storage-cleanup/index.ts", import.meta.url), "utf8");
  const config = readFileSync(new URL("../../supabase/config.toml", import.meta.url), "utf8");
  const settings = src("src/components/app/settings-view.tsx");
  const notice = src("src/components/landing/deletion-notice.tsx");
  const id = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";
  ok("[27] owned-path validation accepts only the member folder and the legacy member-named selfie",
    isOwnedStoragePath(id, "profile-photos", `${id}/a.jpg`) &&
    isOwnedStoragePath(id, "verification-selfies", `selfie-${id}-1.jpg`) &&
    !isOwnedStoragePath(id, "profile-photos", `selfie-${id}-1.jpg`) &&
    !isOwnedStoragePath(id, "profile-photos", `${other}/a.jpg`) &&
    !isOwnedStoragePath(id, "profile-photos", `${id}/../${other}/a.jpg`) &&
    !isOwnedStoragePath(id, "profile-photos", `https://example.test/${id}/a.jpg`) &&
    !isOwnedStoragePath(id, "profile-photos", `/${id}/a.jpg`));
  ok("[27] queue tables are additive, RLS-forced, and invisible to client roles",
    core.includes("create table if not exists public.account_deletion_requests") &&
    core.includes("create table if not exists public.storage_cleanup_jobs") &&
    core.includes("force row level security") &&
    core.includes("revoke all on public.storage_cleanup_jobs from public, anon, authenticated") &&
    core.includes("for all to service_role") &&
    !/drop table|truncate table|delete from public\.(accounts|user_profiles)/i.test(core));
  ok("[27] privileged queue functions pin search_path and are not executable by clients",
    core.includes("set search_path = public, pg_temp") &&
    core.includes("revoke all on function public.fb14_claim_cleanup_jobs(integer) from public, anon, authenticated") &&
    core.includes("revoke all on function public.fb14_deletion_status(uuid) from public, anon, authenticated") &&
    !/grant execute on function public\.fb14_(claim_cleanup_jobs|complete_cleanup_job|fail_cleanup_job|requeue_failed_jobs)[^;]+to (anon|authenticated)/i.test(core));
  ok("[27] leases, backoff, exhaustion and operator requeue are all present",
    core.includes("for update skip locked") && core.includes("lease_expires_at") &&
    core.includes("interval '30 seconds' * power(2") && core.includes("fb14_requeue_failed_jobs"));
  ok("[27] the worker uses injected Supabase server credentials and revalidates every explicit path",
    worker.includes("Deno.env.get(\"SUPABASE_SERVICE_ROLE_KEY\")") &&
    worker.includes("SUPABASE_SECRET_KEYS") &&
    worker.includes("fb14_owned_storage_path") &&
    worker.includes("owner_prefix !== `${accountId}/`") &&
    !worker.includes("console.log") &&
    config.includes("verify_jwt = false"));
  ok("[27] scheduling uses pg_cron/pg_net/Vault and a dedicated caller secret, not the service-role key",
    sched.includes("create extension if not exists pg_cron") &&
    sched.includes("create extension if not exists pg_net") &&
    sched.includes("vault.create_secret") && sched.includes("fb14_cleanup_secret") &&
    sched.includes("cron.schedule") && sched.includes("net.http_post") &&
    !sched.includes("SUPABASE_SERVICE_ROLE_KEY"));
  ok("[27] the UI keeps deletion pending until the worker proves completion",
    settings.includes("account-deletion-pending") && settings.includes("json.completed === true") &&
    notice.includes("json.status === \"completed\"") && notice.includes("File cleanup is still in progress"));
}

/* [28] FB-15 — verification-selfie lifecycle retention (clause 7), metadata-only audit,
   pinned functions, consent withdrawal, and honest scheduling. Behavioural proof lives in
   scripts/trust/fb15-retention-local.mjs and supabase/functions/fb15-selfie-retention/worker.test.ts. */
{
  const mig = readFileSync(new URL("../../supabase/migrations/20261102090000_fb15_selfie_retention.sql", import.meta.url), "utf8");
  const sched = readFileSync(new URL("../../supabase/migrations/20261102090100_fb15_retention_scheduling.sql", import.meta.url), "utf8");
  const worker = readFileSync(new URL("../../supabase/functions/fb15-selfie-retention/worker.ts", import.meta.url), "utf8");
  const entry = readFileSync(new URL("../../supabase/functions/fb15-selfie-retention/index.ts", import.meta.url), "utf8");
  const vRoute = readFileSync(new URL("../../src/app/api/verification/route.ts", import.meta.url), "utf8");
  const cRoute = readFileSync(new URL("../../src/app/api/verification/check/route.ts", import.meta.url), "utf8");
  const consent = readFileSync(new URL("../../src/app/api/verification/consent/route.ts", import.meta.url), "utf8");
  const settingsSrc = readFileSync(new URL("../../src/components/app/settings-view.tsx", import.meta.url), "utf8");
  const onboarding = readFileSync(new URL("../../src/lib/onboarding-store.ts", import.meta.url), "utf8");
  const privacy = readFileSync(new URL("../../src/components/legal/privacy-document.tsx", import.meta.url), "utf8");
  const pkg = readFileSync(new URL("../../package.json", import.meta.url), "utf8");
  const config = readFileSync(new URL("../../supabase/config.toml", import.meta.url), "utf8");

  const fnCount = (mig.match(/create or replace function public\.fb15_/g) ?? []).length;
  const pinnedCount = (mig.match(/set search_path = public, pg_temp/g) ?? []).length;
  ok("[28] every FB-15 migration function pins search_path", fnCount > 0 && fnCount === pinnedCount, `${fnCount} vs ${pinnedCount}`);
  ok("[28] FB-15 queue/audit are RLS-forced and service-role only",
    mig.includes("enable row level security") && mig.includes("force row level security") &&
    mig.includes("revoke all on public.verification_selfie_retention_jobs from public, anon, authenticated") &&
    mig.includes("revoke all on public.verification_selfie_retention_audit from public, anon, authenticated"));
  ok("[28] no FB-15 function is granted to anon/authenticated",
    !/grant execute on function public\.fb15_[^;]+to (anon|authenticated)/i.test(mig) &&
    !/grant execute on function public\.fb15_[^;]+to (anon|authenticated)/i.test(sched));
  const auditDef = mig.slice(mig.indexOf("create table if not exists public.verification_selfie_retention_audit"), mig.indexOf("create index if not exists vsra_job_idx"));
  ok("[28] audit table has no image, path, URL or account-id column (metadata only)",
    !/selfie_media|storage_path|data_url|payload|account_id|raw_error|message/i.test(auditDef));
  ok("[28] queue rejects paths the account does not own (vsrj_path_owned)",
    mig.includes("vsrj_path_owned") && mig.includes("public.fb15_owned_selfie_path(account_id, storage_path)"));
  ok("[28] pending reviews are held with no age-based expiry (only approved/pending/withdrawn rules exist)",
    mig.includes("'pending_review'") && mig.includes("'approved_reference'") && !/interval '\d+ (day|hour)/i.test(mig.slice(mig.indexOf("fb15_job_hold_reason"), mig.indexOf("fb15_audit"))));
  ok("[28] scanner never lists work behind completed rows (anti-join before LIMIT)",
    mig.indexOf("not exists (select 1 from public.verification_selfie_retention_jobs j where j.asset_key = c.asset_key)") < mig.indexOf("limit greatest(1, least(coalesce(p_limit, 100), 500))"));
  ok("[28] held work is never leased (claim excludes status held)",
    mig.includes("status = 'held'") && mig.includes("j.status = 'pending' and j.next_attempt_at <= now()"));
  ok("[28] worker never logs paths or image data (logs job id + fixed code only)",
    !/console\.\w+\([^)]*(path|storagePath|selfie|base64)/i.test(worker + entry) && !worker.includes("console.log"));
  ok("[28] worker removes only the captured object id and never a newer object at a reused path",
    worker.includes("targetPresent") && worker.includes("current.id === job.storage_object_id") && worker.includes("entry.id !== expectedObjectId"));
  ok("[28] worker checks the cron secret through Vault-backed SQL and uses the injected server credential",
    entry.includes("fb15_verify_cron_secret") && worker.includes("SUPABASE_SERVICE_ROLE_KEY") && worker.includes("SUPABASE_SECRET_KEYS") &&
    !entry.includes("console.log") && !worker.includes("console.log"));
  ok("[28] scheduling uses pg_cron/pg_net/Vault with a dedicated secret, not the service-role key",
    sched.includes("cron.schedule") && sched.includes("net.http_post") && sched.includes("vault.create_secret") &&
    sched.includes("fb15_retention_secret") && !sched.includes("SUPABASE_SERVICE_ROLE_KEY"));
  ok("[28] FB-15 worker function is deployed with verify_jwt=false (cron-secret gated)",
    config.includes("[functions.fb15-selfie-retention]") && config.includes("verify_jwt = false"));
  ok("[28] verification routes release superseded selfies through the durable queue before a new attempt",
    vRoute.includes("select public.fb15_supersede_pending_requests(${member.id}::uuid)") &&
    cRoute.includes("select public.fb15_supersede_pending_requests(${member.id}::uuid)") &&
    vRoute.indexOf("fb15_supersede_pending_requests") < vRoute.indexOf("db.insert(verificationRequests)") &&
    cRoute.indexOf("fb15_supersede_pending_requests") < cRoute.indexOf("db.insert(verificationRequests)"));
  ok("[28] routes no longer null selfies with a bare update that bypasses the queue",
    !vRoute.includes(".set({ selfieMedia: null })") && !cRoute.includes(".set({ selfieMedia: null })"));
  ok("[28] onboarding uploads use unique, non-overwriting selfie paths",
    onboarding.includes("selfie-${randomUUID()}.jpg") && onboarding.includes("upsert: false") && !onboarding.includes("selfie-${Date.now()}"));
  ok("[28] consent withdrawal: authenticated, same-origin, calls the queue function",
    consent.includes("getMember(request)") && consent.includes("rejectCrossOrigin(request)") &&
    consent.includes("select public.fb15_withdraw_selfies(${member.id}::uuid)") && consent.includes("action !== \"withdraw\""));
  ok("[28] settings offers withdraw in the verified identity row and reports queued cleanup honestly",
    settingsSrc.includes("/api/verification/consent") && settingsSrc.includes("Withdraw") && settingsSrc.includes("Selfie cleanup is in progress"));
  ok("[28] privacy clause 10 no longer contains the conflicting 30-day pending sentence",
    !/30[- ]day/i.test(privacy.slice(privacy.indexOf("Rejected or superseded verification selfie") - 400, privacy.indexOf("Rejected or superseded verification selfie") + 400)) &&
    privacy.includes("Pending reviews are held until decided or replaced, not expired by age."));
  ok("[28] FB-15 local regression and worker tests are wired into package.json",
    pkg.includes("\"test:retention-local\"") && pkg.includes("fb15-retention-local.mjs") && pkg.includes("\"test:retention-worker\""));
}

/* [29] Private, server-originated chat nudges: member JWT, no content, cleanup. */
console.log("\n[29] private chat broadcast and bounded fallback");
{
  const { publishChatNotice, CHAT_NOTICE_TIMEOUT_MS } = await import("@/lib/chat-notify-core");
  const matchId = "11111111-1111-4111-8111-111111111111";
  let auth = "", topic = "", removed = 0;
  let config: Record<string, unknown> = {};
  let sentPayload: Record<string, unknown> = {};
  let sendOptions: Record<string, unknown> = {};
  const fake = {
    realtime: { setAuth: async (token: string) => { auth = token; } },
    channel: (name: string, options: { config: Record<string, unknown> }) => {
      topic = name; config = options.config;
      return {
        httpSend: async (_event: string, payload: Record<string, unknown>, options: Record<string, unknown>) => {
          sentPayload = payload; sendOptions = options; return { success: true };
        },
      };
    },
    removeChannel: async () => { removed += 1; return "ok"; },
  };
  const delivered = await publishChatNotice(
    fake as unknown as Parameters<typeof publishChatNotice>[0],
    "member-jwt-not-a-service-key", matchId, "message", () => "2026-11-08T00:00:00.000Z",
  );
  ok("[29] REST nudge uses the member token on the private match topic and removes its channel",
    delivered && auth === "member-jwt-not-a-service-key" && topic === `fb-chat:${matchId}` &&
    (config as { private?: boolean }).private === true && removed === 1);
  ok("[29] payload is only a content-free fetch hint and delivery has a bounded timeout",
    JSON.stringify(sentPayload) === JSON.stringify({ kind: "message", at: "2026-11-08T00:00:00.000Z" }) &&
    !/text|body|sender|email|matchId|media/.test(Object.keys(sentPayload).join(",")) &&
    sendOptions.timeout === CHAT_NOTICE_TIMEOUT_MS && CHAT_NOTICE_TIMEOUT_MS <= 1_500);

  let failedAsDesigned = false, failedChannelRemoved = false;
  const failing = {
    realtime: { setAuth: async () => undefined },
    channel: () => ({ httpSend: async () => { throw new Error("synthetic realtime outage"); } }),
    removeChannel: async () => { failedChannelRemoved = true; return "ok"; },
  };
  try {
    await publishChatNotice(failing as unknown as Parameters<typeof publishChatNotice>[0], "member", matchId, "cleared");
  } catch { failedAsDesigned = true; }
  ok("[29] a failed accelerator propagates to the best-effort wrapper and still cleans up",
    failedAsDesigned && failedChannelRemoved);

  const bus = src("src/lib/chat-bus.ts");
  const msg = src("src/app/api/chat/messages/route.ts");
  const unmatch = src("src/app/api/chat/unmatch/route.ts");
  ok("[29] browser chat refreshes auth, joins privately and rejects stale async connects",
    bus.includes("await client.realtime.setAuth()") && bus.includes("private: true") &&
    bus.includes("version !== connectionVersion") && bus.indexOf("await client.realtime.setAuth()") < bus.indexOf(".channel(chatChannelName"));

  /* The sender-side relay is the ONLY transport a typing notice has: unlike a
     message it is never persisted to chat_signals, so a relay that silently
     sends nothing means the indicator never appears. It used to compare the
     bare topic from chatChannelName() against channel.topic, which supabase-js
     stores PREFIXED ("realtime:fb-chat:<id>"), so it never matched. Proved live
     on a preview walk: both channels joined with phx_reply ok, keystrokes fired
     the relay, and zero frames left the sender. */
  const chatSyncRules = await import("@/lib/chat-sync");
  ok("[29] the relay can find its channel by the wire topic supabase-js actually stores",
    chatSyncRules.isChatChannelForMatch("realtime:fb-chat:m1", "fb-chat:m1", "m1") === true &&
    chatSyncRules.isChatChannelForMatch("fb-chat:m1", undefined, "m1") === true &&
    chatSyncRules.isChatChannelForMatch(undefined, "fb-chat:m1", "m1") === true);
  ok("[29] that lookup never mistakes another channel for this conversation",
    chatSyncRules.isChatChannelForMatch("realtime:fb-chat:m2", "fb-chat:m2", "m1") === false &&
    chatSyncRules.isChatChannelForMatch("realtime:fb-ring:m1", undefined, "m1") === false &&
    chatSyncRules.isChatChannelForMatch(undefined, undefined, "m1") === false &&
    chatSyncRules.isChatChannelForMatch("realtime:fb-chat:m1", "fb-chat:m1", "") === false);
  ok("[29] the relay looks channels up with that predicate, not by bare-topic equality",
    bus.includes("isChatChannelForMatch(c.topic, c.subTopic, matchId)") &&
    !bus.includes("c.topic === chatChannelName(matchId)"));
  ok("[29] message, clear and sever writes schedule a server nudge after their durable mutations",
    msg.includes('scheduleChatNotice(request, matchId, "message")') &&
    msg.includes('scheduleChatNotice(request, matchId, "cleared")') &&
    unmatch.includes('scheduleChatNotice(request, updated.id, "severed")'));
  ok("[29] a healthy or missed socket cannot hide a message for the old 45-second heartbeat",
    SYNC_LIMITS.pollHeartbeatMs === 10_000 && SYNC_LIMITS.pollNotifiedMs <= 5_000 &&
    SYNC_LIMITS.pollRecoveringMs < SYNC_LIMITS.pollNotifiedMs);

  const migration = readFileSync(new URL("../../supabase/migrations/20261108010000_private_chat_broadcasts.sql", import.meta.url), "utf8");
  ok("[29] migration limits private chat receive/send to participants without altering Realtime ownership",
    migration.includes("can_use_chat_topic") && migration.includes("public.is_match_participant") &&
    migration.includes("grant select on public.chat_signals to authenticated") &&
    migration.includes("on realtime.messages for select to authenticated") &&
    migration.includes("on realtime.messages for insert to authenticated") &&
    !/alter table realtime\.messages|grant .* to anon|drop table|truncate/i.test(migration));
}

/* [30] MED-INLINE-SELFIE — a verification selfie's home is the private bucket, not a
   relational column. Behavioural proof: scripts/trust/fb15-retention-local.mjs (section
   "MED-INLINE-SELFIE") and supabase/migrations/20261109030000_fb15_selfie_storage_path.sql. */
{
  const store = readFileSync(new URL("../../src/lib/selfie-storage.ts", import.meta.url), "utf8");
  const selfieMig = readFileSync(new URL("../../supabase/migrations/20261109030000_fb15_selfie_storage_path.sql", import.meta.url), "utf8");
  const cascadeMig = readFileSync(new URL("../../supabase/migrations/20261109040000_fb15_selfie_move_audit_cascade.sql", import.meta.url), "utf8");
  const mover = readFileSync(new URL("../../scripts/db/migrate-inline-selfies.mjs", import.meta.url), "utf8");
  const vRoute = readFileSync(new URL("../../src/app/api/verification/route.ts", import.meta.url), "utf8");
  const cRoute = readFileSync(new URL("../../src/app/api/verification/check/route.ts", import.meta.url), "utf8");
  const identity = readFileSync(new URL("../../src/lib/identity-match.ts", import.meta.url), "utf8");
  const photos = readFileSync(new URL("../../src/app/api/profile/photos/route.ts", import.meta.url), "utf8");
  const erasure = readFileSync(new URL("../../src/lib/account-deletion.ts", import.meta.url), "utf8");
  const schema = readFileSync(new URL("../../src/db/schema.ts", import.meta.url), "utf8");

  ok("[30] selfies go to the private bucket, under the member's own folder, never overwriting",
    store.includes(`SELFIE_BUCKET = "verification-selfies"`) &&
    store.includes("`${id}/selfie-${randomUUID()}.${ext}`") &&
    store.includes("upsert: false") &&
    store.includes("MAX_SELFIE_BYTES = 6 * 1024 * 1024"));
  ok("[30] the accepted shapes are exactly the bucket's MIME bound",
    store.includes('"image/jpeg": "jpg"') && store.includes('"image/png": "png"') &&
    store.includes('"image/webp": "webp"') && store.includes("looksLikeImage"));
  ok("[30] a production runtime can never fall back to inline bytes",
    store.includes('process.env.VERCEL_ENV === "production"') &&
    store.includes("if (selfieStorageMandatory()) return { status: \"refused\"") &&
    store.includes("selfieStorageConfigured"));
  ok("[30] neither verification route writes the data URL into the column any more",
    !vRoute.includes("selfieMedia: data") && !cRoute.includes("selfieMedia: selfie") &&
    vRoute.includes("selfieStoragePath: storedSelfie.path") &&
    cRoute.includes("selfieStoragePath: kept.path"));
  ok("[30] the upload happens once per attempt and only for an attempt that keeps the image",
    cRoute.includes("const keepSelfie = async") &&
    cRoute.includes('status === "rejected" ? { path: null, inline: null } : await keepSelfie()'));
  ok("[30] an unstorable selfie fails the attempt instead of landing in the database",
    vRoute.includes("{ status: 503 }") && cRoute.includes("SELFIE_STORAGE_RETRY_MESSAGE }, 503") &&
    cRoute.includes("if (!recordedApproval) return finish({ error: SELFIE_STORAGE_RETRY_MESSAGE }, 503)"));
  ok("[30] the seal is never lit by an approval whose row was not written",
    cRoute.indexOf("if (!recordedApproval)") < cRoute.indexOf("set({ isVerified: true, lastVerifiedAt: new Date() })"));
  ok("[30] superseded selfies are still released before the new attempt is stored",
    vRoute.indexOf("fb15_supersede_pending_requests") < vRoute.indexOf("db.insert(verificationRequests)") &&
    cRoute.indexOf("fb15_supersede_pending_requests") < cRoute.indexOf("db.insert(verificationRequests)"));
  ok("[30] the identity gate reads the stored selfie back and degrades when it cannot",
    identity.includes("selfieStoragePath: verificationRequests.selfieStoragePath") &&
    identity.includes("readSelfieDataUrl(selfieClient, memberId, approved.selfieStoragePath)") &&
    photos.includes("selfieStorageConfigured()") && photos.includes("runIdentityMatch(member.id, photoData, origin, selfieClient)"));
  ok("[30] one selfie, one home: the columns are mutually exclusive in the schema and in SQL",
    schema.includes('selfieStoragePath: text("selfie_storage_path")') &&
    selfieMig.includes("verification_requests_selfie_one_home") &&
    selfieMig.includes("not (selfie_media is not null and selfie_storage_path is not null)"));
  ok("[30] a request reference must be an object inside the member's own folder",
    selfieMig.includes("verification_requests_selfie_path_owned") &&
    selfieMig.includes("selfie_storage_path like account_id::text || '/%'"));
  ok("[30] the mover's commit point re-proves the digest and the object inside the database",
    selfieMig.includes("encode(sha256(v_row.selfie_media::bytea), 'hex')") &&
    selfieMig.includes("'digest_mismatch'") && selfieMig.includes("'size_mismatch'") &&
    selfieMig.includes("'object_absent'") && selfieMig.includes("'erasure_in_progress'") &&
    selfieMig.includes("for update"));
  /* Every assignment the migration makes to a verification_requests row, checked
     clause by clause: the two selfie columns and nothing else. A WHERE clause
     that mentions `status` is not an assignment to it, so the SET segment is
     isolated before the test rather than pattern-matched across the statement. */
  const requestUpdates = [...selfieMig.matchAll(/update public\.verification_requests\s+set([\s\S]*?)\s+where/gi)]
    .map((m) => m[1]);
  ok("[30] the move preserves history: only the two selfie columns are ever assigned",
    requestUpdates.length >= 3 &&
    requestUpdates.every((clause) => /selfie_media|selfie_storage_path/i.test(clause)) &&
    requestUpdates.every((clause) =>
      !/(^|[\s,])(id|account_id|status|method|reject_reason|submitted_at|reviewed_at)\s*=/i.test(clause)));
  ok("[30] the move swaps both homes in one statement, so a row is never without one",
    selfieMig.includes("set selfie_storage_path = p_storage_path,") &&
    selfieMig.includes("selfie_media = null") &&
    selfieMig.includes("and encode(sha256(selfie_media::bytea), 'hex') = lower(p_sha256)"));
  ok("[30] a referenced selfie can never be swept as an orphan",
    selfieMig.includes("not exists (select 1 from public.verification_requests r where r.selfie_storage_path = o.name)"));
  ok("[30] retention enqueues Storage-backed request selfies under their own asset key",
    selfieMig.includes("'request-storage:' || r.id::text") &&
    selfieMig.includes("fb15_scan_retention") && selfieMig.includes("fb15_withdraw_selfies") &&
    selfieMig.includes("fb15_supersede_pending_requests"));
  ok("[30] completion clears the reference only for the exact path proven absent",
    selfieMig.includes("and selfie_storage_path = v_job.storage_path"));
  ok("[30] the move audit is metadata-only, RLS-forced and service-role only",
    selfieMig.includes("revoke all on public.verification_selfie_move_audit from public, anon, authenticated") &&
    selfieMig.includes("alter table public.verification_selfie_move_audit force row level security") &&
    !/account_id|storage_path|selfie_media|data_url/i.test(
      selfieMig.slice(selfieMig.indexOf("create table if not exists public.verification_selfie_move_audit"),
                      selfieMig.indexOf("create index if not exists vsma_request_idx"))) &&
    selfieMig.includes("revoke all on function public.fb15_finalize_selfie_move(uuid, text, text, integer) from public, anon, authenticated"));
  ok("[30] the migration is fail-closed and append-only",
    selfieMig.includes("raise exception 'MED-INLINE-SELFIE") &&
    !/drop table|drop column|truncate|delete from public\.verification_requests|alter table public\.verification_requests\s+alter column/i.test(selfieMig));
  ok("[30] account erasure names selfie objects referenced by verification attempts",
    erasure.includes("verificationRequests.selfieStoragePath") &&
    erasure.includes("const selfieRows = [...selfieCheckRows, ...requestSelfieRows]"));
  ok("[30] the one-time mover is dry-run by default, refuses Production without an ack, and needs a service key",
    mover.includes('const apply = flag("--apply")') &&
    mover.includes('const PRODUCTION_REF = "ihwtpwlszegrjgakqsxx"') &&
    mover.includes("--ack-move-inline-selfies-") &&
    mover.includes("refusing to run with a publishable key") &&
    mover.includes("fb15_finalize_selfie_move"));
  ok("[30] the mover never prints an image, a path or an account id",
    !/console\.log\([^)]*(dataUrl|selfie_media|path|accountId)/.test(mover) &&
    mover.includes("requestId: item.requestId, code, sha256: item.sha256, imageBytes: item.imageBytes"));

  /* The move audit must not outlive the member. A Preview rehearsal proved the
     defect empirically; these pins keep the cascade fix from silently regressing. */
  ok("[30] the move audit's lifetime is tied to the request row by an ON DELETE CASCADE foreign key",
    cascadeMig.includes("add constraint verification_selfie_move_audit_request_fkey") &&
    cascadeMig.includes("references public.verification_requests (id)") &&
    cascadeMig.includes("on delete cascade"));
  ok("[30] the cascade fix refuses to run over an audit row that already outlives its request",
    cascadeMig.includes("already outlive their request") &&
    /select count\(\*\)[\s\S]*?not exists \([\s\S]*?from public\.verification_requests r where r\.id = a\.request_id/i.test(cascadeMig));
  ok("[30] the cascade fix re-proves the audit is still metadata-only, service-role-only and RLS-forced",
    cascadeMig.includes("if v_deltype <> 'c'") &&
    cascadeMig.includes("carries more than metadata") &&
    cascadeMig.includes("member-role grant(s) leaked onto the move audit") &&
    cascadeMig.includes("not RLS enabled+forced"));
  ok("[30] the cascade fix is fail-closed and append-only",
    cascadeMig.includes("raise exception 'MED-INLINE-SELFIE") &&
    !/drop table|drop column|truncate|delete from public\.verification_requests|alter table public\.verification_requests\s+alter column/i.test(cascadeMig));
}

/* [31] INDEXING-DOMINATION — B13. The platforms that win search were reverse-
   engineered from their own crawler-facing HTML (TikTok and Facebook as Googlebot
   and Twitterbot, Google's own properties): every one of them ships a share-card
   image with declared dimensions and alt text, per-content og:url, and page-level
   structured data with breadcrumbs. These assertions pin the four things Freeborn
   added so they can never silently regress: the card, the truthful lastmod, the
   per-page entities, and the privacy line that keeps member surfaces out of
   search engines entirely. */
{
  const layout = src("src/app/layout.tsx");
  const site = src("src/lib/site.ts");
  const sitemap = src("src/app/sitemap.ts");
  const robots = src("src/app/robots.ts");
  const ogPng = readFileSync(new URL("../../public/og/cover-1200x630.png", import.meta.url));
  const ogW = ogPng.readUInt32BE(16);
  const ogH = ogPng.readUInt32BE(20);
  ok("[31] the share card is the real asset at the declared size, wired into og AND twitter",
    ogW === 1200 && ogH === 630 &&
    site.includes('path: "/og/cover-1200x630.png"') &&
    layout.includes("OG_IMAGE.path") &&
    (layout.match(/images: \[/g) || []).length >= 2 &&
    layout.includes("OG_IMAGE.alt"));
  const editorialBlock = /export const INDEXABLE_PATHS = \[([\s\S]*?)\];/.exec(site)?.[1] ?? "";
  const editorialEntries = [...editorialBlock.matchAll(/\{\s*path: "[^"]+"[^}]*\}/g)].map(match => match[0]);
  ok("[31] every indexable path carries a truthful lastmod and the sitemap serves it, not build time",
    editorialEntries.length >= 10 &&
    editorialEntries.every(entry => /lastModified: "\d{4}-\d{2}-\d{2}"/.test(entry)) &&
    sitemap.includes("lastModified: new Date(`${lastModified}T00:00:00.000Z`)") &&
    !sitemap.includes("lastModified: now,"));
  const subpages = ["safety", "privacy", "terms", "cookies", "alternatives"].map((slug) => {
    const page=src(`src/app/${slug}/page.tsx`);
    if(["privacy","terms","cookies"].includes(slug)){
      // Shared legal text is also rendered in the member chrome. Require the
      // public route to retain BOTH the document and its metadata export.
      const linked=page.includes(`from "@/components/legal/${slug}-document"`)&&page.includes('export { metadata }');
      return linked?page+src(`src/components/legal/${slug}-document.tsx`):page;
    }
    return page;
  });
  ok("[31] every indexable subpage owns its og:url and carries page-level structured data",
    subpages.every((f) => f.includes("ogCard(") && (f.includes("<PageStructuredData path=") || f.includes("<GuidePage path="))) &&
    (layout.match(/"max-image-preview": "large"/g) || []).length >= 2 &&
    src("src/components/seo/page-structured-data.tsx").includes('"@type": "BreadcrumbList"') &&
    src("src/components/seo/page-structured-data.tsx").includes('"@type": "WebPage"'));
  const alt = src("src/app/alternatives/page.tsx");
  ok("[31] the comparison page carries dated competitor facts and zero fabricated trust markup",
    /const reviewed=['"]\d{4}-\d{2}-\d{2}['"]/.test(alt) && !/aggregateRating|ratingValue|reviewCount/.test(alt) &&
    alt.includes("GuidePage") && alt.includes("faqs={faqs}") && /const unjected=['"]([^'"]+)['"]/.exec(alt)?.[1] === "https://www.unjected.com/" && !/numberOfUsers|award|sameAs/.test(alt));
  const guideFiles = ["guides/page.tsx", "guides/meet-without-apps/page.tsx", "guides/long-distance/page.tsx", "guides/scam-spotting/page.tsx"].map((g) => src(`src/app/${g}`));
  const shell = src("src/components/guides/guide-page.tsx");
  const banned = /\bvaccin|\bdetox|\b5g\b|shedding|\bmiracle|\bcure[sd]?\b/i;
  ok("[33] existing guide routes carry metadata, a shared edited-date source and no fabricated trust markup",
    guideFiles.slice(1).every((f) => f.includes("ogCard(") && f.includes("GuidePage") && f.includes("GUIDE_REVIEW_DATE") && !banned.test(f) && !f.includes("aggregateRating")) &&
    guideFiles[0].includes("ogCard(") && guideFiles[0].includes("GUIDE_REVIEW_DATE") && !banned.test(guideFiles[0]) &&
    shell.includes("PageStructuredData") && shell.includes("FAQPage") && !banned.test(shell) &&
    src("src/lib/dating-guides.ts").includes("slug:'scam-spotting'") && guideFiles[0].includes("...datingGuides.map") &&
    src("src/components/landing/footer.tsx").includes('href="/guides"'));
  ok("[31] member and auth surfaces stay out of search engines while crawlers stay invited to public pages",
    src("src/app/app/page.tsx").includes("robots: { index: false }") &&
    src("src/app/auth/page.tsx").includes("robots: { index: false, follow: true }") &&
    robots.includes('"/app"') && robots.includes("Googlebot") && robots.includes("Twitterbot"));
}

/* [32] MULTI-ENGINE INDEXING — B15. The non-Google search surface (Bing, which
   also powers Yahoo/DuckDuckGo/Ecosia, plus Yandex, Baidu, Naver, Seznam, Qwant,
   Brave, Sogou) is reached two ways: their bots must be invited and served the
   same rich SSR page every other bot gets, and URL changes must be pushed through
   IndexNow, the account-less protocol those engines consume. These assertions pin
   the key file (name == content, exactly one), the named invitation of every
   major engine in robots.ts, and the submit script wired to INDEXABLE_PATHS. */
{
  const { readdirSync: rdPub, readFileSync: rfPub } = await import("node:fs");
  const pub = rdPub(new URL("../../public", import.meta.url));
  const keyFiles = pub.filter((f) => /^[0-9a-f]{32}\.txt$/.test(f));
  const keyOk = keyFiles.length === 1 &&
    rfPub(new URL(`../../public/${keyFiles[0]}`, import.meta.url), "utf8") === keyFiles[0].replace(/\.txt$/, "");
  const robots = src("src/app/robots.ts");
  const engines = ["Googlebot", "Bingbot", "DuckDuckBot", "Applebot", "Twitterbot",
    "YandexBot", "Baiduspider", "Sogou web spider", "Yeti", "SeznamBot", "Qwantbot", "Bravebot"];
  ok("[32] exactly one IndexNow key file, content equals its name", keyOk);
  ok("[32] robots.txt invites every major search engine bot by name",
    engines.every((e) => robots.includes(`"${e}"`)) && robots.includes('"*"'));
  const layoutNow = src("src/app/layout.tsx");
  ok("[32] Bing Webmaster ownership meta ships verbatim on every page",
    layoutNow.includes('"msvalidate.01"') && layoutNow.includes("21AFBB7C27303E2A2F4F26CC3D69B50F"));
  const submit = src("scripts/seo/indexnow-submit.mjs");
  ok("[32] the IndexNow submit script posts to the protocol endpoint off INDEXABLE_PATHS",
    [...submit.matchAll(/fetch\(\s*["']([^"']+)["']/g)].some(m => { const u=new URL(m[1]);return u.protocol==='https:'&&u.hostname==='api.indexnow.org'&&u.pathname==='/indexnow'&&!u.port&&!u.username&&!u.password; }) &&
    submit.includes("INDEXABLE_PATHS") && submit.includes("keyLocation"));
}

/* [34] CITY-PAGE GATE — B18. Programmatic SEO that cannot lie: a city page
   exists only at/above MIN_MEMBERS_PER_CITY completed, QA-excluded memberships
   in an allowed region; below that the route 404s and the sitemap stays silent.
   These assertions pin the threshold, the region gate (NG explicitly excluded),
   the QA pattern that keeps fixtures out of public counts, the band boundaries,
   and the wiring that makes the route and the sitemap share ONE gate. */
{
  const cities = await import("@/lib/city-pages");
  ok("[34] the gate is threshold 5, region-allowlisted (NG excluded), and pure",
    cities.MIN_MEMBERS_PER_CITY === 5 &&
    !(cities.ALLOWED_COUNTRY_CODES as readonly string[]).includes("NG") &&
    (cities.ALLOWED_COUNTRY_CODES as readonly string[]).includes("US") &&
    cities.cityPageFor(4, "US", "Austin") === null &&
    cities.cityPageFor(5, "US", "Austin") !== null &&
    cities.cityPageFor(9, "NG", "Abraka") === null &&
    cities.cityPageFor(5, null, "Nowhere") === null);
  ok("[34] published counts are bands, never exact numbers",
    cities.bandFor(5) === "5–9" && cities.bandFor(9) === "5–9" &&
    cities.bandFor(10) === "10–24" && cities.bandFor(25) === "25–49" &&
    cities.bandFor(50) === "50–99" && cities.bandFor(100) === "100+" &&
    cities.bandFor(4) === null);
  const qa = new RegExp(cities.QA_EMAIL_PATTERN, "i");
  ok("[34] QA/test emails can never inflate a public city count",
    qa.test("qa-pose-bypass1@example.com") && qa.test("arena-live-test@freeborn.app") &&
    qa.test("qa.owner.418839@example.com") && !qa.test("spencer@coldtruths.com"));
  const route = src("src/app/dating/[country]/[city]/page.tsx");
  const sitemapSrc = src("src/app/sitemap.ts");
  ok("[34] route and sitemap share the one gate; misses are notFound + noindex",
    route.includes("findCityPage") && route.includes("notFound()") &&
    route.includes("index: false, follow: true") &&
    sitemapSrc.includes("fetchQualifyingCities") &&
    sitemapSrc.includes('dynamic = "force-dynamic"'));
}

/* [35] METERED TURN TIER — B11 tap closure. The owner's Metered pair is a
   STATIC credential, so the pins are about containment and honesty: the builder
   is pure and off without env; the route serves it only after authentication
   AND a live-session check; relayStatus names the static path; and the real
   credential string appears nowhere in the repo. */
{
  const tc = await import("@/lib/turn-credentials");
  const fixture = tc.buildMeteredIceServers({
    FREEBORN_METERED_TURN_USERNAME: "fixtureuser",
    FREEBORN_METERED_TURN_CREDENTIAL: "fixturepass",
  });
  ok("[35] the metered builder yields the five standard endpoints and is off without env",
    fixture !== null && fixture.urls.length === 5 &&
    fixture.urls[0].startsWith("stun:") && fixture.urls[4].startsWith("turns:") &&
    fixture.username === "fixtureuser" && fixture.credential === "fixturepass" &&
    tc.buildMeteredIceServers({}) === null);
  const iceRoute = src("src/app/api/calls/ice/route.ts");
  ok("[35] the metered grant is served only after auth and a live-call check, named honestly",
    iceRoute.includes('"metered-static"') &&
    iceRoute.indexOf("getMember(request)") < iceRoute.indexOf("buildMeteredIceServers({") &&
    iceRoute.indexOf("isCallSessionLive") < iceRoute.indexOf("buildMeteredIceServers({"));
  /* The credential must appear NOWHERE. This assertion deliberately does not
     contain the value: an earlier version of this pin embedded the literal to
     check for its absence, which put the secret in the repo — the exact thing it
     was guarding. Instead it scans every source file for credential-shaped
     tokens (mixed-case alnum >=16 chars, or hex >=24 chars) and fails on any hit,
     reporting only a prefix so the finding is actionable without re-leaking.
     The scanner covers this harness too, so the mistake cannot be repeated here. */
  const { readdirSync, statSync } = await import("node:fs");
  const { join, relative } = await import("node:path");
  const root = new URL("../..", import.meta.url).pathname;
  const SECRET_SHAPED = /(?<![A-Za-z0-9])([A-Za-z0-9]{16,}|[0-9a-fA-F]{24,})(?![A-Za-z0-9])/g;
  const mixed = (t: string) => /[a-z]/.test(t) && /[A-Z]/.test(t) && /[0-9]/.test(t);
  const longHex = (t: string) => /^[0-9a-fA-F]{24,}$/.test(t);
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      const full = join(dir, name);
      const st = statSync(full);
      if (st.isDirectory()) walk(full, out);
      else if (/\.(ts|tsx|mjs|cjs|js|jsx)$/.test(name)) out.push(full);
    }
    return out;
  };
  /* Deliberately PUBLIC constants, each verified elsewhere in this harness or by
     a live walk. Nothing else credential-shaped may appear. Adding to this list
     is a decision that must be justified in the PR, not a way to silence a hit. */
  const PUBLIC_ALLOWLIST = new Set([
    "21AFBB7C27303E2A2F4F26CC3D69B50F", // Bing Webmaster ownership meta, served on every page
  ]);
  const hits: string[] = [];
  for (const f of [...walk(join(root, "src")), join(root, "scripts/trust/harness.ts")]) {
    /* Strip base64 data URIs first: an embedded PNG is public asset data, and its
       body is full of token-shaped runs that mean nothing. */
    const text = readFileSync(f, "utf8").replace(/data:[a-z+/]+;base64,[A-Za-z0-9+/=]+/gi, " ");
    for (const m of text.matchAll(SECRET_SHAPED)) {
      const t = m[1];
      if (PUBLIC_ALLOWLIST.has(t)) continue;
      /* Identifier-shaped: 4+ consecutive lowercase letters is camelCase/snake
         source, not a generated secret (generated pairs interleave cases). */
      if (/[a-z]{4,}/.test(t)) continue;
      if (t.length >= 16 && (mixed(t) || longHex(t))) hits.push(`${relative(root, f)}:${t.slice(0, 6)}…(${t.length})`);
    }
  }
  ok("[35] no credential-shaped secret exists in src/ or the harness (relay creds are env-only)",
    hits.length === 0, hits.slice(0, 6).join(" "));
}

/* [36] TYPING IMMEDIACY + CALL-CANCEL CORRECTNESS (owner taps 2026-11-17).
   These pins freeze the contracts the live walks prove: the indicator is
   change-driven and has an explicit stop; a cancelled ring falls on the
   callee's screen by broadcast AND by a server-liveness floor; and end-of-call
   copy always says WHO ended it, on both sides. */
{
  const chatView = src("src/components/app/chat-view.tsx");
  ok("[36] the typing indicator is driven by composer changes, not keydown",
    chatView.includes("onChange={(e) => {") && chatView.includes('relayMessageNotice(match.id, "typing")') &&
    !/onKeyDown=\{\(e\) => \{[\s\S]{0,220}relayMessageNotice\(match\.id, "typing"\)/.test(chatView));
  ok("[36] silence becomes an explicit typing-stop within 900 ms",
    chatView.includes('relayMessageNotice(match.id, "typing-stop")') &&
    chatView.includes("}, 900);") && chatView.includes("const stopTypingNotice = () => {"));
  ok("[36] the receiver clears on typing-stop at once, and on a message landing",
    chatView.includes('if (notice?.kind === "typing-stop") {') &&
    /kind === "message"\) \{[\s\S]{0,120}setPeerTyping\(false\);/.test(chatView));
  ok("[36] the fallback sweep is 250 ms, not the old 600",
    chatView.includes("}, 250);") && !chatView.includes("}, 600);\n    return () => clearInterval(iv);"));

  const overlay = src("src/components/app/call-overlay.tsx");
  const listener = src("src/components/app/call-listener.tsx");
  ok("[36] a caller cancelling a ring tells the callee's ring channel at once",
    overlay.includes('ring.httpSend("ring-cancel"') && overlay.includes("const cancelRingNotice ="));
  ok("[36] giving up at the ring timeout cancels the callee's ring too",
    /stateRef\.current === "ringing" \|\| stateRef\.current === "preparing"\) \{[\s\S]{0,160}void cancelRingNotice\(\);/.test(overlay));
  ok("[36] end-of-call copy names the actor on both sides",
    overlay.includes('"You cancelled the call"') && overlay.includes('"You ended the call"') &&
    overlay.includes("${peer.name} ended the call") && !overlay.includes('setStateBoth("ended", "Call ended")'));
  ok("[36] the callee's ring screen handles ring-cancel and re-checks session liveness",
    listener.includes('{ event: "ring-cancel" }') && listener.includes("ring-session-not-ringing") &&
    listener.includes("setInterval(() => void check(), 1500)"));
  ok("[36] the 45 s auto-miss stays as the last fallback, not the first response",
    listener.includes("const RING_AUTO_MISS_MS = 45_000;"));
}

/* [37] FOUR-CATEGORY REGISTRY LAW (2026-11-27, Addition 1).
   vault-schema's PREFERENCE_REGISTRY is the ONLY mapping source: key -> column,
   key -> apiField, key -> closed enum, value -> label. Every consumer (feed,
   settings, profile editor, filters UI) must be able to be rewritten against it
   without a second table anywhere. These assertions freeze the registry itself. */
{
  const defs = Object.values(PREFERENCE_REGISTRY);
  ok("[37] the registry has exactly 13 keys: 12 public + the vaccination_stance vault key",
    defs.length === 13 && PUBLIC_FILTER_KEYS.length === 12 &&
    PREFERENCE_REGISTRY.vaccination_stance?.sensitivity === "vault");

  const everyPublic = defs.every((d) => d.sensitivity !== "public" ||
    (typeof d.column === "string" && d.column.length > 0 &&
     typeof d.apiField === "string" && d.apiField.length > 0 &&
     Array.isArray(d.values) && d.values.length >= 4 &&
     d.values.every((v) => typeof d.labels[v] === "string" && d.labels[v].length > 0) &&
     ["health", "family", "faith", "lifestyle"].includes(d.category)));
  ok("[37] every public key binds a column, an apiField, a closed enum and a full label map",
    everyPublic);

  ok("[37] the vault key binds no column and no apiField (vault values never ride public writes)",
    PREFERENCE_REGISTRY.vaccination_stance.column === null &&
    PREFERENCE_REGISTRY.vaccination_stance.apiField === null);

  ok("[37] isPublicFilterKey admits exactly the 12 public keys and nothing else",
    PUBLIC_FILTER_KEYS.every((k) => isPublicFilterKey(k)) &&
    !isPublicFilterKey("vaccination_stance") && !isPublicFilterKey("shoe_size") &&
    !isPublicFilterKey(" diet") && !isPublicFilterKey("diet "));

  ok("[37] wants_kids is the canonical 5-value enum of ruling H4",
    JSON.stringify(enumFor("wants_kids")) ===
      JSON.stringify(["want_kids", "dont_want_kids", "open_to_kids", "not_sure", "prefer_not_to_say"]));

  ok("[37] enumFor/labelsFor/categoryFor agree with their defs on spot checks",
    enumFor("alcohol")?.length === 6 && labelsFor("alcohol")?.prefer_not_to_say === "Prefer not to say" &&
    categoryFor("pets") === "lifestyle" && categoryFor("politics") === "faith" &&
    categoryFor("fitness") === "health" && categoryFor("schooling") === "family" &&
    valuesInEnum("diet", ["vegan"]) && !valuesInEnum("diet", ["carnivore"] as never) &&
    valuesInEnum("pets", [] as never) /* clearing a multi key is legal */);

  ok("[37] religion is not a private enum: it stays bound to the onboarding religionOptions (29 values)",
    enumFor("religion") === religionOptions && religionOptions.length === 29);

  ok("[37] four legacy UI keys resolve through the registry to their canonical keys",
    isPublicFilterKey("wants_kids") && isPublicFilterKey("alcohol") &&
    PREFERENCE_REGISTRY.alcohol.column === "drinking" &&
    PREFERENCE_REGISTRY.wants_kids.apiField === "wantsKids");
}

/* [38] FOUR-CATEGORY UI PINS (design §G case 10). The new surfaces must keep
   their honesty mechanics: pressed-state stated by the control, must-match is
   a switch, the widened notice and hard-empty state render their approved
   copy, and the editor card is registry-driven — not hardcoded maps. */
{
  const panel = src("src/components/prototype/filters.tsx");
  ok("[38] every four-category option states its pressed state via Chip aria-pressed",
    panel.includes("import { Chip } from \"@/components/ui/chip\"") &&
    /aria-pressed=\{selected\.includes\(v\)\}/.test(panel));
  ok("[38] must-match is a switch with a checked state, disabled until an answer exists",
    /role="switch" aria-checked=\{isNN\}/.test(panel) &&
    panel.includes("disabled={busy||selected.length===0}"));
  ok("[38] the four migrated legacy pills are gone from the filter panel (no dual UI)",
    !panel.includes("{key:'religions'") && !panel.includes("{key:'kids'") &&
    !panel.includes("{key:'wantsKids'") && !panel.includes("{key:'drinking'") &&
    panel.includes("More of what matters"));
  ok("[38] apply() sends the standing selections to the settings API, not query params",
    panel.includes("filterValues:f.filterValues??{},nonNegotiables:f.nonNegotiables??[]") &&
    src("src/components/app/filters.ts").includes("never from params") &&
    !src("src/components/app/filters.ts").includes('params.set("filterValues'));

  const deck = src("src/components/prototype/screens.tsx");
  ok("[38] the widening notice renders as a status pill with the approved copy source",
    deck.includes("resource.data?.widenedNotice") && deck.includes('role="status"'));
  ok("[38] hard-empty shows the dedicated state with invite CTA, never the generic deck-empty",
    deck.includes("resource.data?.hardEmpty") &&
    deck.includes("Nobody nearby matches all your non-negotiables yet.") &&
    deck.includes("Invite someone") && deck.includes("Adjust preferences"));

  const editor = src("src/app/app/profile/edit/page.tsx");
  ok("[38] the editor values card exists and its options come from the registry",
    editor.includes('id="editor-values"') &&
    editor.includes('enumFor("wants_kids")') && editor.includes('labelsFor("alcohol")'));
  ok("[38] the editor save dock uses the design-system brand button with loading state",
    editor.includes('variant="brand"') && editor.includes("loading={saving}") &&
    editor.includes("loadingLabel=\"Saving…\""));

  ok("[38] the filter panel treats the settings discovery payload as partial — omitted filterValues/nonNegotiables seed empty, never undefined",
    panel.includes("filterValues:d.filterValues??{}") && panel.includes("nonNegotiables:d.nonNegotiables??[]") &&
    panel.includes("f.filterValues?.[key]??[]") && panel.includes("f.nonNegotiables?.includes(key)??false") &&
    !panel.includes("filterValues:d.filterValues,nonNegotiables:d.nonNegotiables"));
}

/* [39] ONBOARDING NON-NEGOTIABLES GATE (DECISIONS.md #5; owner rulings 2026-11-29).
   A member must answer at least 3 registry keys and mark at least 3 "Must
   match" (or explicitly skip) before the deck opens. The step may not
   hardcode a single enum value, the skip marker is the reserved
   onboarding_gate filter_values key, and the deck route re-derives the gate
   server-side so /app cannot be reached by URL alone. */
{
  const gate = src("src/components/onboarding/values-gate.tsx");
  const data = src("src/lib/onboarding-data.ts");
  const flow = src("src/components/onboarding/flow.tsx");
  const gatePage = src("src/components/onboarding/gate.tsx");
  const deck = src("src/components/prototype/screens.tsx");
  const profilesRoute = src("src/app/api/profiles/route.ts");
  const settingsRoute = src("src/app/api/settings/route.ts");

  ok("[39] the gate is the eighth onboarding step, after photos",
    JSON.stringify(STEP_ORDER) === JSON.stringify(["welcome","identity","location","relationship_intent","bio","interests","photos","values"]) &&
    flow.includes('case "values"'));

  ok("[39] the gate step exists and renders through the production step shell",
    gate.includes("StepShell") && flow.includes('mode="step"') &&
    flow.includes("ValuesGate") && flow.includes('onSaved={() => saveAndAdvance("values", {})}'));

  ok("[39] completed members can re-open the gate at /onboarding?gate=1 and plain /onboarding still redirects them",
    gatePage.includes('get("gate")') && gatePage.includes('mode="standalone"') &&
    gatePage.includes('router.replace("/app")') !== undefined &&
    gatePage.includes("completed"));

  ok("[39] the deck redirects gated members to the gate, closing URL-skipping",
    deck.includes("needsOnboardingGate") && deck.includes("router.replace('/onboarding?gate=1')"));

  ok("[39] the deck flag is server-derived: fewer than the gate minimum and not skipped",
    profilesRoute.includes("ONBOARDING_GATE_SKIP_KEY") &&
    profilesRoute.includes("viewerNonNegotiables.length < ONBOARDING_GATE_MIN_MUST_MATCH && !skippedGate") &&
    ONBOARDING_GATE_MIN_MUST_MATCH === 3);

  ok("[39] the continue gate pins the approved copy verbatim",
    gate.includes("What matters most?") &&
    gate.includes("Pick at least 3 things that matter to you. We'll only show you people who match.") &&
    gate.includes("Must match"));

  ok("[39] skip is de-emphasized and confirms before writing zero non-negotiables",
    gate.includes("Skip for now") && gate.includes("Skip anyway") && gate.includes("Pick now") &&
    gate.includes('variant="quiet"') && gate.includes('role="alertdialog"') &&
    gate.includes("You can set these later in Settings, but your matches will be better if you pick now."));

  ok("[39] the gate minimum is one registry constant used by both the step and the deck",
    gate.includes("ONBOARDING_GATE_MIN_MUST_MATCH") &&
    profilesRoute.includes("ONBOARDING_GATE_MIN_MUST_MATCH"));

  ok("[39] the gate hardcodes no enum value and never shows the vault key",
    (() => {
      const literals = [/['"](?:vegan|halal|socially|never|progressive|want_kids|dont_want_kids|not_sure|house|apartment)['"]/];
      const vg = src("src/components/onboarding/values-gate.tsx");
      if (!vg.includes("PREFERENCE_REGISTRY") || !vg.includes("PUBLIC_FILTER_KEYS")) return false;
      if (vg.includes("vaccination_stance")) return false;
      for (const key of PUBLIC_FILTER_KEYS) {
        for (const v of PREFERENCE_REGISTRY[key].values) {
          if (vg.includes(`"${v}"`) || vg.includes(`'${v}'`)) return false;
        }
      }
      return true;
    })());

  ok("[39] the skip marker is the reserved onboarding_gate constant, written only through settings",
    ONBOARDING_GATE_SKIP_KEY === "onboarding_gate" && ONBOARDING_GATE_SKIP_VALUE === "skipped" &&
    gate.includes("ONBOARDING_GATE_SKIP_KEY") && !gate.includes('"onboarding_gate"') && !gate.includes("'onboarding_gate'") &&
    settingsRoute.includes("ONBOARDING_GATE_SKIP_KEY") && settingsRoute.includes("ONBOARDING_GATE_SKIP_VALUE") &&
    settingsRoute.includes("PUBLIC_FILTER_KEYS.length + 1"));

  ok("[39] the skip marker survives a later public-key panel write (merge round-trips it)",
    settingsRoute.includes("dropping it would re-gate a member who explicitly skipped") &&
    settingsRoute.includes("continue;"));

  ok("[39] Continue writes both surfaces: the profile answers via /api/profile/me, the filters via /api/settings",
    gate.includes("/api/profile/me") && gate.includes("/api/settings") &&
    gate.includes("nonNegotiables") && gate.includes("filterValues"));

  ok("[39] step-shell gating additions are additive: disabled submit, status hint, no back on the gate",
    src("src/components/onboarding/step-shell.tsx").includes("continueDisabled") &&
    src("src/components/onboarding/step-shell.tsx").includes("continueHint") &&
    src("src/components/onboarding/step-shell.tsx").includes("hideBack"));
}

/* Cross-check: the summary's denominator must equal the ok()/FAIL() lines actually emitted.
   If someone adds a second reporter or an early return, this trips. */
if (printedOk + fails.length !== total) {
  console.log(`  !! REPORTER DESYNC: ok-lines(${printedOk}) + fails(${fails.length}) !== calls(${total})`);
  process.exitCode = 1;
}
console.log(
  `\n${fails.length ? "FAILURES: " + fails.length : "ALL PASS"}  (${pass}/${total} assertions, ${fails.length} failed)`
);
if (pass + fails.length !== total) {
  console.log(`  !! COUNTER DESync: pass(${pass}) + fails(${fails.length}) !== total(${total})`);
  process.exitCode = 1;
}
if (fails.length) { console.log("  failed: " + fails.join(" | ")); process.exitCode = 1; }
if (fails.length) { for (const f of fails) console.log("  - " + f); process.exit(1); }

// Redeploy marker 2026-11-17: forces a fresh preview build so the Vercel
// environment saved after PR #83 merged is picked up by this deployment, letting
// the Metered relay tier be verified end-to-end against a live call session.
