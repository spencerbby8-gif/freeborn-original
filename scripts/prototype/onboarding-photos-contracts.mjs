// Onboarding photo data-preservation contracts — REAL local PostgreSQL (with
// the P0 profile_photos_storage_path_safe constraint applied) + a substituted
// Supabase client whose storage is an in-memory bucket. Encodes the CORRECT
// behaviour of applyStepPatch/savePhotos: previous photos survive every
// failure, nothing is deleted before replacements are stored and verified,
// storage_path never holds a URL, order/cover/ownership are preserved, and
// no orphan objects or duplicate rows remain. Transaction rolled back.
// Never accepts a hosted database URL.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";

const connectionString = process.env.E2E_DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:5432/app_db";
if (!["localhost", "127.0.0.1", "::1"].includes(new URL(connectionString).hostname)) throw Error("Disposable local database only");
const client = new pg.Client({ connectionString });
await client.connect();

const state = {
  db: drizzle(client),
  objects: new Map(), // storage_path -> bytes (the in-memory bucket)
  failUpload: false,
  failRemove: false,
  failInsertOnce: false, // profile_photos insert failure injection
};
globalThis.__photoTest = state;

/* --- substituted Supabase client: tables -> real PG, storage -> memory ---- */
function sqlIdent(name) {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw Error("bad identifier " + name);
  return `"${name}"`;
}
function builder(table) {
  const b = { op: null, cols: "*", values: null, filters: [], order: null, limitN: null };
  // Each statement runs in its own savepoint: a failing statement must behave
  // like an independent Supabase request (error returned, transaction usable)
  // instead of poisoning the outer test transaction.
  let spIndex = 0;
  const isolated = async (fn) => {
    const sp = `photo_fake_${++spIndex}`;
    await client.query(`savepoint ${sp}`);
    try {
      const result = await fn();
      await client.query(`release savepoint ${sp}`);
      return result;
    } catch (e) {
      await client.query(`rollback to savepoint ${sp}`);
      await client.query(`release savepoint ${sp}`);
      throw e;
    }
  };
  const run = async (maybe) => {
    try {
      if (b.op === "select") {
        const where = b.filters.length ? " where " + b.filters.map(([c], i) => `${sqlIdent(c)}=$${i + 1}`).join(" and ") : "";
        const ord = b.order ? ` order by ${sqlIdent(b.order.col)} ${b.order.ascending ? "asc" : "desc"}` : "";
        const lim = b.limitN != null ? ` limit ${Number(b.limitN)}` : "";
        const res = await isolated(() => client.query(`select ${b.cols === "*" ? "*" : b.cols} from ${sqlIdent(table)}${where}${ord}${lim}`, b.filters.map(([, v]) => v)));
        return maybe ? { data: res.rows[0] ?? null, error: null } : { data: res.rows, error: null };
      }
      if (b.op === "insert") {
        if (table === "profile_photos" && state.failInsertOnce) {
          state.failInsertOnce = false;
          return { error: { message: "injected profile_photos insert failure" } };
        }
        const cols = Object.keys(b.values);
        await isolated(() =>
          client.query(
            `insert into ${sqlIdent(table)} (${cols.map(sqlIdent).join(",")}) values (${cols.map((_, i) => `$${i + 1}`).join(",")})`,
            cols.map((c) => b.values[c])
          )
        );
        return { error: null };
      }
      if (b.op === "update") {
        const cols = Object.keys(b.values);
        const set = cols.map((c, i) => `${sqlIdent(c)}=$${i + 1}`).join(",");
        const where = b.filters.map(([c], i) => `${sqlIdent(c)}=$${cols.length + i + 1}`).join(" and ");
        await isolated(() => client.query(`update ${sqlIdent(table)} set ${set} where ${where}`, [...cols.map((c) => b.values[c]), ...b.filters.map(([, v]) => v)]));
        return { error: null };
      }
      if (b.op === "delete") {
        const where = b.filters.map(([c], i) => `${sqlIdent(c)}=$${i + 1}`).join(" and ");
        if (!where) throw Error("refusing unfiltered delete in test fake");
        await isolated(() => client.query(`delete from ${sqlIdent(table)} where ${where}`, b.filters.map(([, v]) => v)));
        return { error: null };
      }
      throw Error("fake builder: no op");
    } catch (e) {
      return maybe ? { data: null, error: { message: e.message } } : { error: { message: e.message } };
    }
  };
  return {
    select(cols = "*") { b.op = "select"; b.cols = cols; return this; },
    insert(values) { b.op = "insert"; b.values = values; return this; },
    update(values) { b.op = "update"; b.values = values; return this; },
    delete() { b.op = "delete"; return this; },
    eq(col, val) { b.filters.push([col, val]); return this; },
    order(col, opts = {}) { b.order = { col, ascending: opts.ascending !== false }; return this; },
    limit(n) { b.limitN = n; return this; },
    maybeSingle() { return run(true); },
    then(onFulfilled, onRejected) { return run(false).then(onFulfilled, onRejected); },
  };
}
const fake = {
  from: (table) => builder(table),
  storage: {
    from(bucket) {
      return {
        async upload(path, bytes) {
          if (state.failUpload) return { error: { message: "storage unavailable (injected)" } };
          state.objects.set(path, bytes);
          return { data: { path }, error: null };
        },
        async remove(paths) {
          if (state.failRemove) return { error: { message: "remove failed (injected)" } };
          for (const p of paths) state.objects.delete(p);
          return { data: [], error: null };
        },
        async list(folder) {
          const names = [...state.objects.keys()].filter((k) => k.startsWith(folder + "/")).map((k) => k.slice(folder.length + 1));
          return { data: names.map((name) => ({ name })), error: null };
        },
        getPublicUrl(path) {
          return { data: { publicUrl: `https://fixture.supabase.co/storage/v1/object/public/${bucket}/${path}` } };
        },
      };
    },
  },
};

