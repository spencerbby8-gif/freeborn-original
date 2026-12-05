// Task A.5 — Private Date-Outcome Loop contracts: production route logic with
// deterministic adapters, NOT hosted acceptance. Model: onboarding-gate-contracts.mjs.
// Pins:
//   a. auth: anonymous GET/POST are 401; non-participant match is 404
//   b. validation: bad uuid / bad wantAgain type are 400
//   c. closed match is 409
//   d. first POST reports met:true privately and canEditUntil = reportedAt + 24h
//   e. POST inside the window edits ONLY want_again (reportedAt preserved)
//   f. POST after the 24h window is 409 — history cannot be rewritten
//   g. GET returns the caller's own outcome, or outcome:null when none
//   h. source law: participant-only WHERE on every outcome read, per-pair
//      advisory lock, and /api/profiles never reads date_outcomes (no ranking
//      consumption, no public serialization — collection only in this task)
//   i. ensureProfileRow concurrency law: concurrent first probes stay 200 and
//      share one row (the duplicate-key 500 found by the walkthrough rig)
//   j. first-report eligibility gate (shared wemmetEligible rule): a fresh
//      match (<7 days) and a one-sided conversation are refused 409 with zero
//      writes; an eligible match inserts; an EXISTING report keeps its 24h
//      edit path regardless of eligibility
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';
import { getTableName } from 'drizzle-orm';
import { pathToFileURL } from 'node:url';
import { rmSync } from 'node:fs';

const S = { user: { id: 'viewer', email: 'qa@example.test' }, match: null, outcomeRow: null, messageSenders: [], inserts: [], updates: [], lockCalls: 0 };
globalThis.__outcome = S;

const HOUR = 3600000, DAY = 24 * HOUR;
/* Default fixture is ELIGIBLE: match ≥7 days old with a message from each
   member — the state in which a first report may be created. j1/j2 flip the
   two ingredients to prove each half of the gate. */
const MATCH = { id: '11111111-1111-4111-8111-111111111111', userA: 'viewer', userB: '22222222-2222-4222-8222-222222222222', status: 'active', createdAt: new Date(Date.now() - 8 * DAY) };
const OTHERS = { id: '33333333-3333-4333-8333-333333333333', userA: '22222222-2222-4222-8222-222222222222', userB: '44444444-4444-4444-8444-444444444444', status: 'active', createdAt: new Date(Date.now() - 8 * DAY) };
S.messageSenders = [{ senderId: MATCH.userA }, { senderId: MATCH.userB }];

const selectQueue = () => ({
  from(table) {
    const q = this;
    q.table = getTableName(table); return q;
  },
  where() { return this; },
  for() { return this; },
  limit() { return this; },
  then(ok, bad) {
    const rows = this.table === 'matches' ? (S.match ? [S.match] : [])
      : this.table === 'messages' ? S.messageSenders
      : S.outcomeRow ? [S.outcomeRow] : [];
    return Promise.resolve(rows).then(ok, bad);
  },
});

const mocks = {
  '@/lib/app-auth': 'export async function getMember(){ return globalThis.__outcome.user }',
  '@/lib/request-guard': 'export function rejectCrossOrigin(){ return null }',
  '@/db': `export const db = {
    select() { const q = globalThis.__outcome.__selectQueue(); return q; },
    async transaction(fn) {
      const tx = {
        async execute() { globalThis.__outcome.lockCalls++; },
        select() { const q = globalThis.__outcome.__selectQueue(); return q; },
        insert() {
          let value;
          return { values(v) { value = v; return this; },
            async returning() {
              globalThis.__outcome.inserts.push(value);
              const row = { id: '55555555-5555-4555-8555-555555555555', matchId: value.matchId, reporterId: value.reporterId,
                met: true, wantAgain: value.wantAgain ?? null, reportedAt: new Date(), updatedAt: new Date() };
              globalThis.__outcome.outcomeRow = row;
              return [row];
            } };
        },
        update() {
          let patch;
          return { set(p) { patch = p; return this; },
            where() { return this; },
            async returning() {
              const row = { ...globalThis.__outcome.outcomeRow, ...patch, updatedAt: new Date() };
              globalThis.__outcome.outcomeRow = row;
              globalThis.__outcome.updates.push(patch);
              return [row];
            } };
        },
      };
      return await fn(tx);
    },
  }`,
};
S.__selectQueue = selectQueue;

const built = await build({
  stdin: { contents: `export * as outcome from './src/app/api/matches/outcome/route';`, resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, write: false, format: 'esm', platform: 'node',
  plugins: [{ name: 'fixture', setup(b) {
    b.onResolve({ filter: /^@\/(?:db|lib\/(?:app-auth|request-guard))$/ }, a => ({ path: a.path, namespace: 'fixture' }));
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, a => ({ contents: mocks[a.path], loader: 'js' }));
  } }] });
