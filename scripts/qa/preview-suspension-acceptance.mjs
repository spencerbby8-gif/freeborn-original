/**
 * Hosted suspension acceptance against an ISOLATED PREVIEW deployment only.
 * Env: APP_BASE_URL, PREVIEW_PROJECT_REF, PREVIEW_PUBLISHABLE_KEY, QA_OPERATOR
 * (an address listed in the Preview FREEBORN_ADMIN_EMAILS). Synthetic accounts,
 * deleted at the end through the product. Run from a datacenter address the
 * security check itself suspends the subject, exercising the automatic path.
 */
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import sharp from "sharp";
import { createClient } from "@supabase/supabase-js";

const app = (process.env.APP_BASE_URL ?? "").replace(/\/$/, "");
const ref = process.env.PREVIEW_PROJECT_REF ?? "";
const anon = process.env.PREVIEW_PUBLISHABLE_KEY ?? "";
const operatorEmail = process.env.QA_OPERATOR ?? "";
if (!app || !ref || !anon || !operatorEmail) throw new Error("APP_BASE_URL, PREVIEW_PROJECT_REF, PREVIEW_PUBLISHABLE_KEY, QA_OPERATOR required");
if (ref === "ihwtpwlszegrjgakqsxx" || ["freeborndating.com", "www.freeborndating.com", "freeborn-umber.vercel.app"].includes(new URL(app).hostname)) throw new Error("Refusing to run against Production");
const sb = `https://${ref}.supabase.co`;

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass: Boolean(pass), ...(detail === undefined ? {} : { detail }) });
  console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass || detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
}
const note = (name, detail) => { results.push({ name, observation: detail }); console.log(`obs  ${name} :: ${JSON.stringify(detail)}`); };
async function http(url, { method = "GET", token, json, headers = {}, body } = {}) {
  const h = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  if (url.startsWith(sb)) h.apikey = anon;
  if (json !== undefined) h["content-type"] = "application/json";
  const res = await fetch(url, { method, headers: h, redirect: "manual", body: body ?? (json === undefined ? undefined : JSON.stringify(json)), signal: AbortSignal.timeout(90_000) });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, body: parsed, location: res.headers.get("location") };
}
const api = (u, path, opts = {}) => http(`${app}${path}`, { token: u?.token, ...opts });
const post = (u, path, json) => api(u, path, { method: "POST", json });
const rest = (u, path, opts = {}) => http(`${sb}${path}`, { token: u.token, ...opts });
const short = (r) => ({ status: r.status, error: r.body?.error, code: r.body?.code });

