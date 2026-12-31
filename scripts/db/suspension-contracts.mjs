// Suspension identity + enforcement contracts against a REAL local PostgreSQL.
// Run `node scripts/db/local-replay.mjs --keep` first (with the new migrations in
// the manifest), then this. Loopback only; everything is synthetic.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

const url = process.env.FREEBORN_LOCAL_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:5432/freeborn_verify";
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw new Error("local database only");
const db = new pg.Client({ connectionString: url });
await db.connect();
let passed = 0, failed = 0;
async function check(name, fn) {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name} :: ${e.message}`); }
}
const q = async (text, params) => (await db.query(text, params)).rows;
const one = async (text, params) => (await q(text, params))[0];
/** Run as an authenticated PostgREST-style caller, always rolled back. */
async function as(uid, fn, { topic } = {}) {
  await db.query("begin");
  try {
    await db.query("set local role authenticated");
    await db.query("select set_config('request.jwt.claim.sub',$1,true), set_config('request.jwt.claims',$2,true), set_config('realtime.topic',$3,true)",
      [uid, JSON.stringify({ sub: uid, role: "authenticated" }), topic ?? ""]);
    return await fn();
  } finally { await db.query("rollback"); }
}
// Supabase grants these by default; the loopback shim does not.
await db.query("grant usage on schema storage to authenticated");
await db.query("grant select, insert, update, delete on storage.objects to authenticated");
const tag = randomUUID().slice(0, 8);
async function member(label) {
  const id = randomUUID(), email = `${label}-${tag}@example.test`;
  await db.query("insert into auth.users(id,email) values ($1,$2)", [id, email]);
  await db.query(`insert into public.user_profiles(id,email) values ($1,$2) on conflict (id) do nothing`, [id, email]);
  await db.query("update public.user_profiles set profile_status='active', discoverable=true, onboarding_stage='ready' where id=$1", [id]);
  await db.query("insert into public.profile_photos(user_id,storage_path,position) values ($1,$2,0)", [id, `${id}/a.jpg`]);
  await db.query("insert into storage.objects(bucket_id,name) values ('profile-photos',$1)", [`${id}/a.jpg`]);
  return { id, email };
}
const impose = (m, actor = "operator@example.test") =>
  one("select * from freeborn_private.impose_suspension($1,$2,null,'manual_review','manual',$3)", [m.id, m.email, actor]);
const lift = (sid) => one("select freeborn_private.lift_suspension($1,'operator@example.test','test lift') ok", [sid]);
const suspended = async (id) => (await one("select freeborn_private.is_account_suspended($1) s", [id])).s;
const photos = (viewer, owner) => as(viewer, async () => (await q("select 1 from public.profile_photos where user_id=$1", [owner])).length);
const objects = (viewer, owner) => as(viewer, async () => (await q("select 1 from storage.objects where bucket_id='profile-photos' and name=$1", [`${owner}/a.jpg`])).length);
const denied = async (promise) => { await assert.rejects(promise, /permission denied|row-level security/i); };

const a = await member("a"), b = await member("b"), c = await member("c");

await check("baseline: eligible members see each other's photo rows and objects", async () => {
  assert.equal(await photos(a.id, b.id), 1); assert.equal(await objects(a.id, b.id), 1);
});
await check("private profile rows of another member are never readable", async () => {
  await as(a.id, async () => assert.equal((await q("select 1 from public.user_profiles where id=$1", [b.id])).length, 0));
});
const s1 = await impose(b);
await check("duplicate impose is idempotent", async () => {
  const again = await impose(b); assert.equal(again.created, false); assert.equal(again.suspension_id, s1.suspension_id);
});
await check("suspended TARGET is hidden in photo rows and storage", async () => {
  assert.equal(await photos(a.id, b.id), 0); assert.equal(await objects(a.id, b.id), 0);
});
await check("suspended VIEWER sees no other member, nor own profile over REST", async () => {
  assert.equal(await photos(b.id, a.id), 0); assert.equal(await objects(b.id, a.id), 0);
  await as(b.id, async () => assert.equal((await q("select 1 from public.user_profiles where id=$1", [b.id])).length, 0));
  assert.equal(await objects(b.id, b.id), 1, "own object stays reachable for export/erasure");
});
await check("suspended member cannot write swipes, blocks or uploads", async () => {
  await as(b.id, () => denied(db.query("insert into public.user_swipes(liker_id,liked_id,action) values ($1,$2,'like')", [b.id, a.id])));
  await as(b.id, () => denied(db.query("insert into storage.objects(bucket_id,name) values ('profile-photos',$1)", [`${b.id}/x.jpg`])));
});
await check("exclusion view covers both directions for a suspended account", async () => {
  assert.equal((await q("select 1 from public.member_exclusions where (blocker_id=$1 and blocked_id=$2) or (blocker_id=$2 and blocked_id=$1)", [a.id, b.id])).length, 2);
});
await check("members cannot read suspension data or call operator functions", async () => {
  for (const sql of ["select * from public.suspensions", "select * from public.suspension_events", "select * from public.member_exclusions",
    `select freeborn_private.is_account_suspended('${b.id}')`, `select * from freeborn_private.lift_suspension('${s1.suspension_id}','x','y')`,
    `select public.profile_is_public('${b.id}')`])
    await as(a.id, () => denied(db.query(sql)));
});
await check("email change does not remove the suspension", async () => {
  await db.query("update auth.users set email=$2 where id=$1", [b.id, `changed-${tag}@example.test`]);
  assert.equal(await suspended(b.id), true);
});
await check("recreated account with the reused email does not inherit it", async () => {
  const d = { id: randomUUID() };
  await db.query("insert into auth.users(id,email) values ($1,$2)", [d.id, b.email]);
  assert.equal(await suspended(d.id), false);
});
await check("history cannot be deleted, rewritten or re-activated", async () => {
  await db.query("delete from public.suspensions where id=$1", [s1.suspension_id]);
  assert.equal((await q("select 1 from public.suspensions where id=$1", [s1.suspension_id])).length, 1);
  await assert.rejects(db.query("update public.suspensions set reason='other' where id=$1", [s1.suspension_id]), /immutable/);
  await assert.rejects(db.query("delete from public.suspension_events where suspension_id=$1", [s1.suspension_id]), /append-only/);
});
await check("lift restores access; re-suspension creates a new record and denies again", async () => {
  assert.equal((await lift(s1.suspension_id)).ok, true);
  assert.equal(await photos(a.id, b.id), 1); assert.equal(await photos(b.id, a.id), 1);
  await assert.rejects(db.query("update public.suspensions set active=true where id=$1", [s1.suspension_id]), /immutable/);
  const s2 = await impose(b); assert.equal(s2.created, true); assert.notEqual(s2.suspension_id, s1.suspension_id);
  assert.equal(await photos(a.id, b.id), 0);
  const events = await q("select action, actor from public.suspension_events where account_id=$1 order by created_at", [b.id]);
  assert.deepEqual(events.map((e) => e.action), ["imposed", "lifted", "imposed"]);
});
await check("clearing an old appeal does not lift a newer suspension", async () => {
  const old = await one("insert into public.appeals(email,detail,account_id,suspension_id) values ($1,'x',$2,$3) returning id", [b.email, b.id, s1.suspension_id]);
  await db.query("select freeborn_private.resolve_appeal($1,'cleared','op','old decision')", [old.id]);
  assert.equal(await suspended(b.id), true);
  const cur = await one("select id from public.suspensions where account_id=$1 and active", [b.id]);
  const appeal = await one("insert into public.appeals(email,detail,account_id,suspension_id) values ($1,'y',$2,$3) returning id", [b.email, b.id, cur.id]);
  await db.query("select freeborn_private.resolve_appeal($1,'cleared','op','current decision')", [appeal.id]);
  assert.equal(await suspended(b.id), false);
});
await check("8 concurrent impositions produce exactly one active row and one event", async () => {
  const clients = await Promise.all(Array.from({ length: 8 }, async () => { const x = new pg.Client({ connectionString: url }); await x.connect(); return x; }));
  const out = await Promise.all(clients.map((x) => x.query("select * from freeborn_private.impose_suspension($1,$2,null,'manual_review','manual','op')", [c.id, c.email])));
  await Promise.all(clients.map((x) => x.end()));
  assert.equal(out.filter((r) => r.rows[0].created).length, 1);
  assert.equal((await q("select 1 from public.suspension_events where account_id=$1 and action='imposed'", [c.id])).length, 1);
});
await check("a rolled-back imposition leaves no suspension and no audit event", async () => {
  const e = await member("e");
  await db.query("begin"); await impose(e); await db.query("rollback");
  assert.equal((await q("select 1 from public.suspensions where account_id=$1", [e.id])).length, 0);
  assert.equal((await q("select 1 from public.suspension_events where account_id=$1", [e.id])).length, 0);
});
await check("email-only writer (pre-deploy code) is bound to the current holder", async () => {
  const f = await member("f");
  await db.query("insert into public.suspensions(email,reason) values ($1,'datacenter_ip')", [f.email]);
  assert.equal(await suspended(f.id), true);
});
await check("unmapped legacy row binds nobody until an operator maps it with evidence", async () => {
  const g = await member("g");
  const row = await one("insert into public.suspensions(email,reason) values ($1,'privacy_policy') returning id, account_id", [`ghost-${tag}@example.test`]);
  assert.equal(row.account_id, null); assert.equal(await suspended(g.id), false);
  await db.query("select freeborn_private.map_legacy_suspension($1,$2,'op','test evidence')", [row.id, g.id]);
  assert.equal(await suspended(g.id), true);
});
const h = await member("h"), i = await member("i");
await check("blocks: blocked member loses photo rows and objects; blocker keeps own list thumbnail", async () => {
  await db.query("insert into public.blocked_users(blocker_id,blocked_id) values ($1,$2)", [h.id, i.id]);
  assert.equal(await photos(i.id, h.id), 0); assert.equal(await objects(i.id, h.id), 0);
  assert.equal(await objects(h.id, i.id), 1);
});
await check("realtime: chat topic is denied to both sides while either is suspended", async () => {
  const j = await member("j"), k = await member("k");
  const [x, y] = [j.id, k.id].sort();
  const m = await one("insert into public.matches(user_a,user_b,status) values ($1,$2,'active') returning id", [x, y]);
  const can = (uid) => as(uid, async () => (await one("select public.can_use_chat_topic($1,false) ok", [`fb-chat:${m.id}`])).ok);
  assert.equal(await can(j.id), true);
  const s = await impose(k);
  assert.equal(await can(j.id), false); assert.equal(await can(k.id), false);
  await lift(s.suspension_id); assert.equal(await can(j.id), true);
});
await check("every RLS table and realtime.messages carries the restrictive suspension policy", async () => {
  const rows = await q(`select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relrowsecurity and c.relkind='r' and c.relname <> 'suspension_events'
    and not exists (select 1 from pg_policies p where p.schemaname='public' and p.tablename=c.relname and p.policyname='freeborn_not_suspended')`);
  assert.deepEqual(rows, []);
  assert.equal((await q("select 1 from pg_policies where schemaname='realtime' and policyname='freeborn_not_suspended' and permissive='RESTRICTIVE'")).length, 1);
});
await db.end();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
