/**
 * Hosted member-journey acceptance against an ISOLATED PREVIEW deployment.
 *
 *   APP_BASE_URL=https://<preview>.vercel.app \
 *   PREVIEW_PROJECT_REF=<preview supabase ref> \
 *   PREVIEW_PUBLISHABLE_KEY=<publishable key> \
 *   node scripts/qa/preview-journey-acceptance.mjs
 *
 * Creates synthetic @example.com accounts, drives the member APIs with their own
 * tokens, then deletes them through the product's own deletion endpoint.
 * Refuses to run against Production. Changes no security setting. It does NOT
 * cover browser UI, camera/biometric verification, or WebRTC media.
 */
import { randomUUID, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import sharp from "sharp";

const PRODUCTION_REF = "ihwtpwlszegrjgakqsxx";
const VAULT_SAMPLE = { vaccination_stance: "prefer_not_to_say" };
const PRODUCTION_HOSTS = ["freeborndating.com", "www.freeborndating.com", "freeborn-umber.vercel.app"];
const app = (process.env.APP_BASE_URL ?? "").replace(/\/$/, "");
const ref = process.env.PREVIEW_PROJECT_REF ?? "";
const anon = process.env.PREVIEW_PUBLISHABLE_KEY ?? "";
if (!app || !ref || !anon) throw new Error("APP_BASE_URL, PREVIEW_PROJECT_REF and PREVIEW_PUBLISHABLE_KEY are required");
if (ref === PRODUCTION_REF || PRODUCTION_HOSTS.includes(new URL(app).hostname)) throw new Error("Refusing to run against Production");
const sb = `https://${ref}.supabase.co`;

const results = [];
let section = "";
function check(name, pass, detail) {
  results.push({ section, name, pass: Boolean(pass), ...(detail === undefined ? {} : { detail }) });
  console.log(`${pass ? "ok  " : "FAIL"} [${section}] ${name}${detail === undefined ? "" : ` :: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
  return Boolean(pass);
}
function note(name, detail) {
  results.push({ section, name, observation: detail });
  console.log(`obs  [${section}] ${name} :: ${JSON.stringify(detail)}`);
}

async function http(url, { method = "GET", token, json, form, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  if (url.startsWith(sb)) h.apikey = anon;
  if (json !== undefined) h["content-type"] = "application/json";
  const res = await fetch(url, { method, headers: h, body: form ?? (json === undefined ? undefined : JSON.stringify(json)), signal: AbortSignal.timeout(60_000) });
  const buf = Buffer.from(await res.arrayBuffer());
  let body = null;
  if ((res.headers.get("content-type") ?? "").includes("json")) { try { body = JSON.parse(buf.toString()); } catch { /* keep null */ } }
  return { status: res.status, body, size: buf.length, type: res.headers.get("content-type") };
}
const api = (user, path, opts = {}) => http(`${app}${path}`, { token: user?.token, ...opts });
const short = (r) => ({ status: r.status, error: r.body?.error });

const runId = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
const users = [];
async function signup(label) {
  const email = `qa-journey-${label}-${runId}@example.com`;
  const password = `Qa!${randomBytes(12).toString("base64url")}9a`;
  const res = await http(`${sb}/auth/v1/signup`, { method: "POST", json: { email, password } });
  const user = { label, email, password, id: res.body?.user?.id, token: res.body?.access_token, deleted: false };
  if (!user.id || !user.token) throw new Error(`signup ${label} failed: HTTP ${res.status} ${res.body?.msg ?? res.body?.error_description ?? ""}`);
  users.push(user);
  return user;
}

const picture = async (rgb) => sharp({ create: { width: 640, height: 800, channels: 3, background: rgb } }).jpeg().toBuffer();
const step = (user, name, patch) => api(user, "/api/onboarding", { method: "POST", json: { step: name, patch } });
const deck = (user, query = "") => api(user, `/api/profiles${query}`);
const ids = (r) => (r.body?.profiles ?? []).map((p) => p.id);
const has = (r, user) => r.status === 200 && ids(r).includes(user.id);
const lacks = (r, user) => r.status === 200 && !ids(r).includes(user.id);

async function onboard(user, { name, gender, showGenders, rgb }) {
  section = `onboarding:${user.label}`;
  const early = await api(user, "/api/onboarding/complete", { method: "POST" });
  check("completion refused while required fields are missing", early.status === 400, short(early));
  const under = await step(user, "identity", { display_name: name, birth_date: `${new Date().getUTCFullYear() - 15}-01-01`, gender });
  check("under-18 birth date rejected", under.status === 400, short(under));
  const photo = `data:image/jpeg;base64,${(await picture(rgb)).toString("base64")}`;
  const steps = [
    ["identity", { display_name: name, birth_date: "1996-04-12", gender }],
    ["location", { city: "Qa Harbour", region: "Testshire", location_source: "manual" }],
    ["relationship_intent", { relationship_goals: ["long_term"], values: ["Family values"] }],
    ["bio", { bio: "Synthetic acceptance account. Not a real person." }],
    ["interests", { lifestyle_preferences: ["Creative"], interests: ["Cooking", "Hiking", "Reading"] }],
    ["photos", { photos: [{ id: randomUUID(), src: photo, isCover: true }], show_genders: showGenders, age_min: 21, age_max: 45, distance_km: 500 }],
  ];
  for (const [stepName, patch] of steps) {
    const r = await step(user, stepName, patch);
    check(`step ${stepName} saved`, r.status === 200, r.status === 200 ? undefined : short(r));
  }
  const state = await api(user, "/api/onboarding/state");
  check("draft persisted server-side before completion", state.body?.draft?.display_name === name && state.body?.draft?.photos?.length === 1, { status: state.status, photos: state.body?.draft?.photos?.length });
  const done = await api(user, "/api/onboarding/complete", { method: "POST" });
  check("completes with no sensitive consent and no optional sensitive answers", done.status === 200, short(done));
  const after = await api(user, "/api/onboarding/state");
  check("state reports completed", after.body?.completed === true);
}

async function main() {
  section = "guards";
  for (const path of ["/api/profiles", "/api/likes", "/api/chat/matches", "/api/notifications", "/api/stories"]) {
    const r = await api(null, path);
    check(`anonymous ${path} is 401`, r.status === 401, r.status);
  }

  const a = await signup("a");
  const b = await signup("b");
  await onboard(a, { name: "Qa Alder", gender: "woman", showGenders: ["man"], rgb: { r: 120, g: 70, b: 50 } });
  await onboard(b, { name: "Qa Birch", gender: "man", showGenders: ["woman"], rgb: { r: 40, g: 90, b: 110 } });

  section = "location";
  const nolat = await api(a, "/api/location", { method: "POST", json: { lat: 999, lng: 999 } });
  check("out-of-range coordinates rejected", nolat.status === 400, short(nolat));
  const gps = await api(a, "/api/location", { method: "POST", json: { lat: 51.5, lng: -0.12, accuracyM: 50 } });
  // Onboarding has just written the location row, so the 5-minute cooldown is the expected answer.
  check("GPS fix accepted, or refused only by the 5-minute cooldown", gps.status === 200 || (gps.status === 429 && /recently/i.test(gps.body?.error ?? "")), short(gps));
  const own = await http(`${sb}/rest/v1/user_private_locations?user_id=eq.${a.id}&select=*`, { token: a.token });
  check("member can read own private location row", own.status === 200 && own.body?.length === 1, { status: own.status, rows: own.body?.length });

  section = "discovery";
  let da = await deck(a);
  const db_ = await deck(b);
  check("A sees B", has(da, b), { status: da.status, count: ids(da).length });
  check("B sees A", has(db_, a), { status: db_.status, count: ids(db_).length });
  check("neither sees themselves", lacks(da, a) && lacks(db_, b));
  const card = (da.body?.profiles ?? []).find((p) => p.id === b.id) ?? {};
  check("card carries no email or raw coordinates", !JSON.stringify(card).includes(b.email) && !("latitude" in card) && !("longitude" in card), Object.keys(card));
  check("fewer than 3 non-negotiables: deck data is still returned", da.body?.needsOnboardingGate === true && has(da, b), { needsOnboardingGate: da.body?.needsOnboardingGate });
  check("age filter excludes out-of-range member", lacks(await deck(a, "?ageMin=50&ageMax=60"), b));
  check("gender filter excludes non-selected gender", lacks(await deck(a, "?gender=woman"), b));
  const skip = await api(a, "/api/settings", { method: "POST", json: { discovery: { filterValues: { onboarding_gate: ["skipped"] } } } });
  check("non-negotiables gate can be skipped", skip.status === 200, short(skip));
  da = await deck(a);
  check("after skip the gate flag clears and B is still shown", !da.body?.needsOnboardingGate && has(da, b), { status: da.status, needsOnboardingGate: da.body?.needsOnboardingGate, count: ids(da).length, error: da.body?.error });
  const profile = await api(a, `/api/profile/${b.id}`);
  check("A can open B's profile", profile.status === 200, profile.status);

  section = "likes+matching";
  const early = await api(a, "/api/chat/start", { method: "POST", json: { with: b.id } });
  check("cannot open a chat before a mutual like", early.status === 409 || early.status === 403, short(early));
  const noteless = await api(a, "/api/likes", { method: "POST", json: { profileId: b.id, choice: "like" } });
  check("a fresh like without a note is refused", noteless.status === 400 && noteless.body?.needsComment === true, short(noteless));
  const likeNote = { note: "Your hiking interest stood out.", noteKind: "bio" };
  const like1 = await api(a, "/api/likes", { method: "POST", json: { profileId: b.id, choice: "like", ...likeNote } });
  check("A likes B without creating a match", like1.status === 200 && !like1.body?.matched && !like1.body?.match, { status: like1.status, keys: Object.keys(like1.body ?? {}) });
  const bLikes = await api(b, "/api/likes");
  check("B sees A in likedYou", JSON.stringify(bLikes.body?.likedYou ?? []).includes(a.id), bLikes.status);
  check("swiped profile does not recycle into A's deck", lacks(await deck(a), b));
  const like2 = await api(b, "/api/likes", { method: "POST", json: { profileId: a.id, choice: "like", ...likeNote } });
  check("B likes back", like2.status === 200, short(like2));
  const ma = await api(a, "/api/chat/matches");
  const mb = await api(b, "/api/chat/matches");
  const matchList = ma.body?.matches ?? ma.body?.conversations ?? [];
  const matchRow = matchList.find((m) => JSON.stringify(m).includes(b.id));
  const matchId = like2.body?.matchId ?? like2.body?.match?.id ?? matchRow?.matchId ?? matchRow?.id;
  check("mutual like produces a match visible to both", matchId && JSON.stringify(ma.body).includes(matchId) && JSON.stringify(mb.body).includes(matchId), { matchId: Boolean(matchId), a: ma.status, b: mb.status });

  section = "chat";
  const text = `hello from the acceptance run ${runId}`;
  const sent = await api(a, "/api/chat/messages", { method: "POST", json: { match: matchId, text } });
  check("A sends a message", sent.status === 200 || sent.status === 201, short(sent));
  const thread = await api(b, `/api/chat/messages?match=${matchId}`);
  const message = (thread.body?.messages ?? []).find((m) => JSON.stringify(m).includes(text));
  check("B receives it", message, thread.status);
  check("We Met is NOT offered on a brand-new match", thread.body?.thread?.weMet?.eligible !== true, thread.body?.thread?.weMet);
  const react = await api(b, "/api/chat/reactions", { method: "POST", json: { message: message?.id, emoji: "👍" } });
  check("B reacts", react.status === 200, short(react));
  const reply = await api(b, "/api/chat/messages", { method: "POST", json: { match: matchId, text: "reply" } });
  check("B replies", reply.status === 200 || reply.status === 201, short(reply));

  section = "date-outcome";
  const mine = await api(a, `/api/matches/outcome?match=${matchId}`);
  check("no outcome exists before a voluntary report", mine.status === 200 && mine.body?.outcome === null, short(mine));
  const forced = await api(a, "/api/matches/outcome", { method: "POST", json: { match: matchId, wantAgain: true } });
  check("report on an ineligible new match is refused", forced.status === 409 && forced.body?.code === "not_eligible", short(forced));

  const c = await signup("c");
  await onboard(c, { name: "Qa Cedar", gender: "man", showGenders: ["woman"], rgb: { r: 70, g: 110, b: 60 } });

  section = "media";
  const form = new FormData();
  form.set("file", new File([await picture({ r: 200, g: 180, b: 40 })], "qa.jpg", { type: "image/jpeg" }));
  form.set("kind", "image");
  form.set("match", matchId);
  const up = await api(a, "/api/chat/media", { method: "POST", form });
  check("A uploads a chat image", up.status === 200, short(up));
  if (up.body?.id) {
    const path = `/api/chat/media/${up.body.id}`;
    const forB = await api(b, path);
    check("B (participant) can fetch it", forB.status === 200 && forB.size > 500, forB.status);
    const forC = await api(c, path);
    check("C (non-participant) cannot fetch it", [401, 403, 404].includes(forC.status), forC.status);
    const forAnon = await api(null, path);
    check("anonymous cannot fetch it", [401, 403, 404].includes(forAnon.status), forAnon.status);
  }
  const bad = new FormData();
  bad.set("file", new File([Buffer.from("MZ not a document")], "x.exe", { type: "application/octet-stream" }));
  bad.set("kind", "file");
  bad.set("match", matchId);
  const rejected = await api(a, "/api/chat/media", { method: "POST", form: bad });
  check("unsupported file type rejected", rejected.status === 400, short(rejected));

  section = "authorization";
  const snoop = await api(c, `/api/chat/messages?match=${matchId}`);
  check("C cannot read A/B thread", [403, 404].includes(snoop.status), snoop.status);
  const inject = await api(c, "/api/chat/messages", { method: "POST", json: { match: matchId, text: "intrusion" } });
  check("C cannot post into A/B thread", [403, 404].includes(inject.status), inject.status);
  const csrf = await api(a, "/api/likes", { method: "POST", json: { profileId: c.id, choice: "pass" }, headers: { origin: "https://evil.example" } });
  check("foreign Origin mutation rejected", csrf.status === 403, csrf.status);
  for (const [table, filter] of [
    ["user_private_locations", `user_id=eq.${a.id}`], ["user_private_settings", `user_id=eq.${a.id}`],
    ["discovery_preferences", `user_id=eq.${a.id}`], ["match_messages", `match_id=eq.${matchId}`],
    ["user_matches", `id=eq.${matchId}`], ["user_swipes", `liker_id=eq.${a.id}`],
    ["call_sessions", `match_id=eq.${matchId}`], ["vault_entries", `user_id=eq.${a.id}`],
    ["user_trust_history", `user_id=eq.${a.id}`], ["blocked_users", `blocker_id=eq.${a.id}`],
    ["member_email_outbox", "id=not.is.null"], ["account_deletion_requests", "id=not.is.null"],
  ]) {
    const r = await http(`${sb}/rest/v1/${table}?${filter}&select=*&limit=5`, { token: c.token });
    const rows = Array.isArray(r.body) ? r.body.length : 0;
    check(`RLS: C gets no ${table} rows via REST`, rows === 0, { status: r.status, rows, code: r.body?.code });
  }

  section = "notifications";
  const note_ = await api(b, "/api/notifications");
  const items = note_.body?.items ?? note_.body?.notifications ?? [];
  check("B has a notification linking to the match", note_.status === 200 && JSON.stringify(items).includes(matchId), { status: note_.status, items: items.length });
  const noteC = await api(c, "/api/notifications");
  check("C sees nothing about the A/B match", noteC.status === 200 && !JSON.stringify(noteC.body).includes(matchId), noteC.status);

  section = "stories";
  const story = new FormData();
  story.set("file", new File([await picture({ r: 30, g: 30, b: 30 })], "s.jpg", { type: "image/jpeg" }));
  story.set("caption", "synthetic story");
  story.set("acknowledgeRetention", "true");
  const posted = await api(a, "/api/stories", { method: "POST", form: story });
  const storyId = posted.body?.story?.id;
  check("A posts a story", posted.status === 201 && storyId, short(posted));
  if (storyId) {
    const list = await api(b, "/api/stories");
    check("B (matched) sees it listed", JSON.stringify(list.body).includes(storyId), list.status);
    const image = await api(b, `/api/stories/${storyId}/image`);
    check("B can load the image", image.status === 200, image.status);
    const anonImage = await api(null, `/api/stories/${storyId}/image`);
    check("anonymous cannot load it", anonImage.status === 401, anonImage.status);
    const viewed = await api(b, `/api/stories/${storyId}/views`, { method: "POST" });
    check("B view recorded", viewed.status === 200, short(viewed));
    const storyReply = await api(b, `/api/stories/${storyId}/reply`, { method: "POST", json: { text: "nice", clientId: randomUUID() } });
    check("B replies to the story", storyReply.status >= 200 && storyReply.status < 300, short(storyReply));
    const notOwner = await api(b, `/api/stories/${storyId}`, { method: "DELETE" });
    check("B cannot delete A's story", notOwner.status === 404 || notOwner.status === 403, notOwner.status);
    const cImage = await api(c, `/api/stories/${storyId}/image`);
    check("unmatched C cannot load the story", cImage.status === 404, cImage.status);
    const removed = await api(a, `/api/stories/${storyId}`, { method: "DELETE" });
    check("A deletes the story", removed.status === 200, short(removed));
    const gone = await api(b, `/api/stories/${storyId}/image`);
    check("deleted story no longer readable", gone.status === 404, gone.status);
  }

  section = "calls";
  const denied = await api(c, "/api/calls/session", { method: "POST", json: { matchId, kind: "voice" } });
  check("C cannot start a call on A/B match", [403, 404].includes(denied.status), short(denied));
  const call = await api(a, "/api/calls/session", { method: "POST", json: { matchId, kind: "voice" } });
  const callId = call.body?.session?.id ?? call.body?.call?.id ?? call.body?.id;
  check("A starts a call (signalling)", (call.status === 200 || call.status === 201) && callId, short(call));
  if (callId) {
    const peek = await api(c, `/api/calls/session/${callId}`);
    check("C cannot see the call", [403, 404].includes(peek.status), peek.status);
    const selfAccept = await api(a, `/api/calls/session/${callId}`, { method: "PATCH", json: { action: "accept" } });
    check("caller cannot answer own call", selfAccept.status === 403, selfAccept.status);
    const accept = await api(b, `/api/calls/session/${callId}`, { method: "PATCH", json: { action: "accept" } });
    check("B accepts", accept.status === 200, short(accept));
    const ice = await api(a, `/api/calls/ice?callId=${callId}`);
    const urls = (ice.body?.iceServers ?? []).flatMap((s) => [s.urls].flat());
    check("participant receives ICE servers", ice.status === 200 && urls.length > 0, { status: ice.status, servers: urls.length, turn: urls.some((u) => u.startsWith("turn")) });
    const iceC = await api(c, `/api/calls/ice?callId=${callId}`);
    check("C gets no ICE credentials", [403, 404].includes(iceC.status), iceC.status);
    const end = await api(a, `/api/calls/session/${callId}`, { method: "PATCH", json: { action: "end" } });
    check("A ends the call", end.status === 200, short(end));
  }

  section = "blocking";
  const block = await api(b, "/api/blocks", { method: "POST", json: { profileId: a.id } });
  check("B blocks A", block.status === 200, short(block));
  const blockedSend = await api(a, "/api/chat/messages", { method: "POST", json: { match: matchId, text: "after block" } });
  check("A can no longer message B", [403, 404, 409].includes(blockedSend.status), short(blockedSend));
  const blockedCall = await api(a, "/api/calls/session", { method: "POST", json: { matchId, kind: "voice" } });
  check("A can no longer call B", [403, 404, 409].includes(blockedCall.status), short(blockedCall));
  const blockedProfile = await api(a, `/api/profile/${b.id}`);
  check("A can no longer open B's profile", [403, 404].includes(blockedProfile.status), blockedProfile.status);
  await api(a, "/api/likes", { method: "POST", json: { action: "reset-passes" } });
  check("B absent from A's deck", lacks(await deck(a), b));

  section = "reporting";
  const selfReport = await api(a, "/api/reports", { method: "POST", json: { profileId: a.id, reason: "other" } });
  check("cannot report self", selfReport.status === 400, short(selfReport));
  const report = await api(a, "/api/reports", { method: "POST", json: { profileId: c.id, reason: "harassment", details: "synthetic acceptance report" } });
  check("A reports C", report.status === 200 && report.body?.ok, { status: report.status, outcome: report.body?.outcome, severity: report.body?.severity, error: report.body?.error });

  section = "private-vault";
  const noConsent = await api(b, "/api/vault", { method: "POST", json: { entries: {} } });
  check("private preferences cannot be saved before explicit consent", noConsent.status === 403, short(noConsent));
  const consent = await api(b, "/api/vault/consent", { method: "POST", json: { accepted: true } });
  check("explicit consent recorded", consent.status === 200, short(consent));
  {
    const saved = await api(b, "/api/vault", { method: "POST", json: { entries: VAULT_SAMPLE } });
    check("encrypted private preference saved", saved.status === 200, short(saved));
    const read = await api(b, "/api/vault");
    check("it decrypts back to the same value", JSON.stringify(read.body?.entries) === JSON.stringify(VAULT_SAMPLE), { status: read.status, keys: Object.keys(read.body?.entries ?? {}) });
    const other = await api(c, "/api/vault");
    check("another member sees none of it", other.status === 200 && Object.keys(other.body?.entries ?? {}).length === 0, other.status);
  }
  check("removing consented data does not affect discovery eligibility", (await api(b, "/api/vault", { method: "DELETE" })).status === 200 && (await api(b, "/api/onboarding/state")).body?.completed === true);

  section = "datacenter-trust";
  // C only: exercises the real control from a hosting IP. Nothing is bypassed or edited.
  check("before the security check, B's unrelated viewer can see C", has(await deck(a), c));
  const door = await api(c, "/api/security/check", { method: "POST" });
  check("security check suspends a datacenter sign-in", door.body?.suspended === true && door.body?.reason === "datacenter_ip", { status: door.status, suspended: door.body?.suspended, reason: door.body?.reason });
  if (door.body?.suspended === true) {
    const direct = await deck(c);
    check("suspended member is refused by the discovery API", direct.status === 401 || direct.status === 403, { status: direct.status, profilesReturned: ids(direct).length });
    const stillListed = has(await deck(a), c);
    check("suspended member is removed from other members' decks", !stillListed, { stillListed });
    const act = await api(c, "/api/likes", { method: "POST", json: { profileId: b.id, choice: "pass" } });
    check("suspended member cannot act through the API", act.status === 401 || act.status === 403, act.status);
    const profileRead = await api(a, `/api/profile/${c.id}`);
    check("suspended member's profile is not readable by others", profileRead.status === 404, profileRead.status);
    const appeals = await api(c, "/api/appeals");
    check("suspended member can still reach appeals", appeals.status === 200, appeals.status);
    const support = await api(c, "/api/support");
    check("suspended member can still reach support", support.status === 200, support.status);
  }

  section = "account-deletion";
  const viewer = await signup("d"); // C is suspended by now, so it cannot be the observer
  await onboard(viewer, { name: "Qa Dogwood", gender: "man", showGenders: ["woman"], rgb: { r: 90, g: 60, b: 120 } });
  section = "account-deletion";
  check("before deletion, an unrelated member's deck lists A", has(await deck(viewer), a));
  for (const user of [a, b, c, viewer]) {
    const res = await api(user, "/api/account", { method: "POST", json: { action: "delete" } });
    user.deletionToken = res.body?.deletionToken;
    user.deleted = res.status === 200 || res.status === 202;
    check(`${user.label}: deletion accepted`, user.deleted, { status: res.status, completed: res.body?.completed, error: res.body?.error });
    const login = await http(`${sb}/auth/v1/token?grant_type=password`, { method: "POST", json: { email: user.email, password: user.password } });
    check(`${user.label}: cannot sign in again`, login.status >= 400 || !login.body?.access_token, login.status);
    const old = await deck(user);
    check(`${user.label}: old access token refused`, old.status === 401 || old.status === 403, old.status);
    if (user === a) check("deleted member leaves other decks immediately", lacks(await deck(viewer), a));
    if (user.deletionToken) {
      const st = await api(null, `/api/account/deletion-status?token=${encodeURIComponent(user.deletionToken)}`);
      note(`${user.label}: deletion status`, { status: st.body?.status, completed: st.body?.completed });
    }
  }
}

try {
  await main();
} catch (error) {
  check("run completed without an unhandled error", false, String(error?.message ?? error));
} finally {
  section = "cleanup";
  for (const user of users.filter((u) => !u.deleted)) {
    const res = await api(user, "/api/account", { method: "POST", json: { action: "delete" } }).catch(() => ({ status: 0 }));
    note(`leftover ${user.label} delete`, res.status);
  }
  const checks = results.filter((r) => "pass" in r);
  const failed = checks.filter((r) => !r.pass);
  const summary = { runId, target: new URL(app).host, projectRef: ref, total: checks.length, passed: checks.length - failed.length, failed: failed.length };
  console.log(JSON.stringify(summary));
  if (process.env.RESULT_FILE) writeFileSync(process.env.RESULT_FILE, `${JSON.stringify({ ...summary, results }, null, 2)}\n`);
  if (failed.length) process.exitCode = 1;
}