const run = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
const users = [];
async function signup(label, email = `qa-susp-${label}-${run}@example.com`) {
  const password = `Qa!${randomBytes(12).toString("base64url")}9a`;
  const res = await http(`${sb}/auth/v1/signup`, { method: "POST", json: { email, password } });
  const u = { label, email, password, id: res.body?.user?.id, token: res.body?.access_token };
  if (!u.id || !u.token) throw new Error(`signup ${label}: ${res.status} ${res.body?.msg ?? ""}`);
  users.push(u);
  return u;
}
async function onboard(u, gender, showGenders, rgb) {
  const jpg = await sharp({ create: { width: 640, height: 800, channels: 3, background: rgb } }).jpeg().toBuffer();
  const steps = [
    ["identity", { display_name: `Qa ${u.label}`, birth_date: "1996-04-12", gender }],
    ["location", { city: "Qa Harbour", region: "Testshire", location_source: "manual" }],
    ["relationship_intent", { relationship_goals: ["long_term"], values: ["Family values"] }],
    ["bio", { bio: "Synthetic acceptance account. Not a real person." }],
    ["interests", { lifestyle_preferences: ["Creative"], interests: ["Cooking", "Hiking", "Reading"] }],
    ["photos", { photos: [{ id: randomUUID(), src: `data:image/jpeg;base64,${jpg.toString("base64")}`, isCover: true }], show_genders: showGenders, age_min: 21, age_max: 45, distance_km: 500 }],
  ];
  for (const [step, patch] of steps) {
    const r = await post(u, "/api/onboarding", { step, patch });
    if (r.status !== 200) throw new Error(`onboarding ${u.label}/${step}: ${r.status} ${JSON.stringify(r.body)}`);
  }
  const done = await api(u, "/api/onboarding/complete", { method: "POST" });
  if (done.status !== 200) throw new Error(`complete ${u.label}: ${done.status} ${JSON.stringify(done.body)}`);
  // Non-negotiables gate is skippable by design.
  await post(u, "/api/settings", { discovery: { filterValues: { onboarding_gate: ["skipped"] } } });
}
const deckIds = async (u) => { const r = await api(u, "/api/profiles"); return { r, ids: (r.body?.profiles ?? []).map((p) => p.id) }; };
function realtime(u, topic) {
  const client = createClient(sb, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const got = [];
  return client.realtime.setAuth(u.token).then(() => new Promise((resolve) => {
    const channel = client.channel(topic, { config: { private: true, broadcast: { self: false, ack: true } } });
    const done = (status) => resolve({ status, got, channel, client });
    const timer = setTimeout(() => done("NO_REPLY"), 12_000);
    channel.on("broadcast", { event: "*" }, (m) => got.push(m)).subscribe((status) => {
      if (status === "SUBSCRIBED" || status === "CHANNEL_ERROR" || status === "TIMED_OUT") { clearTimeout(timer); done(status); }
    });
  }));
}
const closeRt = async (s) => { await s.client.removeAllChannels(); s.client.realtime.disconnect(); };

async function main() {
  const operator = await signup("operator", operatorEmail);
  const a = await signup("a"), b = await signup("b"), c = await signup("c");
  await onboard(a, "woman", ["man"], { r: 40, g: 90, b: 140 });
  await onboard(b, "man", ["woman"], { r: 140, g: 60, b: 60 });
  await onboard(c, "man", ["woman"], { r: 60, g: 130, b: 60 });

  // Baseline: normal members work
  const base = await deckIds(a);
  check("normal: deck loads and includes eligible members", base.r.status === 200 && base.ids.includes(b.id) && base.ids.includes(c.id), short(base.r));
  const bProfile = await api(a, `/api/profile/${b.id}`);
  const photo = JSON.stringify(bProfile.body ?? {}).match(/https:[^"]+profile-photos\/[^"]+/)?.[0] ?? "";
  check("normal: profile photo is served as a signed URL", photo.includes("/object/sign/"), photo.replace(/token=.*/, "token=…"));
  check("normal: signed URL returns the image", (await fetch(photo)).status === 200);
  const objectPath = photo.split("/profile-photos/")[1]?.split("?")[0] ?? "";
  check("storage: the old public object URL no longer serves", (await fetch(`${sb}/storage/v1/object/public/profile-photos/${objectPath}`)).status >= 400);
  check("storage: anonymous cannot read the object", (await http(`${sb}/storage/v1/object/authenticated/profile-photos/${objectPath}`)).status >= 400);
  check("RLS: another member's private profile row is not readable", (await rest(a, `/rest/v1/user_profiles?id=eq.${b.id}&select=id`)).body?.length === 0);
  const likeNote = { note: "Your hiking interest stood out.", noteKind: "bio" };
  await post(a, "/api/likes", { profileId: b.id, choice: "like", ...likeNote });
  const back = await post(b, "/api/likes", { profileId: a.id, choice: "like", ...likeNote });
  const matchId = back.body?.match?.id ?? back.body?.matchId;
  check("normal: a match exists (positive control for later refusals)", Boolean(matchId), { status: back.status, keys: Object.keys(back.body ?? {}) });
  const sent = await post(a, "/api/chat/messages", { match: matchId, text: "hello" });
  check("normal: mutual like, match and message work", back.status === 200 && sent.status < 300, { back: short(back), sent: short(sent) });
  check("normal: non-operator cannot reach the operator API", (await api(a, "/api/admin/suspensions")).status === 404);
  const liveB = await realtime(b, `fb-chat:${matchId}`);
  check("realtime: participant can join the private chat topic before suspension", liveB.status === "SUBSCRIBED", liveB.status);

  const liveA = await realtime(a, `fb-chat:${matchId}`);
  const claims = JSON.parse(Buffer.from(b.token.split(".")[1], "base64url").toString());
  note("access token lifetime (bounds already-joined sockets)", { seconds: claims.exp - claims.iat });
  await liveA.channel.send({ type: "broadcast", event: "qa-control", payload: { n: 0 } });
  await new Promise((r) => setTimeout(r, 2500));
  const controlDelivered = liveB.got.length;
  check("realtime control: a peer broadcast is delivered before suspension", controlDelivered === 1, controlDelivered);
  // Suspend through the automatic path, concurrently
  const oldToken = b.token;
  const doors = await Promise.all(Array.from({ length: 5 }, () => post(b, "/api/security/check")));
  let automatic = doors.every((d) => d.body?.suspended === true);
  note("automatic datacenter check from this runner", doors.map((d) => ({ status: d.status, suspended: d.body?.suspended })));
  if (!automatic) {
    const forced = await post(operator, "/api/admin/suspensions", { action: "impose", accountId: b.id, reason: "synthetic QA suspension" });
    check("operator: manual suspension accepted", forced.status === 200, short(forced));
  }
  check("door response carries no reason or detection detail", doors.every((d) => !d.body || !("reason" in d.body)));
  const list = async () => (await api(operator, "/api/admin/suspensions")).body?.suspensions?.filter((s) => s.account_id === b.id) ?? [];
  let rows = await list();
  check("concurrency: exactly one active suspension after 5 parallel checks", rows.filter((s) => s.active).length === 1 && rows.length === 1, rows.length);

  // Denial matrix, same old token
  const denied = [
    ["GET", "/api/profiles"], ["GET", `/api/profile/${a.id}`], ["GET", "/api/likes"], ["POST", "/api/likes", { profileId: c.id, choice: "like" }],
    ["GET", "/api/chat/matches"], ["GET", `/api/chat/messages?match=${matchId}`], ["POST", "/api/chat/messages", { match: matchId, text: "x" }],
    ["POST", "/api/chat/start", { profileId: c.id }], ["GET", "/api/chat/requests"], ["POST", "/api/chat/requests", { to: c.id }], ["POST", "/api/chat/reactions", {}],
    ["POST", "/api/chat/media", {}], ["GET", "/api/calls/session"], ["POST", "/api/calls/session", { matchId, kind: "voice" }], ["GET", "/api/calls/ice"],
    ["GET", "/api/stories"], ["POST", "/api/stories", {}], ["GET", "/api/notifications"], ["GET", "/api/settings"], ["POST", "/api/settings", {}],
    ["GET", "/api/profile/me"], ["POST", "/api/profile/me", {}], ["POST", "/api/profile/photos", {}], ["POST", "/api/onboarding", { step: "bio", patch: {} }],
    ["GET", "/api/onboarding/state"], ["POST", "/api/onboarding/complete"], ["GET", "/api/location"], ["POST", "/api/location", {}], ["GET", "/api/verification"],
    ["POST", "/api/verification/challenge", {}], ["GET", "/api/vault"], ["GET", "/api/blocks"], ["POST", "/api/reports", {}], ["POST", "/api/heartbeat", {}],
    ["GET", "/api/trust/self"], ["GET", "/api/events/interest"], ["GET", "/api/admin/suspensions"], ["GET", "/api/not-a-route"],
  ];
  const leaks = [];
  for (const [method, path, json] of denied) {
    const r = await api({ token: oldToken }, path, { method, ...(json ? { json } : {}) });
    if (r.status !== 403 || r.body?.code !== "account_restricted") leaks.push({ method, path, status: r.status });
  }
  check(`suspended: all ${denied.length} ordinary endpoints answer 403 account_restricted (same token)`, leaks.length === 0, leaks);
  const refreshed = await http(`${sb}/auth/v1/token?grant_type=password`, { method: "POST", json: { email: b.email, password: b.password } });
  b.token = refreshed.body?.access_token ?? b.token;
  check("suspended: a fresh sign-in succeeds but does not restore access", refreshed.status === 200 && (await api(b, "/api/profiles")).status === 403);

  // Allowed
  for (const path of ["/api/suspension/status", "/api/appeals", "/api/support", "/api/member-notices", "/api/safety/cases", "/api/email/preferences", "/api/account", "/api/account/export"]) {
    const r = await api(b, path);
    check(`suspended: GET ${path} stays available`, r.status === 200, short(r));
  }
  const exported = JSON.stringify((await api(b, "/api/account/export")).body ?? {});
  check("export is the member's own data (no other member's email, no suspension reason)", exported.includes(b.id) && !exported.includes(a.email) && !exported.includes("datacenter"));
  const page = await http(`${app}/suspended`);
  check("restricted screen is served", page.status === 200, page.status);

  // Others cannot see or act on the suspended account
  const after = await deckIds(a);
  check("others: suspended account is gone from discovery, others remain", after.r.status === 200 && !after.ids.includes(b.id) && after.ids.includes(c.id), short(after.r));
  const direct = await api(a, `/api/profile/${b.id}`);
  check("others: direct profile route refuses", direct.status >= 400, short(direct));
  for (const [name, path] of [["likes", "/api/likes"], ["matches", "/api/chat/matches"], ["notifications", "/api/notifications"]]) {
    const r = await api(a, path);
    check(`others: ${name} list omits the suspended account`, r.status === 200 && !JSON.stringify(r.body).includes(b.id), short(r));
  }
  for (const [name, path, json] of [["message", "/api/chat/messages", { match: matchId, text: "y" }], ["chat start", "/api/chat/start", { profileId: b.id }], ["call", "/api/calls/session", { matchId, kind: "voice" }], ["like", "/api/likes", { profileId: b.id, choice: "like", note: "Hello there friend.", noteKind: "bio" }]]) {
    const r = await post(a, path, json);
    check(`others: ${name} toward the suspended account refused`, r.status >= 400 && r.status < 500, short(r));
  }

  // Direct Supabase
  const rows1 = await rest(a, `/rest/v1/profile_photos?user_id=eq.${b.id}&select=id`);
  check("REST: suspended target's photo rows are hidden", rows1.status === 200 && rows1.body.length === 0, rows1.body);
  const rows2 = await rest(b, `/rest/v1/profile_photos?user_id=eq.${a.id}&select=id`);
  check("REST: suspended viewer reads no photo rows", rows2.status === 200 && rows2.body.length === 0, rows2.body);
  const sign = await rest(a, `/storage/v1/object/sign/profile-photos/${objectPath}`, { method: "POST", json: { expiresIn: 60 } });
  check("storage: nobody can newly sign the suspended member's photo", sign.status >= 400, sign.status);
  note("storage: URL issued before suspension", { status: (await fetch(photo)).status, ttlSeconds: 900 });
  check("storage: suspended member cannot upload", (await rest(b, `/storage/v1/object/profile-photos/${b.id}/x.jpg`, { method: "POST", body: Buffer.from("x"), headers: { "content-type": "image/jpeg" } })).status >= 400);
  for (const path of ["/rest/v1/suspensions?select=*", "/rest/v1/suspension_events?select=*", "/rest/v1/member_exclusions?select=*"]) {
    const r = await rest(a, path);
    check(`REST: ${path.split("?")[0]} is closed to members`, r.status >= 400, r.status);
  }
  check("REST: suspension predicate is not exposed over RPC", (await rest(a, "/rest/v1/rpc/is_account_suspended", { method: "POST", json: { p_account: b.id } })).status >= 400);

  // Realtime
  for (const [who, u] of [["suspended member", b], ["other participant", a]]) {
    const s = await realtime(u, `fb-chat:${matchId}`);
    check(`realtime: ${who} cannot newly join the chat topic`, s.status !== "SUBSCRIBED", s.status);
    await closeRt(s);
  }
  const probe = await realtime(c, `fb-ring:${c.id}`);
  check("realtime: an unrelated eligible member can still join own ring topic", probe.status === "SUBSCRIBED", probe.status);
  await closeRt(probe);
  // Platform limit probe: authorization of an ALREADY joined socket is cached.
  await liveA.channel.send({ type: "broadcast", event: "qa-probe", payload: { n: 1 } });
  await new Promise((r) => setTimeout(r, 2500));
  note("realtime LIMITATION: sockets joined before suspension", { suspendedSocket: liveB.channel.state, peerBroadcastsStillDelivered: liveB.got.length - controlDelivered });
  // What the server controls: no new message can be written into the conversation.
  check("realtime mitigation: neither side can create new messages", (await post(a, "/api/chat/messages", { match: matchId, text: "z" })).status >= 400 && (await post(b, "/api/chat/messages", { match: matchId, text: "z" })).status === 403);
  await closeRt(liveB);
  await closeRt(liveA);

  // Appeal
  const issue = await post(b, "/api/human/issue", { purpose: "appeal", risk: "browser" });
  let challengeToken;
  if (issue.body?.nonce) {
    const bits = issue.body.difficultyBits ?? 12;
    let n = 0;
    const meets = (hex) => { const full = Math.floor(bits / 4); return hex.startsWith("0".repeat(full)) && (bits % 4 === 0 || parseInt(hex[full], 16) < 1 << (4 - (bits % 4))); };
    while (!meets(createHash("sha256").update(`${issue.body.nonce}:${n}`).digest("hex"))) n++;
    const verified = await post(b, "/api/human/verify", { nonce: issue.body.nonce, solution: String(n) });
    challengeToken = verified.body?.token;
    check("appeal: challenge issued and verified with the member token", verified.status === 200 && challengeToken, short(verified));
    check("appeal: the solved nonce cannot be replayed", (await post(b, "/api/human/verify", { nonce: issue.body.nonce, solution: String(n) })).status >= 400);
  } else check("appeal: challenge issued", false, short(issue));
  const filed = await post(b, "/api/appeals", { detail: "Synthetic appeal filed by the acceptance suite.", challengeToken });
  check("appeal: filed", filed.status < 300, short(filed));
  check("appeal: duplicate is refused", (await post(b, "/api/appeals", { detail: "Synthetic duplicate appeal." })).status === 409);
  const mine = await api(b, "/api/appeals");
  check("appeal: status reads under_review, not decided", mine.body?.appeal?.status === "under_review" && !mine.body.appeal.verdict, mine.body);
  check("appeal: another member sees nothing", (await api(a, "/api/appeals")).body?.appeal === null);
  const support = await post(b, "/api/support", { message: "Synthetic support request from a restricted QA account.", topic: "account" });
  note("support submission while suspended", short(support));
  check("support: restricted member is not refused by the access gate", support.status !== 403 && support.status !== 401, short(support));

  // Email change keeps the suspension
  const changed = await rest(b, "/auth/v1/user", { method: "PUT", json: { email: `qa-susp-b2-${run}@example.com` } });
  const who = await rest(b, "/auth/v1/user");
  note("email change via Auth", { status: changed.status, message: changed.body?.msg ?? changed.body?.error_code, changed: who.body?.email !== b.email });
  check("identity: still suspended after the email change attempt", (await api(b, "/api/profiles")).status === 403);

  // Clear the appeal -> restored; re-suspend -> denied; lift -> restored
  const queue = (await api(operator, "/api/admin/suspensions")).body;
  const appeal = queue?.appeals?.find((x) => x.account_id === b.id);
  const cleared = await post(operator, "/api/admin/suspensions", { action: "resolve_appeal", appealId: appeal?.id, verdict: "cleared", reason: "Synthetic QA: cleared." });
  check("operator: appeal cleared", cleared.status === 200, short(cleared));
  const restored = await deckIds(b);
  check("restored: discovery works again with the same token", restored.r.status === 200 && (await api(b, `/api/profile/${a.id}`)).status === 200, short(restored.r));
  const again = await deckIds(a);
  check("restored: member is discoverable/interactable again", (await api(a, `/api/profile/${b.id}`)).status === 200 && again.r.status === 200);
  const rt = await realtime(b, `fb-chat:${matchId}`);
  check("restored: realtime join works", rt.status === "SUBSCRIBED", rt.status);
  await closeRt(rt);
  const re = await post(operator, "/api/admin/suspensions", { action: "impose", accountId: b.id, reason: "Synthetic QA: re-suspension." });
  check("re-suspension takes effect immediately", re.status === 200 && re.body?.created === true && (await api(b, "/api/profiles")).status === 403, short(re));
  check("after re-suspension an old decided appeal does not hide the form", (await api(b, "/api/appeals")).body?.appeal === null);
  rows = await list();
  check("audit: both decisions preserved with actor and reason", rows.length === 2 && rows.some((s) => !s.active && s.lifted_by === operatorEmail && s.lifted_at && s.lift_note), rows.length);

  // Block enforcement at the database
  await post(a, "/api/blocks", { profileId: c.id });
  check("block: blocked member reads none of the blocker's photo rows", (await rest(c, `/rest/v1/profile_photos?user_id=eq.${a.id}&select=id`)).body?.length === 0);
  const own = await rest(a, `/rest/v1/profile_photos?user_id=eq.${a.id}&select=storage_path`);
  const aPath = own.body?.[0]?.storage_path;
  check("own profile: photo rows readable and signable", Boolean(aPath) && (await rest(a, `/storage/v1/object/sign/profile-photos/${aPath}`, { method: "POST", json: { expiresIn: 60 } })).status === 200);
  check("block: blocked member cannot sign the blocker's photo", (await rest(c, `/storage/v1/object/sign/profile-photos/${aPath}`, { method: "POST", json: { expiresIn: 60 } })).status >= 400);

  // Delete while suspended; recreated address does not inherit; audit survives
  const del = await post(b, "/api/account", { action: "delete" });
  check("rights: suspended member can delete the account", del.status < 300, short(del));
  b.deleted = del.status < 300;
  const email = who.body?.email ?? b.email;
  const b2 = await signup("b-recreated", email);
  const fresh = await api(b2, "/api/profiles");
  check("identity: recreated account with the same email does not inherit", fresh.status !== 403, short(fresh));
  rows = await list();
  check("audit: history survives account deletion", rows.length === 2 && rows.every((s) => s.account_deleted_at), rows.length);
}

try { await main(); } catch (e) { check("suite completed", false, e.message); }
finally {
  for (const u of users) {
    if (u.deleted) continue;
    // Deletion is a member right, so it works for any remaining state.
    const r = await post(u, "/api/account", { action: "delete" }).catch(() => ({ status: 0 }));
    check(`cleanup: ${u.label} deleted`, r.status >= 200 && r.status < 300, short(r));
  }
  const checks = results.filter((r) => "pass" in r);
  const summary = { app, projectRef: ref, passed: checks.filter((r) => r.pass).length, failed: checks.filter((r) => !r.pass).length, syntheticAccounts: users.length };
  console.log(JSON.stringify(summary));
  if (process.env.EVIDENCE_PATH) writeFileSync(process.env.EVIDENCE_PATH, JSON.stringify({ ...summary, results }, null, 2));
  process.exit(summary.failed ? 1 : 0);
}
