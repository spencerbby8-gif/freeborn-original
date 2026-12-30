/**
 * QA BRANCH ONLY - never merge to main. Applies the suspension migrations to the
 * ISOLATED PREVIEW database from inside its own Preview build, which is the only
 * place that database's credential is readable. Refuses anything else.
 */
import { readFileSync } from "node:fs";
import pg from "pg";

const PREVIEW = "tqiyuqbyypidwvaawrgj";
const url = process.env.SUPABASE_TRANSACTION_POOLER ?? "";
if (process.env.VERCEL_ENV !== "preview" || process.env.SUPABASE_REF !== PREVIEW || !url.includes(PREVIEW) || url.includes("ihwtpwlszegrjgakqsxx")) {
  throw new Error("preview-db-apply: refusing to run outside the isolated Preview project");
}
const u = new URL(url);
u.search = "";
const db = new pg.Client({ connectionString: u.toString(), ssl: { rejectUnauthorized: false } });
await db.connect();
const state = async (label) => {
  const { rows } = await db.query(`select
    (select count(*)::int from public.suspensions) as suspensions,
    (select count(*)::int from public.suspensions where active) as active,
    (select public from storage.buckets where id='profile-photos') as photos_bucket_public,
    (select count(*)::int from storage.objects) as storage_objects,
    (select count(*)::int from auth.users) as auth_users,
    to_regclass('public.member_exclusions') is not null as enforcement_installed,
    (select count(*)::int from pg_policies where policyname='freeborn_not_suspended') as restrictive_policies`);
  console.log(`PREVIEW-DB ${label} ${JSON.stringify(rows[0])}`);
};
await state("before");
for (const file of ["20261231000000_suspension_identity_enforcement.sql", "20261231000100_private_profile_photos.sql"]) {
  await db.query("begin");
  try {
    await db.query(readFileSync(`supabase/migrations/${file}`, "utf8"));
    await db.query("commit");
    console.log(`PREVIEW-DB applied ${file}`);
  } catch (error) {
    await db.query("rollback");
    console.log(`PREVIEW-DB FAILED ${file}: ${error.message}`);
    throw error;
  }
}
await state("after");

// Preview cleanup support, only while the branch-scoped variables are present.
await db.query("drop policy if exists qa_orphan_cleanup_select on storage.objects");
await db.query("drop policy if exists qa_orphan_cleanup_delete on storage.objects");
const pw = process.env.QA_CLEANUP_PASSWORD, cleaner = process.env.QA_CLEANER;
const census = await db.query(`select split_part(email,'@',2) domain, count(*)::int n from auth.users group by 1`);
console.log(`PREVIEW-DB users-by-domain ${JSON.stringify(census.rows)}`);
if (pw && cleaner && /^[A-Za-z0-9!_-]+$/.test(pw) && /^qa-cleaner-[a-f0-9]+@example\.com$/.test(cleaner)) {
  const r = await db.query("update auth.users set encrypted_password = extensions.crypt($1, extensions.gen_salt('bf')) where email like '%@example.com'", [pw]);
  const emails = await db.query("select email from auth.users where email like '%@example.com'");
  console.log(`PREVIEW-DB cleanup-enabled ${r.rowCount} ${JSON.stringify(emails.rows.map((x) => x.email))}`);
  // storage.objects names start "<owner uuid>/". The helper avoids granting auth.users to members.
  await db.query(`create or replace function freeborn_private.qa_is_orphan(p_name text) returns boolean language sql stable security definer set search_path = pg_catalog, public as $$
    select not exists (select 1 from auth.users u where u.id::text = split_part(p_name,'/',1)) $$`);
  await db.query("grant execute on function freeborn_private.qa_is_orphan(text) to authenticated");
  for (const [name, verb] of [["qa_orphan_cleanup_select", "select"], ["qa_orphan_cleanup_delete", "delete"]]) {
    await db.query(`create policy ${name} on storage.objects for ${verb} to authenticated using ((auth.jwt()->>'email') = '${cleaner}' and freeborn_private.qa_is_orphan(name))`);
  }
} else {
  await db.query("drop function if exists freeborn_private.qa_is_orphan(text)");
}
const left = await db.query(`select bucket_id, count(*)::int n, count(*) filter (where not exists (select 1 from auth.users u where u.id::text = split_part(name,'/',1)))::int orphaned from storage.objects group by 1`);
const jobs = await db.query(`select status, count(*)::int n from public.storage_cleanup_jobs group by 1`);
console.log(`PREVIEW-DB objects ${JSON.stringify(left.rows)} cleanup-jobs ${JSON.stringify(jobs.rows)}`);
await db.end();