/* --- bundle the real onboarding store with adapters ------------------------ */
const replacements = {
  "@/db": "export const db=globalThis.__photoTest.db",
  "@/lib/supabase/server": "export async function createSupabaseServerClient(){return globalThis.__photoTest.fake}",
};
const bundle = await build({
  stdin: {
    contents: `export * as store from './src/lib/onboarding-store';export * as schema from './src/db/schema';`,
    resolveDir: process.cwd(),
    loader: "ts",
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
  packages: "external",
  plugins: [
    {
      name: "photo-test-adapters",
      setup(b) {
        b.onResolve({ filter: /^@\/(db|lib\/supabase\/server)$/ }, (a) => ({ path: a.path, namespace: "fixture" }));
        b.onLoad({ filter: /.*/, namespace: "fixture" }, (a) => ({ contents: replacements[a.path], loader: "js" }));
      },
    },
  ],
});
const { writeFile } = await import("node:fs/promises");
const modulePath = new URL("./.onboarding-photos.build.mjs", import.meta.url);
await writeFile(modulePath, bundle.outputFiles[0].text);
const M = await import(modulePath.href + "?" + Date.now());

const me = randomUUID();
let n = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`PASS ${++n} ${name}`);
  } catch (e) {
    console.error(`FAIL ${++n} ${name}\n  ${e.message}`);
    process.exitCode = 1;
  }
};
const rows = async () => (await client.query("select id, storage_path, position, is_primary from profile_photos where user_id=$1 order by position, storage_path", [me])).rows;
const objects = () => new Set([...state.objects.keys()]);
const PNG = "data:image/png;base64," + Buffer.from("89504e470d0a1a0a0000000d49484452").toString("base64");
const draftPhoto = (id, src, isCover = false) => ({ id, src, isCover });
const publicUrlOf = (path) => `https://fixture.supabase.co/storage/v1/object/public/profile-photos/${path}`;

