// Task A.7 — daily likes cap contracts: REAL /api/likes handlers + a local
// PostgreSQL POOL (true connection-per-request, so concurrency is real).
// Auth adapter substituted; no hosted database is ever accepted.
//
// Law under test (owner rulings 2026-12-04):
//  * max 8 outbound positive likes per UTC day; super likes count;
//  * like-backs and matched re-likes are EXEMPT; passes never count;
//  * the ledger is increment-only — undo/unlike never refunds a slot, so
//    undo -> re-like cycles cannot bypass the cap;
//  * atomic under concurrency: parallel requests can never exceed 8;
//  * a yesterday-dated ledger row does not count against today;
//  * chats/messages never reference the quota ledger.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { rmSync } from 'node:fs';
import { build } from 'esbuild';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq, and, sql } from 'drizzle-orm';

const connectionString = process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5432/app_db';
if (!['localhost', '127.0.0.1', '::1'].includes(new URL(connectionString).hostname))
  throw Error('Disposable local database only');
const pool = new pg.Pool({ connectionString, max: 14 });
const state = { db: drizzle(pool), user: null };
globalThis.__likesCap = state;

const replacements = {
  '@/db': 'export const db=globalThis.__likesCap.db',
  '@/lib/app-auth': 'export async function getMember(){return globalThis.__likesCap.user} export async function getLocalProfile(id){return globalThis.__likesCap.lookup(id)}',
};
const bundle = await build({
  stdin: {
    contents: `export * as likes from './src/app/api/likes/route';export * as schema from './src/db/schema';export * from './src/lib/member-api-errors';export * as quota from './src/lib/daily-like-quota';`,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  packages: 'external',
  plugins: [{
    name: 'likes-cap-adapters',
    setup(b) {
      b.onResolve({ filter: /^@\/(?:db|lib\/app-auth)$/ }, a => ({ path: a.path, namespace: 'fixture' }));
      b.onLoad({ filter: /.*/, namespace: 'fixture' }, a => ({ contents: replacements[a.path], loader: 'js' }));
    },
  }],
});
const { writeFile } = await import('node:fs/promises');
const modulePath = new URL('./.likes-cap.build.mjs', import.meta.url);
await writeFile(modulePath, bundle.outputFiles[0].text);
process.on('exit', () => rmSync(modulePath, { force: true }));
const R = await import(modulePath.href + '?' + Date.now());

const utcDay = new Date().toISOString().slice(0, 10);
const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
const LIMIT = 8;

const me = randomUUID();
const targets = Array.from({ length: 14 }, () => randomUUID());
const likeBacker = randomUUID();   // likes me first -> my like-back is exempt
const reLikeTarget = randomUUID(); // we match -> my re-like is exempt
const yesterdayMember = randomUUID();
const burstMember = randomUUID();
const burstTargets = Array.from({ length: 10 }, () => randomUUID());
const refundMember = randomUUID();
const refundTargets = Array.from({ length: 9 }, () => randomUUID());

let n = 0;
const check = async (name, fn) => { await fn(); console.log(`PASS ${++n} ${name}`); };
const req = (path, body) => new Request('http://local.test' + path, {
  method: body === undefined ? 'GET' : 'POST',
  ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
});
const seedMember = async (id, name) => {
  await pool.query('insert into accounts(id,email) values($1,$2)', [id, id + '@fixture.test']);
  await pool.query("insert into user_profiles(id,email,display_name,birth_date,gender,profile_status,onboarding_stage,discoverable,bio,prompt_answers) values($1,$2,$3,'1998-01-02','woman','active','ready',true,'Honest bio for anchors.', $4)",
    [id, id + '@fixture.test', name, JSON.stringify([{ prompt: 'What matters most?', answer: 'Kindness.' }])]);
};
const ledger = async (member) => {
  const r = await pool.query('select consumed from daily_like_usage where member_id=$1 and usage_date=$2', [member, utcDay]);
  return r.rows[0]?.consumed ?? 0;
};
const swipeCount = async (liker) => (await pool.query("select count(*)::int as c from user_swipes where liker_id=$1 and action in ('like','superlike')", [liker])).rows[0].c;
const noted = (profileId) => ({ profileId, choice: 'like', note: 'Your prompt stopped me.', noteKind: 'prompt' });

try {
  // --- seed (committed; app_db is disposable and rebuilt by test:prepare-local)
  for (const [id, name] of [[me, 'Cap Member'], [likeBacker, 'Backer'], [reLikeTarget, 'ReLike'], [yesterdayMember, 'Yesterday'], [burstMember, 'Burst'], [refundMember, 'Refund'], ...targets.map((id, i) => [id, `Target ${i + 1}`]), ...burstTargets.map((id, i) => [id, `Burst ${i + 1}`]), ...refundTargets.map((id, i) => [id, `Refund ${i + 1}`])])
    await seedMember(id, name);
  state.lookup = async id => (await state.db.select().from(R.schema.userProfiles).where(eq(R.schema.userProfiles.id, id)).limit(1))[0] ?? null;

  await check('Eight fresh likes succeed and the ledger reads exactly 8', async () => {
    state.user = { id: me, email: me + '@fixture.test' };
    for (let i = 0; i < LIMIT; i++) {
      const r = await R.likes.POST(req('/api/likes', noted(targets[i])));
      assert.equal(r.status, 200, `like ${i + 1} should succeed: ${r.status}`);
    }
    assert.equal(await ledger(me), LIMIT);
    assert.equal(await swipeCount(me), LIMIT);
  });

  await check('The ninth fresh like is refused with 429, no partial write, honest resetsAt', async () => {
    const r = await R.likes.POST(req('/api/likes', noted(targets[8])));
    assert.equal(r.status, 429);
    const body = await r.json();
    assert.match(body.error, /all 8 likes/i);
    assert.equal(body.remaining, 0);
    assert.equal(body.limit, LIMIT);
    assert.match(body.resetsAt, /Z$/);
    assert.equal(await ledger(me), LIMIT);
    assert.equal(await swipeCount(me), LIMIT);
    const row = await pool.query('select 1 from user_swipes where liker_id=$1 and liked_id=$2', [me, targets[8]]);
    assert.equal(row.rows.length, 0);
  });

  await check('Passes never count (a pass at the cap still succeeds, ledger unchanged)', async () => {
    const r = await R.likes.POST(req('/api/likes', { profileId: targets[9], choice: 'pass' }));
    assert.equal(r.status, 200);
    assert.equal(await ledger(me), LIMIT);
  });

  await check('Like-back stays EXEMPT at the cap (no note, ledger unchanged, match created)', async () => {
    await pool.query("insert into user_swipes(liker_id,liked_id,action) values($1,$2,'like')", [likeBacker, me]);
    state.user = { id: me, email: me + '@fixture.test' };
    const r = await R.likes.POST(req('/api/likes', { profileId: likeBacker, choice: 'like', requireIncomingLike: true }));
    assert.equal(r.status, 200);
    assert.equal((await r.json()).matched, true);
    assert.equal(await ledger(me), LIMIT);
  });

  await check('Matched re-like stays EXEMPT at the cap', async () => {
    await pool.query("insert into user_swipes(liker_id,liked_id,action) values($1,$2,'like')", [reLikeTarget, me]);
    const [userA, userB] = [me, reLikeTarget].sort();
    await pool.query('insert into matches(user_a,user_b,initiated_by) values($1,$2,$3)', [userA, userB, reLikeTarget]);
    const r = await R.likes.POST(req('/api/likes', { profileId: reLikeTarget, choice: 'like' }));
    assert.equal(r.status, 200);
    assert.equal((await r.json()).matched, true);
    assert.equal(await ledger(me), LIMIT);
  });

  await check('Undo never refunds a slot — undo then re-like is still 429', async () => {
    const before = await swipeCount(me);
    const u = await R.likes.POST(req('/api/likes', { action: 'undo' }));
    assert.equal(u.status, 200);
    assert.equal(await swipeCount(me), before - 1);
    assert.equal(await ledger(me), LIMIT, 'ledger must not move on undo');
    const r = await R.likes.POST(req('/api/likes', noted(targets[7])));
    assert.equal(r.status, 429, 're-like after undo must not get a free slot');
    assert.equal(await ledger(me), LIMIT);
  });

  await check('Repeated undo -> re-like cycles burn slots, never bypass the cap', async () => {
    state.user = { id: refundMember, email: refundMember + '@fixture.test' };
    for (let i = 0; i < 5; i++) {
      const r = await R.likes.POST(req('/api/likes', noted(refundTargets[i])));
      assert.equal(r.status, 200, `fresh like ${i + 1} should pass`);
    }
    assert.equal(await ledger(refundMember), 5);
    // undo every one of them, then keep trying: each re-like consumes again
    for (let i = 0; i < 5; i++) await R.likes.POST(req('/api/likes', { action: 'undo' }));
    assert.equal(await swipeCount(refundMember), 0, 'all swipes undone');
    assert.equal(await ledger(refundMember), 5, 'undo refunded nothing');
    for (let i = 0; i < 3; i++) {
      const r = await R.likes.POST(req('/api/likes', noted(refundTargets[5 + i])));
      assert.equal(r.status, 200, `re-like ${i + 1} after undos consumes a fresh slot`);
    }
    assert.equal(await ledger(refundMember), 8);
    const blocked = await R.likes.POST(req('/api/likes', noted(refundTargets[8])));
    assert.equal(blocked.status, 429, 'cycle ends at exactly 8, never past it');
    assert.equal(await ledger(refundMember), 8);
  });

  await check("A yesterday-dated ledger row does not count against today", async () => {
    await pool.query('insert into daily_like_usage(member_id,usage_date,consumed) values($1,$2,$3)', [yesterdayMember, yesterday, LIMIT]);
    state.user = { id: yesterdayMember, email: yesterdayMember + '@fixture.test' };
    const r = await R.likes.POST(req('/api/likes', noted(targets[10])));
    assert.equal(r.status, 200);
    assert.equal(await ledger(yesterdayMember), 1);
    const y = await pool.query('select consumed from daily_like_usage where member_id=$1 and usage_date=$2', [yesterdayMember, yesterday]);
    assert.equal(y.rows[0].consumed, LIMIT, "yesterday's row is untouched");
  });

  await check('Concurrent burst of 10 fresh likes: exactly 8 succeed, ledger never exceeds 8', async () => {
    state.user = { id: burstMember, email: burstMember + '@fixture.test' };
    const results = await Promise.all(
      burstTargets.map(t => R.likes.POST(req('/api/likes', noted(t))))
    );
    const ok = results.filter(r => r.status === 200).length;
    const refused = results.filter(r => r.status === 429).length;
    assert.equal(ok, LIMIT, `expected exactly ${LIMIT} successes, got ${ok}`);
    assert.equal(refused, burstTargets.length - LIMIT, `expected ${burstTargets.length - LIMIT} refusals, got ${refused}`);
    assert.equal(await ledger(burstMember), LIMIT, 'ledger is exactly 8 after the race');
    assert.equal(await swipeCount(burstMember), LIMIT, 'exactly 8 swipe rows exist');
  });

  await check('Chat routes never reference the quota ledger (cap cannot touch messages)', async () => {
    const chatRoute = readFileSync('src/app/api/chat/messages/route.ts', 'utf8');
    assert.ok(!chatRoute.includes('dailyLikeUsage'), 'chat messages route must not import the ledger');
    assert.ok(!chatRoute.includes('daily-like-quota'), 'chat messages route must not import quota helpers');
    const chatStart = readFileSync('src/app/api/chat/start/route.ts', 'utf8');
    assert.ok(!chatStart.includes('dailyLikeUsage'), 'chat start route must not import the ledger');
  });

  console.log(`LIKES-CAP CONTRACTS: PASS ${n}/${n}`);
} finally {
  await pool.end();
}
