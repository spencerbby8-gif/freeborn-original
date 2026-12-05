// Task A.6 — comment-to-like contracts: REAL /api/likes handlers + disposable
// LOCAL PostgreSQL. Auth adapter substituted; transaction is a savepoint inside
// an outer rollback (same pattern as member-runtime-regressions.mjs). Never
// accepts a hosted database URL; never touches live member data.
//
// Law under test (approved plan §2):
//  * a FRESH initiating like REQUIRES a note anchored to photo/prompt/bio —
//    refused in-transaction with 400 needsComment (no scripted bypass);
//  * responding likes (like-back / already-matched re-like) stay one-tap;
//  * pass never carries a note; a comment-less re-like CLEARS a stale note;
//  * length 1..280 after trim; photo anchors range-checked against the
//    recipient's ACTUAL displayed photo count and resolved at READ time;
//  * notes are pair-private: only the pair's own GET ever carries them.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { build } from 'esbuild';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';

const connectionString = process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5432/app_db';
if (!['localhost', '127.0.0.1', '::1'].includes(new URL(connectionString).hostname))
  throw Error('Disposable local database only');
const client = new pg.Client({ connectionString });
await client.connect();
const state = { db: drizzle(client), user: null };
globalThis.__likesNote = state;
let transactionIndex = 0;
state.db.transaction = async fn => {
  const savepoint = `likes_note_${++transactionIndex}`;
  await client.query(`savepoint ${savepoint}`);
  try {
    const result = await fn(state.db);
    await client.query(`release savepoint ${savepoint}`);
    return result;
  } catch (e) {
    await client.query(`rollback to savepoint ${savepoint}`);
    await client.query(`release savepoint ${savepoint}`);
    throw e;
  }
};
const replacements = {
  '@/db': 'export const db=globalThis.__likesNote.db',
  '@/lib/app-auth': 'export async function getMember(){return globalThis.__likesNote.user} export async function getLocalProfile(id){return globalThis.__likesNote.lookup(id)}',
};
const bundle = await build({
  stdin: {
    contents: `export * as likes from './src/app/api/likes/route';export * as schema from './src/db/schema';export * from './src/lib/member-api-errors';`,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  packages: 'external',
  plugins: [{
    name: 'likes-note-adapters',
    setup(b) {
      b.onResolve({ filter: /^@\/(?:db|lib\/app-auth)$/ }, a => ({ path: a.path, namespace: 'fixture' }));
      b.onLoad({ filter: /.*/, namespace: 'fixture' }, a => ({ contents: replacements[a.path], loader: 'js' }));
    },
  }],
});
const { writeFile } = await import('node:fs/promises');
const modulePath = new URL('./.likes-note.build.mjs', import.meta.url);
await writeFile(modulePath, bundle.outputFiles[0].text);
process.on('exit', () => rmSync(modulePath, { force: true }));
const R = await import(modulePath.href + '?' + Date.now());

const me = randomUUID(), other = randomUUID(), stranger = randomUUID();
let n = 0;
const req = (path, body) => new Request('http://local.test' + path, {
  method: body === undefined ? 'GET' : 'POST',
  ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
});
const check = async (name, fn) => { await fn(); console.log(`PASS ${++n} ${name}`); };
const swipeRow = async () => (await client.query('select * from user_swipes where liker_id=$1 and liked_id=$2', [me, other])).rows[0] ?? null;

try {
  await client.query('begin');
  for (const [id, name] of [[me, 'Sender'], [other, 'Recipient'], [stranger, 'Stranger']]) {
    await client.query('insert into accounts(id,email) values($1,$2)', [id, id + '@fixture.test']);
    await client.query("insert into user_profiles(id,email,display_name,birth_date,gender,profile_status,onboarding_stage,discoverable,bio,prompt_answers) values($1,$2,$3,'1998-01-02','woman','active','ready',true,$4,$5)",
      [id, id + '@fixture.test', name, 'Honest bio for anchors.', JSON.stringify([{ prompt: 'What matters most?', answer: 'Kindness and long walks.' }])]);
  }
  // Recipient displays two photos (primary first, then position order).
  await client.query("insert into profile_photos(user_id,storage_path,position,is_primary) values($1,'/api/chat/media/likes-note-fixture-0',0,true)", [other]);
  await client.query("insert into profile_photos(user_id,storage_path,position,is_primary) values($1,'/api/chat/media/likes-note-fixture-1',1,false)", [other]);
  state.lookup = async id => (await state.db.select().from(R.schema.userProfiles).where(eq(R.schema.userProfiles.id, id)).limit(1))[0] ?? null;

  await check('Anonymous reads and writes are refused (401 both ways)', async () => {
    state.user = null;
    assert.equal((await R.likes.GET(req('/api/likes'))).status, 401);
    assert.equal((await R.likes.POST(req('/api/likes', { profileId: other, choice: 'like', note: 'hi', noteKind: 'bio' }))).status, 401);
    state.user = { id: me, email: me + '@fixture.test' };
  });

  await check('Malformed profile id is a 400 before any note law runs', async () => {
    const r = await R.likes.POST(req('/api/likes', { profileId: 'not-a-uuid', choice: 'like', note: 'hi', noteKind: 'bio' }));
    assert.equal(r.status, 400);
  });

  await check('A pass never carries a note (400, nothing written)', async () => {
    const r = await R.likes.POST(req('/api/likes', { profileId: other, choice: 'pass', note: 'why', noteKind: 'bio' }));
    assert.equal(r.status, 400);
    assert.equal(await swipeRow(), null);
  });

  await check('A FRESH like without a note is refused with needsComment — the API cannot be bypassed', async () => {
    const r = await R.likes.POST(req('/api/likes', { profileId: other, choice: 'like' }));
    assert.equal(r.status, 400);
    const body = await r.json();
    assert.equal(body.needsComment, true);
    assert.match(body.error, /Add a short note/);
    assert.equal(await swipeRow(), null);
  });

  await check('A whitespace-only note is refused as needsComment (trim law)', async () => {
    const r = await R.likes.POST(req('/api/likes', { profileId: other, choice: 'like', note: '   ', noteKind: 'prompt' }));
    assert.equal(r.status, 400);
    assert.equal((await r.json()).needsComment, true);
  });

  await check('A 281-char note is refused; a 280-char prompt-anchored like persists exactly', async () => {
    const long = await R.likes.POST(req('/api/likes', { profileId: other, choice: 'like', note: 'x'.repeat(281), noteKind: 'prompt' }));
    assert.equal(long.status, 400);
    assert.match((await long.json()).error, /within 280/);
    const ok = await R.likes.POST(req('/api/likes', { profileId: other, choice: 'like', note: 'y'.repeat(280), noteKind: 'prompt' }));
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).matched, false);
    const row = await swipeRow();
    assert.equal(row.note.length, 280);
    assert.equal(row.note_kind, 'prompt');
    assert.equal(row.note_photo_index, null);
  });

  await check('A non-photo kind cannot smuggle a photo index (400)', async () => {
    const r = await R.likes.POST(req('/api/likes', { profileId: other, choice: 'superlike', note: 'nice', noteKind: 'bio', notePhotoIndex: 0 }));
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /Only a photo note/);
  });

  await check('Photo anchors are range-checked against the recipient\u2019s ACTUAL displayed photos', async () => {
    const bad = await R.likes.POST(req('/api/likes', { profileId: other, choice: 'like', note: 'which photo?', noteKind: 'photo', notePhotoIndex: 2 }));
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /isn't on their profile/);
    const ok = await R.likes.POST(req('/api/likes', { profileId: other, choice: 'like', note: 'Second photo is lovely.', noteKind: 'photo', notePhotoIndex: 1 }));
    assert.equal(ok.status, 200);
    const row = await swipeRow();
    assert.equal(row.note_kind, 'photo');
    assert.equal(row.note_photo_index, 1);
  });

  await check('Recipient GET shows the note, kind, index and the RESOLVED anchored photo', async () => {
    state.user = { id: other, email: other + '@fixture.test' };
    const r = await R.likes.GET(req('/api/likes'));
    assert.equal(r.status, 200);
    const incoming = (await r.json()).likedYou.find(x => x.id === me);
    assert.equal(incoming.note, 'Second photo is lovely.');
    assert.equal(incoming.noteKind, 'photo');
    assert.equal(incoming.notePhotoIndex, 1);
    assert.equal(typeof incoming.notePhoto, 'string');
    assert.ok(incoming.notePhoto.length > 0);
  });

  await check('Read-time honesty: deleting the anchored photo keeps the note, resolves no stale URL', async () => {
    await client.query("delete from profile_photos where user_id=$1 and position=1", [other]);
    const r = await R.likes.GET(req('/api/likes'));
    const incoming = (await r.json()).likedYou.find(x => x.id === me);
    assert.equal(incoming.note, 'Second photo is lovely.');
    assert.equal(incoming.notePhoto, null);
    state.user = { id: me, email: me + '@fixture.test' };
  });

  await check('Sender GET sees their own note on the sent like', async () => {
    const r = await R.likes.GET(req('/api/likes'));
    const mine = (await r.json()).liked.find(x => x.id === other);
    assert.equal(mine.note, 'Second photo is lovely.');
    assert.equal(mine.noteKind, 'photo');
  });

  await check('Undo removes a noted like entirely (row + note gone, nothing partial)', async () => {
    const r = await R.likes.POST(req('/api/likes', { action: 'undo' }));
    assert.equal(r.status, 200);
    assert.equal((await r.json()).undone, other);
    assert.equal(await swipeRow(), null);
    const again = await R.likes.POST(req('/api/likes', { profileId: other, choice: 'like', note: 'Back again for you.', noteKind: 'prompt' }));
    assert.equal(again.status, 200);
  });

  await check('Stranger\u2019s GET carries no trace of the pair\u2019s notes (pair privacy)', async () => {
    state.user = { id: stranger, email: stranger + '@fixture.test' };
    const r = await R.likes.GET(req('/api/likes'));
    const body = await r.json();
    for (const list of [body.liked, body.likedYou]) {
      for (const entry of list) {
        assert.ok(entry.id !== me && entry.id !== other || (entry.note == null && entry.noteKind == null));
        assert.ok(!JSON.stringify(entry).includes('Back again for you.'));
      }
    }
    state.user = { id: other, email: other + '@fixture.test' };
  });

  await check('Like-back stays ONE-TAP (no note required) and the sender\u2019s note row is untouched', async () => {
    const before = await swipeRow();
    const r = await R.likes.POST(req('/api/likes', { profileId: me, choice: 'like' }));
    assert.equal(r.status, 200);
    assert.equal((await r.json()).matched, true);
    const after = await swipeRow();
    assert.equal(after.note, before.note);
    assert.equal(after.note_kind, before.note_kind);
    const matches = await client.query("select id,status from matches where (user_a=$1 and user_b=$2) or (user_a=$2 and user_b=$1)", [me, other]);
    assert.equal(matches.rows.length, 1);
    assert.equal(matches.rows[0].status, 'active');
  });

  await check('A comment-less re-like once matched is allowed AND clears the stale note', async () => {
    state.user = { id: me, email: me + '@fixture.test' };
    const r = await R.likes.POST(req('/api/likes', { profileId: other, choice: 'like' }));
    assert.equal(r.status, 200);
    assert.equal((await r.json()).matched, true);
    const row = await swipeRow();
    assert.equal(row.note, null);
    assert.equal(row.note_kind, null);
    assert.equal(row.note_photo_index, null);
  });

  await check('Blocked either way: the pair\u2019s noted rows vanish from both GETs', async () => {
    await client.query('insert into blocked_users(blocker_id,blocked_id) values($1,$2)', [me, other]);
    for (const viewer of [me, other]) {
      state.user = { id: viewer, email: viewer + '@fixture.test' };
      const body = await (await R.likes.GET(req('/api/likes'))).json();
      for (const list of [body.liked, body.likedYou]) assert.ok(!list.some(x => x.id === (viewer === me ? other : me)));
    }
    state.user = { id: me, email: me + '@fixture.test' };
  });

  await check('Fresh SUPERLIKE without a note is refused with needsComment (the spark follows the same law)', async () => {
    const r = await R.likes.POST(req('/api/likes', { profileId: stranger, choice: 'superlike' }));
    assert.equal(r.status, 400);
    assert.equal((await r.json()).needsComment, true);
    assert.equal((await client.query('select * from user_swipes where liker_id=$1 and liked_id=$2', [me, stranger])).rows.length, 0);
  });

  await check('Fresh SUPERLIKE with a note persists with action=superlike', async () => {
    const r = await R.likes.POST(req('/api/likes', { profileId: stranger, choice: 'superlike', note: 'That honest bio — tell me more.', noteKind: 'bio' }));
    assert.equal(r.status, 200);
    const row = (await client.query('select action,note,note_kind from user_swipes where liker_id=$1 and liked_id=$2', [me, stranger])).rows[0];
    assert.equal(row.action, 'superlike');
    assert.equal(row.note, 'That honest bio — tell me more.');
    assert.equal(row.note_kind, 'bio');
  });

  console.log(`LIKES-NOTE CONTRACTS: PASS ${n}/${n}`);
} catch (e) {
  console.error(`LIKES-NOTE CONTRACTS: FAIL at check ${n + 1}:`, e && e.message ? e.message : e);
  process.exitCode = 1;
} finally {
  try { await client.query('rollback'); } catch { /* outer rollback */ }
  await client.end();
}
