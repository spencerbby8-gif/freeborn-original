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
// ---- Read-only inspection. Probes run inside a transaction that is always rolled back. ----
const q = async (sql, args) => (await db.query(sql, args)).rows;
const log = (label, value) => console.log(`PREVIEW-DB inspect:${label} ${JSON.stringify(value)}`);
log("columns", (await q(`select table_name t, string_agg(column_name, ',' order by ordinal_position) c from information_schema.columns
  where table_schema='public' and table_name in ('suspensions','suspension_events') group by 1 order by 1`)));
log("triggers", await q(`select tgrelid::regclass::text t, string_agg(tgname, ',' order by tgname) n from pg_trigger
  where not tgisinternal and tgrelid in ('public.suspensions'::regclass,'public.suspension_events'::regclass) group by 1 order by 1`));
log("identity", (await q(`select count(*)::int total, count(*) filter (where account_id is null)::int unmapped,
  count(*) filter (where account_id is null and active)::int unmapped_active,
  (select count(*)::int from (select account_id from public.suspensions where active and account_id is not null group by 1 having count(*)>1) d) duplicate_active,
  to_regclass('public.suspensions_one_active_per_account') is not null unique_index from public.suspensions`))[0]);
log("rls", (await q(`select count(*) filter (where c.relrowsecurity)::int rls_tables,
  count(*) filter (where c.relrowsecurity and not exists (select 1 from pg_policies p where p.schemaname='public' and p.tablename=c.relname and p.policyname='freeborn_not_suspended' and p.permissive='RESTRICTIVE'))::int rls_tables_missing_restriction,
  coalesce(json_agg(c.relname) filter (where not c.relrowsecurity), '[]') rls_disabled
  from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p')`))[0]);
log("grants", await q(`select t, has_table_privilege('authenticated', t, 'select') auth_select, has_table_privilege('anon', t, 'select') anon_select
  from unnest(array['public.suspensions','public.appeals','public.suspension_events','public.member_exclusions']) t`));
log("function-grants", await q(`select p.proname f, has_function_privilege('authenticated', p.oid, 'execute') auth, has_function_privilege('anon', p.oid, 'execute') anon
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='freeborn_private' order by 1`));
log("storage", { buckets: await q(`select id, public from storage.buckets order by 1`),
  policies: await q(`select tablename t, policyname p, cmd, permissive from pg_policies where schemaname in ('storage','realtime') order by 1,2`) });

await db.query("begin");
try {
  const probe = async (label, sql, args) => {
    await db.query("savepoint p");
    try { const r = await db.query(sql, args); log(`probe:${label}`, { rowCount: r.rowCount, rows: r.rows.slice(0, 3) }); }
    catch (error) { log(`probe:${label}`, { error: error.message.slice(0, 160) }); await db.query("rollback to savepoint p"); }
  };
  const [subject] = await q(`select u.id, u.email from auth.users u join public.user_profiles up on up.id=u.id
    where u.email like '%@example.%' and not exists (select 1 from public.suspensions s where s.account_id=u.id)
    order by (select count(*) from storage.objects o where split_part(o.name,'/',1)=u.id::text) desc limit 1`);
  if (!subject) log("probe", "no unsuspended synthetic member available");
  else {
    const asSubject = async (phase) => {
      await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: subject.id, role: "authenticated", email: subject.email })]);
      await db.query("set local role authenticated");
      await probe(`${phase}:rls-own-rows`, `select (select count(*)::int from public.user_profiles where id=$1) profile,
        (select count(*)::int from public.profile_photos) photos, (select count(*)::int from storage.objects where bucket_id='profile-photos') objects`, [subject.id]);
      await db.query("reset role");
    };
    await asSubject("before");
    await probe("impose", `select created from freeborn_private.impose_suspension($1,$2,null,'rollback probe','manual','qa-probe')`, [subject.id, subject.email]);
    await probe("impose-again", `select created from freeborn_private.impose_suspension($1,$2,null,'rollback probe','manual','qa-probe')`, [subject.id, subject.email]);
    await asSubject("suspended");
    await probe("rebind-identity", `update public.suspensions set account_id=gen_random_uuid() where account_id=$1`, [subject.id]);
    await probe("rewrite-reason", `update public.suspensions set reason='x' where account_id=$1`, [subject.id]);
    await probe("delete-history", `delete from public.suspensions where account_id=$1`, [subject.id]);
    await probe("edit-event", `update public.suspension_events set note='x' where account_id=$1`, [subject.id]);
    await probe("email-change-keeps-block", `with c as (update auth.users set email='changed-'||email where id=$1 returning id)
      select freeborn_private.is_account_suspended(id) suspended from c`, [subject.id]);
  }
} finally {
  await db.query("rollback");
}
log("after-probes", (await q(`select count(*)::int suspensions, count(*) filter (where active)::int active from public.suspensions`))[0]);
log("synthetic-users", await q(`select email, to_char(created_at,'YYYY-MM-DD"T"HH24:MI') created from auth.users where email like '%@example.%' order by created_at`));

// Finish file-cleanup jobs whose storage prefix is verifiably empty (Preview has no worker).
let completed = 0, held = 0;
for (let round = 0; round < 20; round += 1) {
  const jobs = await q(`select * from public.fb14_claim_cleanup_jobs(20)`);
  if (!jobs.length) break;
  for (const job of jobs) {
    const [{ n }] = await q(`select count(*)::int n from storage.objects where bucket_id=$1 and starts_with(name,$2)`, [job.bucket, job.owner_prefix]);
    if (n === 0) { await db.query(`select public.fb14_complete_cleanup_job($1,$2)`, [job.id, job.lease_token]); completed += 1; }
    else held += 1;
  }
}
log("cleanup-drain", { completed, held });

const left = await db.query(`select bucket_id, count(*)::int n, count(*) filter (where not exists (select 1 from auth.users u where u.id::text = split_part(name,'/',1)))::int orphaned from storage.objects group by 1`);
const jobs = await db.query(`select status, count(*)::int n from public.storage_cleanup_jobs group by 1`);
console.log(`PREVIEW-DB objects ${JSON.stringify(left.rows)} cleanup-jobs ${JSON.stringify(jobs.rows)}`);
await db.end();