try {
  await client.query("begin");
  // The P0 constraint is the deployed intent (supabase/migrations/20261101202155)
  // and is present on staging; the local drizzle baseline lacks it, so apply it
  // for this transaction — the defect must reproduce under the real rule.
  const hasConstraint = (await client.query("select 1 from pg_constraint where conrelid='public.profile_photos'::regclass and conname='profile_photos_storage_path_safe'")).rows.length;
  if (!hasConstraint) {
    await client.query(`alter table public.profile_photos add constraint profile_photos_storage_path_safe check (
      length(storage_path) <= 512
      and storage_path !~* '^[a-z][a-z0-9+.-]*:'
      and storage_path not like '//%'
      and storage_path not like '%\\%'
    )`);
  }
  // Fault injection for hard database failures: while the GUC is set, every
  // profile_photos INSERT raises — including the drizzle mirror path — so the
  // test can prove a fully-failed save rolls back and surfaces an error.
  await client.query("drop trigger if exists photo_test_block on public.profile_photos");
  await client.query("drop function if exists public.photo_test_block_fn");
  await client.query(`
    create function public.photo_test_block_fn() returns trigger language plpgsql as $fn$
    begin
      if current_setting('photo_test.block_inserts', true) = 'on' then
        raise exception 'injected profile_photos insert failure';
      end if;
      return new;
    end;
    $fn$`);
  await client.query(
    "create trigger photo_test_block before insert on public.profile_photos for each row execute function public.photo_test_block_fn()"
  );
  await client.query("insert into accounts(id,email) values($1,$2)", [me, me + "@fixture.test"]);
  await client.query("insert into user_profiles(id,email,display_name,birth_date,gender,profile_status,onboarding_stage,onboarding_step,discoverable) values($1,$2,'Photo','1998-01-02','woman','active','profile_setup','photos',false)", [me, me + "@fixture.test"]);

  // Seed three storage-backed photos exactly as production rows + the draft
  // shape photosForUser produces (row ids + public URLs).
  const seed = [
    { path: `${me}/row-a.jpg`, pos: 0, cover: true },
    { path: `${me}/row-b.jpg`, pos: 1, cover: false },
    { path: `${me}/row-c.jpg`, pos: 2, cover: false },
  ];
  for (const s of seed) {
    state.objects.set(s.path, Buffer.from("seed"));
    await client.query("insert into profile_photos(user_id,storage_path,position,is_primary) values($1,$2,$3,$4)", [me, s.path, s.pos, s.cover]);
  }
  const seedRows = await rows();
  const seedObjects = objects();
  const baseDraft = async () => (await M.store.photosForUser(fake, me)).map((p) => draftPhoto(p.id, p.src, p.isCover));
  const seedDraft = () => seedRows.map((r) => draftPhoto(r.id, publicUrlOf(r.storage_path), r.is_primary));
  // Each save runs in its own savepoint: a drizzle-level failure (the mirror
  // path) aborts the surrounding statement, and rollback-to-savepoint is what
  // keeps one case's fault from poisoning every later case.
  let caseSpIndex = 0;
  const savePhotosPatch = async (photos) => {
    const sp = `photo_case_${++caseSpIndex}`;
    await client.query(`savepoint ${sp}`);
    try {
      const result = await M.store.applyStepPatch(me, me + "@fixture.test", "photos", { photos }, fake);
      await client.query(`release savepoint ${sp}`);
      return result;
    } catch (e) {
      await client.query(`rollback to savepoint ${sp}`);
      await client.query(`release savepoint ${sp}`);
      throw e;
    }
  };
  /** Put the member back to the exact seeded state (rows + objects). */
  const restoreSeed = async () => {
    await client.query("delete from profile_photos where user_id=$1", [me]);
    for (const key of [...state.objects.keys()]) if (!seedObjects.has(key)) state.objects.delete(key);
    for (const key of seedObjects) if (!state.objects.has(key)) state.objects.set(key, Buffer.from("seed"));
    for (const r of seedRows) {
      await client.query("insert into profile_photos(id,user_id,storage_path,position,is_primary) values($1,$2,$3,$4,$5)", [
        r.id,
        me,
        r.storage_path,
        r.position,
        r.is_primary,
      ]);
    }
  };
  const assertIntact = async (label) => {
    const r = await rows();
    assert.deepEqual(r.map((x) => x.id), seedRows.map((x) => x.id), `${label}: row ids changed\n  now: ${JSON.stringify(r)}`);
    assert.deepEqual(r.map((x) => x.storage_path), seedRows.map((x) => x.storage_path), `${label}: storage paths changed`);
    assert.deepEqual(r.map((x) => [x.position, x.is_primary]), seedRows.map((x) => [x.position, x.is_primary]), `${label}: order/cover changed`);
    assert.deepEqual([...objects()].sort(), [...seedObjects].sort(), `${label}: storage objects changed`);
  };

  await check("Re-entering the photos step unchanged preserves every row and object", async () => {
    await savePhotosPatch(await baseDraft());
    await assertIntact("unchanged re-save");
  });
  await check("storage_path never holds a full public URL after a save", async () => {
    const r = await rows();
    assert(r.length > 0, "no rows");
    for (const row of r) assert(!/^https?:/i.test(row.storage_path), `URL stored: ${row.storage_path}`);
  });
  await check("Saving the same draft twice is idempotent (no duplicate rows)", async () => {
    await savePhotosPatch(await baseDraft());
    await savePhotosPatch(await baseDraft());
    const r = await rows();
    assert.equal(r.length, 3, `expected 3 rows, got ${r.length}`);
    assert.equal(new Set(r.map((x) => x.storage_path)).size, 3, "duplicate storage paths");
    await assertIntact("double save");
  });

  let reordered;
  await check("Reordering updates positions and keeps row ids stable", async () => {
    const draft = await baseDraft();
    reordered = [draft[2], draft[1], draft[0]];
    await savePhotosPatch(reordered);
    const r = await rows();
    assert.deepEqual(r.map((x) => x.id), [seedRows[2].id, seedRows[1].id, seedRows[0].id], "ids/order after reorder");
    assert.deepEqual(r.map((x) => x.position), [0, 1, 2], "positions re-packed");
    assert.deepEqual([...objects()].sort(), [...seedObjects].sort(), "objects untouched by reorder");
    await restoreSeed();
    await assertIntact("post-reorder restore");
  });

  await check("Changing the cover moves exactly one is_primary flag", async () => {
    const draft = await baseDraft(); // back to original order, cover on last
    const withNewCover = draft.map((p, i) => ({ ...p, isCover: i === 2 }));
    await savePhotosPatch(withNewCover);
    const r = await rows();
    assert.deepEqual(r.map((x) => [x.storage_path, x.is_primary]), [
      [`${me}/row-a.jpg`, false],
      [`${me}/row-b.jpg`, false],
      [`${me}/row-c.jpg`, true],
    ], "cover flags");
    // restore seed state for later checks
    await restoreSeed();
    await assertIntact("cover restore");
  });

  await check("Replacing photos stores the new one first; removed objects go only after success", async () => {
    const draft = await baseDraft();
    const newId = "client-new-1";
    const replacement = [draft[0], draft[1], draftPhoto(newId, PNG, false)]; // C replaced by a data URL
    await savePhotosPatch(replacement);
    const r = await rows();
    assert.equal(r.length, 3, `expected 3 rows, got ${r.length}`);
    assert(r.some((x) => x.storage_path === `${me}/row-a.jpg`) && r.some((x) => x.storage_path === `${me}/row-b.jpg`), "kept rows missing");
    assert(r.some((x) => x.storage_path === `${me}/${newId}.png`), "new upload row missing: " + JSON.stringify(r));
    assert(!r.some((x) => x.storage_path.includes("row-c")), "removed row still present");
    assert(!objects().has(`${me}/row-c.jpg`), "removed object still present");
    assert(objects().has(`${me}/${newId}.png`), "new object missing");
    // restore full seed set for failure tests
    await restoreSeed();
    await assertIntact("post-replace restore");
  });

  const mirrorRowIds = async () =>
    (await client.query("select id from profile_photos where user_id=$1 and storage_path like '/api/chat/media/%'", [me])).rows.map((r) => r.id);
  const dropMirrorRows = async () => {
    await client.query("delete from profile_photos where user_id=$1 and storage_path like '/api/chat/media/%'", [me]);
  };

  await check("A storage upload failure falls back to the Postgres mirror without touching previous photos", async () => {
    state.failUpload = true;
    const draft = await baseDraft();
    const withNew = [...draft, draftPhoto("client-fail-up", PNG, false)];
    await savePhotosPatch(withNew); // mirror stores it — a success, not a loss
    state.failUpload = false;
    const r = await rows();
    for (const seed of seedRows) {
      const kept = r.find((x) => x.id === seed.id);
      assert(kept, `seed row ${seed.id} lost after upload failure`);
      assert.equal(kept.storage_path, seed.storage_path);
      assert.equal(kept.position, seed.position);
    }
    const mirrors = await mirrorRowIds();
    assert.equal(mirrors.length, 1, "mirrored photo row missing");
    assert(!objects().has(`${me}/client-fail-up.png`), "no bucket object should exist for the failed upload");
    await dropMirrorRows();
    await assertIntact("after upload failure fallback");
  });

  await check("A bucket-row insert failure falls back to the mirror without touching previous photos", async () => {
    const draft = await baseDraft();
    const withNew = [...draft, draftPhoto("client-fail-db", PNG, false)];
    state.failInsertOnce = true;
    await savePhotosPatch(withNew);
    const r = await rows();
    for (const seed of seedRows) assert(r.some((x) => x.id === seed.id), "seed row lost after insert failure");
    assert.equal((await mirrorRowIds()).length, 1, "mirrored photo row missing");
    assert(!objects().has(`${me}/client-fail-db.png`), "failed row's object must be cleaned up");
    await dropMirrorRows();
    await assertIntact("after insert failure fallback");
  });

  await check("When storage and the mirror both fail, the save errors, rolls back, and leaves no orphan", async () => {
    const draft = await baseDraft();
    const failing = [...draft, draftPhoto("client-hard-fail", PNG, false)];
    await client.query("set local photo_test.block_inserts = 'on'");
    let rejected = false;
    let caught = null;
    try {
      await savePhotosPatch(failing);
    } catch (e) {
      rejected = true;
      caught = e;
    } finally {
      await client.query("set local photo_test.block_inserts = ''");
    }
    assert(rejected, "expected a genuine error when nothing could store the photo");
    assert(
      /injected profile_photos insert failure|could not be stored|Failed query/i.test(String(caught && caught.message)),
      `unexpected error: ${caught && caught.message}`
    );
    await assertIntact("after hard failure");
    assert(!objects().has(`${me}/client-hard-fail.png`), "orphaned upload left behind after rollback");
  });

  await check("An unsupported source fails the save without touching existing photos", async () => {
    const draft = await baseDraft();
    const failing = [draft[0], draft[1], draftPhoto("client-bad", "ftp://not-an-image")];
    await assert.rejects(() => savePhotosPatch(failing));
    await assertIntact("after unsupported source");
  });

  await check("An unmatched public URL fails the save instead of storing the URL", async () => {
    const draft = await baseDraft();
    const failing = [draft[0], draft[1], draftPhoto("client-ext", "https://evil.example.test/x.jpg")];
    await assert.rejects(() => savePhotosPatch(failing));
    await assertIntact("after unmatched url");
    const r = await rows();
    assert(r.every((x) => !/^https?:/i.test(x.storage_path)), "URL leaked into storage_path");
  });

  await check("Deleting one photo removes only its row and object and re-packs positions", async () => {
    const draft = await baseDraft();
    await savePhotosPatch([draft[0], draft[1]]);
    const r = await rows();
    assert.equal(r.length, 2);
    assert.deepEqual(r.map((x) => x.storage_path), [`${me}/row-a.jpg`, `${me}/row-b.jpg`]);
    assert.deepEqual(r.map((x) => x.position), [0, 1]);
    assert(!objects().has(`${me}/row-c.jpg`), "deleted object remains");
    // restore
    await restoreSeed();
    await assertIntact("post-delete restore");
  });

  await check("A failed photos save does not advance the onboarding step", async () => {
    await client.query("update user_profiles set onboarding_step='photos' where id=$1", [me]);
    const draft = await baseDraft();
    const failing = [draft[0], draft[1], draftPhoto("client-advance", "ftp://nope")];
    await assert.rejects(() => savePhotosPatch(failing));
    const step = (await client.query("select onboarding_step from user_profiles where id=$1", [me])).rows[0].onboarding_step;
    assert.equal(step, "photos", `step advanced to ${step} despite failed save`);
    await assertIntact("after failed save step check");
  });

  await check("Final state: no orphan objects and no duplicate rows", async () => {
    const r = await rows();
    assert.equal(r.length, 3);
    assert.equal(new Set(r.map((x) => x.storage_path)).size, 3, "duplicate rows");
    const bucketRows = r.map((x) => x.storage_path).filter((p) => !p.startsWith("/"));
    for (const p of bucketRows) assert(objects().has(p), `row without object: ${p}`);
    for (const o of objects()) assert(bucketRows.includes(o), `object without row: ${o}`);
  });
} finally {
  await client.query("rollback").catch(() => {});
  await client.end();
  await import("node:fs/promises").then((fs) => fs.unlink(modulePath).catch(() => {}));
}
console.log(process.exitCode ? "ONBOARDING-PHOTO-CONTRACTS: FAILED" : `ONBOARDING-PHOTO-CONTRACTS: ALL PASS (${n})`);