writeFileSync('scripts/prototype/.date-outcome.route.build.mjs', built.outputFiles[0].text);
const { outcome } = await import(pathToFileURL('scripts/prototype/.date-outcome.route.build.mjs').href);

let n = 0;
const check = async (name, fn) => { await fn(); console.log('ok ' + (++n) + ' - ' + name); };
process.on('exit', () => { for (const f of ['scripts/prototype/.date-outcome.route.build.mjs', 'scripts/prototype/.date-outcome.store.build.mjs']) { try { rmSync(f, { force: true }); } catch {} } });
const post = (body) => outcome.POST(new Request('http://local.test/api/matches/outcome', { method: 'POST', body: JSON.stringify(body) }));
const get = (q = '?match=' + MATCH.id) => outcome.GET(new Request('http://local.test/api/matches/outcome' + q));

await check('a1. anonymous GET is 401', async () => { S.user = null; try { assert.equal((await get()).status, 401); } finally { S.user = { id: 'viewer', email: 'qa@example.test' }; } });
await check('a2. anonymous POST is 401', async () => { S.user = null; try { assert.equal((await post({ match: MATCH.id })).status, 401); } finally { S.user = { id: 'viewer', email: 'qa@example.test' }; } });
await check('a3. source law: the match lookup is participant-only (userA or userB), so a stranger’s match id can only 404', async () => {
  const src = readFileSync('src/app/api/matches/outcome/route.ts', 'utf8');
  assert.ok(src.includes('eq(matches.userA, memberId)'), 'viewer must be matched against userA');
  assert.ok(src.includes('eq(matches.userB, memberId)'), 'viewer must be matched against userB');
});
await check('b1. malformed match id is 400', async () => assert.equal((await get('?match=not-a-uuid')).status, 400));
await check('b2. non-boolean wantAgain is 400', async () => { S.outcomeRow = null; S.inserts = []; const r = await post({ match: MATCH.id, wantAgain: 'maybe' }); assert.equal(r.status, 400); });
await check('c. a closed match refuses new reports (409)', async () => { S.match = { ...MATCH, status: 'ended' }; try { assert.equal((await post({ match: MATCH.id })).status, 409); } finally { S.match = MATCH; } });
await check('d. first report stores met=true privately; canEditUntil is exactly reportedAt+24h', async () => {
  S.outcomeRow = null; S.inserts = [];
  const r = await post({ match: MATCH.id });
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.equal(b.outcome.met, true);
  assert.equal(b.outcome.wantAgain, null);
  assert.equal(b.outcome.edited, false);
  assert.equal(new Date(b.outcome.canEditUntil).getTime() - new Date(b.outcome.reportedAt).getTime(), DAY);
  assert.equal(S.inserts.length, 1);
  assert.equal(S.inserts[0].met, true);
  assert.equal(S.lockCalls > 0, true, 'advisory lock must be taken');
});
await check('e. an edit inside the window changes only want_again and keeps reportedAt', async () => {
  S.outcomeRow = { id: '55555555-5555-4555-8555-555555555555', matchId: MATCH.id, reporterId: 'viewer', met: true, wantAgain: null, reportedAt: new Date(Date.now() - 2 * HOUR), updatedAt: new Date(Date.now() - 2 * HOUR) };
  S.updates = [];
  const r = await post({ match: MATCH.id, wantAgain: true });
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.equal(b.outcome.wantAgain, true);
  assert.equal(b.outcome.edited, true);
  assert.deepEqual(new Date(b.outcome.reportedAt).getTime(), S.outcomeRow.reportedAt.getTime(), 'reportedAt must never move');
  assert.equal(S.updates.length, 1);
  assert.deepEqual(Object.keys(S.updates[0]).sort(), ['updatedAt', 'wantAgain'], 'edits may touch want_again and updated_at only');
});
await check('f. an edit after the 24h window is 409 and never rewrites history', async () => {
  S.outcomeRow = { id: '55555555-5555-4555-8555-555555555555', matchId: MATCH.id, reporterId: 'viewer', met: true, wantAgain: true, reportedAt: new Date(Date.now() - DAY - HOUR), updatedAt: new Date(Date.now() - DAY - HOUR) };
  S.updates = [];
  const r = await post({ match: MATCH.id, wantAgain: false });
  assert.equal(r.status, 409);
  const b = await r.json();
  assert.ok(b.error.includes('no longer be changed'));
  assert.equal(S.updates.length, 0, 'expired edits must not touch the row');
});
await check('g1. GET returns the caller’s own outcome', async () => {
  const r = await get();
  const b = await r.json();
  assert.equal(b.outcome.wantAgain, true);
});
await check('g2. GET with no stored outcome returns outcome:null, never a fabricated row', async () => {
  S.outcomeRow = null;
  const b = await (await get()).json();
  assert.equal(b.outcome, null);
});
await check('h1. source law: every outcome read is reporter-scoped', async () => {
  const src = readFileSync('src/app/api/matches/outcome/route.ts', 'utf8');
  assert.ok(src.includes('eq(dateOutcomes.reporterId, member.id)'), 'GET and the transaction SELECT must scope to the caller');
  assert.ok(src.includes('pg_advisory_xact_lock'), 'per-pair advisory lock is required');
  assert.ok(src.includes('EDIT_WINDOW_MS'), 'the 24h window constant is application law');
});
await check('h2. source law: the deck never reads date_outcomes (no ranking consumption)', async () => {
  assert.ok(!readFileSync('src/app/api/profiles/route.ts', 'utf8').includes('date_outcomes'));
  assert.ok(!readFileSync('src/components/prototype/screens.tsx', 'utf8').includes('date_outcomes'));
  const chat = readFileSync('src/components/app/chat-view.tsx', 'utf8');
  assert.ok(chat.includes('/api/matches/outcome'), 'the chat surface is the only consumer');
});

