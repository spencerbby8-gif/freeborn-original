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
await db.end();