// --- i. ensureProfileRow concurrency law ------------------------------------
const ORIG_SCHEMA = 'src/db/schema.ts';
const os = {
  user: { id: 'viewer', email: 'qa@example.test' }, row: null, upserts: 0, delay: 5,
};
S2: {
  globalThis.__ob = os;
  const obMocks = {
    '@/lib/supabase/server': 'export async function createSupabaseServerClient(){ return globalThis.__ob.supabase }',
  };
  // ensureProfileRow lives in onboarding-store; only the supabase adapter needs substituting.
  const obBuild = await build({
    stdin: { contents: `export * as store from './src/lib/onboarding-store';`, resolveDir: process.cwd(), loader: 'ts' },
    bundle: true, write: false, format: 'esm', platform: 'node', packages: 'external',
    plugins: [{ name: 'ob', setup(b) {
      b.onResolve({ filter: /^@\/lib\/supabase\/server$/ }, a => ({ path: a.path, namespace: 'ob' }));
      b.onLoad({ filter: /.*/, namespace: 'ob' }, a => ({ contents: obMocks[a.path], loader: 'js' }));
    } }] });
  writeFileSync('scripts/prototype/.date-outcome.store.build.mjs', obBuild.outputFiles[0].text);
  const { store } = await import(pathToFileURL('scripts/prototype/.date-outcome.store.build.mjs').href);
  const makeSupabase = () => ({ from(table) {
    assert.equal(table, 'user_profiles');
    return {
      select() { return this; },
      eq() { return this; },
      maybeSingle: async () => { await new Promise(r => setTimeout(r, os.delay)); return { data: os.row, error: null }; },
      upsert: async (patch, opts) => {
        os.upserts++;
        assert.deepEqual(opts, { onConflict: 'id', ignoreDuplicates: true }, 'the insert MUST be idempotent (the duplicate-key 500 fix)');
        await new Promise(r => setTimeout(r, os.delay));
        os.row = os.row ?? { ...patch };
        return { error: null };
      },
    };
  } });
  await check('i1. two concurrent first probes both succeed and share one row', async () => {
    os.row = null; os.upserts = 0;
    os.supabase = makeSupabase();
    const [a, b] = await Promise.all([store.ensureProfileRow('new-member', 'n@example.test'), store.ensureProfileRow('new-member', 'n@example.test')]);
    assert.equal(a.id, 'new-member');
    assert.equal(b.id, 'new-member');
    assert.ok(os.upserts >= 1, 'at least one insert must win the race');
  });
  await check('i2. an existing profile row never inserts at all', async () => {
    os.row = { id: 'existing', email: 'e@example.test' }; os.upserts = 0;
    os.supabase = makeSupabase();
    const row = await store.ensureProfileRow('existing', 'e@example.test');
    assert.equal(row.id, 'existing');
    assert.equal(os.upserts, 0);
  });
}

// onboarding-state route serves the fixed helper (mount-chain proof)
await check('i3. the state route actually calls the fixed ensureProfileRow', async () => {
  const src = readFileSync('src/app/api/onboarding/state/route.ts', 'utf8');
  assert.ok(src.includes('ensureProfileRow'), 'state route must initialize through the fixed helper');
});

// --- j. first-report eligibility gate (shared wemmetEligible rule) ---------
await check('j1. a FIRST report on a fresh match (<7 days) is refused 409 with zero writes', async () => {
  S.match = { ...MATCH, createdAt: new Date() };           // matched moments ago
  S.messageSenders = [{ senderId: MATCH.userA }, { senderId: MATCH.userB }];
  S.outcomeRow = null; S.inserts = []; S.updates = [];
  try {
    const r = await post({ match: MATCH.id });
    assert.equal(r.status, 409, 'fresh match must never accept a first report');
    const b = await r.json();
    assert.equal(b.code, 'not_eligible');
    assert.ok(b.error.includes('7 days'), 'the refusal must state the real rule');
    assert.equal(S.inserts.length, 0, 'no row may be created');
    assert.equal(S.updates.length, 0, 'no row may be updated');
  } finally {
    S.match = MATCH;
    S.messageSenders = [{ senderId: MATCH.userA }, { senderId: MATCH.userB }];
    S.inserts = []; S.updates = [];
  }
});
await check('j2. a FIRST report on a one-sided conversation (only one member ever spoke) is refused 409 with zero writes', async () => {
  S.match = { ...MATCH, createdAt: new Date(Date.now() - 8 * DAY) }; // old enough…
  S.messageSenders = [{ senderId: MATCH.userB }];                     // …but one-sided
  S.outcomeRow = null; S.inserts = []; S.updates = [];
  try {
    const r = await post({ match: MATCH.id });
    assert.equal(r.status, 409, 'one-sided conversation must never accept a first report');
    const b = await r.json();
    assert.equal(b.code, 'not_eligible');
    assert.equal(S.inserts.length, 0, 'no row may be created');
  } finally {
    S.match = MATCH;
    S.messageSenders = [{ senderId: MATCH.userA }, { senderId: MATCH.userB }];
    S.inserts = []; S.updates = [];
  }
});
await check('j3. a FIRST report on an eligible match (≥7 days + both members spoke) still inserts', async () => {
  S.match = { ...MATCH, createdAt: new Date(Date.now() - 8 * DAY) };
  S.messageSenders = [{ senderId: MATCH.userA }, { senderId: MATCH.userB }];
  S.outcomeRow = null; S.inserts = [];
  try {
    const r = await post({ match: MATCH.id });
    assert.equal(r.status, 200);
    assert.equal(S.inserts.length, 1, 'exactly one first report is stored');
    assert.equal(S.inserts[0].met, true);
  } finally {
    S.match = MATCH;
    S.inserts = [];
  }
});
await check('j4. an EXISTING report keeps its 24h edit path even if eligibility would now fail (fresh match + one-sided)', async () => {
  S.match = { ...MATCH, createdAt: new Date() };            // would fail the gate…
  S.messageSenders = [{ senderId: MATCH.userB }];           // …but the row already exists
  S.outcomeRow = { id: '55555555-5555-4555-8555-555555555555', matchId: MATCH.id, reporterId: 'viewer', met: true, wantAgain: null, reportedAt: new Date(Date.now() - 2 * HOUR), updatedAt: new Date(Date.now() - 2 * HOUR) };
  S.updates = [];
  try {
    const r = await post({ match: MATCH.id, wantAgain: true });
    assert.equal(r.status, 200, 'edits of an existing report must never be re-gated');
    const b = await r.json();
    assert.equal(b.outcome.wantAgain, true);
    assert.equal(b.outcome.edited, true);
    assert.equal(S.updates.length, 1);
  } finally {
    S.match = MATCH;
    S.messageSenders = [{ senderId: MATCH.userA }, { senderId: MATCH.userB }];
    S.outcomeRow = null; S.updates = [];
  }
});
await check('j5. source law: both gates import the ONE shared wemmetEligible helper; the outcome route hardcodes no rule', async () => {
  const outcomeSrc = readFileSync('src/app/api/matches/outcome/route.ts', 'utf8');
  const chatSrc = readFileSync('src/app/api/chat/messages/route.ts', 'utf8');
  assert.ok(outcomeSrc.includes('wemmetEligible('), 'outcome route must call the shared helper');
  assert.ok(chatSrc.includes('wemmetEligible('), 'thread route must call the shared helper');
  assert.ok(!/\d+\s*\*\s*24\s*\*\s*60\s*\*\s*60/.test(outcomeSrc), 'the outcome route must not hardcode an age threshold');
  assert.ok(readFileSync('src/lib/wemmet-eligibility.ts', 'utf8').includes('WEMMET_MIN_MATCH_AGE_MS'), 'the7-day rule lives only in the helper');
});

console.log(`PASS ${n} production date-outcome + concurrency checks with substituted adapters. No hosted RLS or SQL acceptance claim.`);
for (const f of ['scripts/prototype/.date-outcome.route.build.mjs', 'scripts/prototype/.date-outcome.store.build.mjs']) rmSync(f, { force: true });
delete globalThis.__outcome;
