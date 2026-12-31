// Scheduler consolidation battery. Disposable local PostgreSQL only.
// Replays the real schema, shims only cron/net/vault, applies the real scheduling
// migrations, then the consolidation and its rollback.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import pg from "pg";

const DB = "freeborn_sched_test";
const url = `postgresql://postgres:postgres@127.0.0.1:5432/${DB}`;
execFileSync("node", ["scripts/db/local-replay.mjs", "--keep"], {
  env: { ...process.env, FREEBORN_LOCAL_DB_NAME: DB, FREEBORN_LOCAL_DB_URL: url }, stdio: "ignore",
});

const db = new pg.Client({ connectionString: url });
await db.connect();
const q = async (sql, p) => (await db.query(sql, p)).rows;
const one = async (sql, p) => Object.values((await q(sql, p))[0])[0];
let pass = 0, failed = 0;
const check = (name, cond) => { cond ? pass++ : failed++; console.log(`${cond ? "PASS" : "FAIL"} ${name}`); };
const migration = (f) => readFileSync(f, "utf8").replace(/^create extension .*$/gim, "");

await q(`
create schema if not exists cron; create schema if not exists net; create schema if not exists vault; create schema if not exists extensions;
create extension if not exists pgcrypto;
do $$ begin
  if to_regprocedure('extensions.gen_random_bytes(integer)') is null then
    execute 'create function extensions.gen_random_bytes(n int) returns bytea language sql as ''select public.gen_random_bytes(n)'''; end if;
end $$;
create table cron.job(jobid serial primary key, jobname text unique, schedule text, command text, active boolean default true);
create table cron.job_run_details(runid serial primary key, jobid int, status text, start_time timestamptz, end_time timestamptz);
create function cron.schedule(n text, s text, c text) returns bigint language sql as 'insert into cron.job(jobname,schedule,command) values(n,s,c) returning jobid::bigint';
create function cron.unschedule(n text) returns boolean language sql as 'delete from cron.job where jobname=n returning true';
create table net.sent(id bigserial primary key, url text);
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 1000)
  returns bigint language sql as 'insert into net.sent(url) values(url) returning id';
create table vault.secrets(name text primary key, secret text);
create view vault.decrypted_secrets as select name, secret as decrypted_secret from vault.secrets;
create function vault.create_secret(s text, n text, d text default '') returns void language sql as 'insert into vault.secrets values(n,s)';
`);
for (const f of ["20261102040100_fb14_cleanup_scheduling", "20261102090100_fb15_retention_scheduling", "20261230000000_email_dispatch_scheduling"])
  await db.query(migration(`supabase/migrations/${f}.sql`));
check("baseline: three jobs before", (await one("select count(*)::int from cron.job")) === 3);
await db.query(migration("supabase/migrations/20261231000200_consolidated_scheduler.sql"));
await db.query(migration("supabase/migrations/20261231000200_consolidated_scheduler.sql"));
const jobs = await q("select jobname, schedule, command from cron.job");
check("exactly one job after apply (applied twice, idempotent)", jobs.length === 1 && jobs[0].jobname === "freeborn-scheduler" && jobs[0].schedule === "* * * * *");

let isolateRetention = false;
const tick = async () => { if (isolateRetention) await q("delete from public.member_email_outbox"); await q("delete from net.sent"); await db.query(jobs[0].command); return (await q("select url from net.sent order by id")).map((r) => r.url.split("/").pop()); };
const is = async (name, expected) => { const got = await tick(); check(`${name} -> [${got}]`, JSON.stringify(got) === JSON.stringify(expected)); };

await q("delete from public.member_email_outbox; delete from public.storage_cleanup_jobs; delete from public.account_deletion_requests; delete from public.member_stories");
await is("idle queues make no HTTP call", []);

// ---- FB-14
const acct = "11111111-1111-4111-8111-111111111111";
await q("insert into public.account_deletion_requests(account_id) values($1)", [acct]);
await q("insert into public.storage_cleanup_jobs(deletion_account_id,bucket,owner_prefix,next_attempt_at) values($1,'profile-photos',$1::uuid::text||'/', now()+interval '1 hour')", [acct]);
await is("fb14 not yet due", []);
await q("update public.storage_cleanup_jobs set next_attempt_at=now()-interval '1 second'");
await is("fb14 due", ["fb14-storage-cleanup"]);
const c2 = new pg.Client({ connectionString: url }); await c2.connect();
await db.query("begin"); const a = await q("select id from public.fb14_claim_cleanup_jobs(5)");
await c2.query("set statement_timeout=3000; set lock_timeout=2000");
let b; try { b = (await c2.query("select id from public.fb14_claim_cleanup_jobs(5)")).rows; } catch { b = "blocked"; }
await db.query("commit");
check("concurrent claim never double-claims", a.length === 1 && (b === "blocked" || b.length === 0));
await is("fb14 live lease is not re-triggered", []);
await q("update public.storage_cleanup_jobs set lease_expires_at=now()-interval '1 second'");
await is("fb14 expired lease", ["fb14-storage-cleanup"]);
await q("update public.storage_cleanup_jobs set status='pending', attempts=max_attempts, lease_token=null, lease_expires_at=null");
await is("fb14 pending at max attempts is not due", []);
await q("update public.storage_cleanup_jobs set status='failed'");
await is("fb14 unpropagated failure", ["fb14-storage-cleanup"]);
await q("select public.fb14_claim_cleanup_jobs(5)");
check("failure propagated to the deletion request", (await one("select status from public.account_deletion_requests")) === "cleanup_failed");
await is("fb14 propagated failure is quiet", []);

// ---- FB-15 (verification status changes also queue member email; cleared to isolate)
isolateRetention = true;
const u = "22222222-2222-4222-8222-222222222222";
await q("insert into public.accounts(id,email) values($1,'sched@example.test')", [u]);
const vr = await one("insert into public.verification_requests(account_id,status,selfie_media) values($1,'approved','x') returning id", [u]);
await is("fb15 approved selfie is retained (not due)", []);
await q("update public.verification_requests set status='rejected'");
await is("fb15 new candidate is scanned and dispatched", ["fb15-selfie-retention"]);
check("scan enqueued exactly one job", (await one("select count(*)::int from public.verification_selfie_retention_jobs")) === 1);
await q("update public.verification_requests set status='approved'");
await is("fb15 newly held work is dispatched once", ["fb15-selfie-retention"]);
await q("select public.fb15_claim_retention_jobs(10)");
check("job moved to held with audit", (await one("select status from public.verification_selfie_retention_jobs")) === "held"
  && (await one("select count(*)::int from public.verification_selfie_retention_audit where event='hold_protected'")) === 1);
await is("fb15 still-held work is quiet", []);
await q("update public.verification_requests set status='rejected'");
await is("fb15 released hold", ["fb15-selfie-retention"]);
await q("select public.fb15_claim_retention_jobs(10)");
await is("fb15 live lease is quiet", []);
await q("update public.verification_selfie_retention_jobs set lease_expires_at=now()-interval '1 second'");
await is("fb15 expired lease", ["fb15-selfie-retention"]);
await q("update public.verification_selfie_retention_jobs set attempts=max_attempts");
await is("fb15 expired lease at max attempts (to be failed)", ["fb15-selfie-retention"]);
await q("select public.fb15_claim_retention_jobs(10)");
check("stale lease at max attempts failed and audited", (await one("select status from public.verification_selfie_retention_jobs")) === "failed"
  && (await one("select count(*)::int from public.verification_selfie_retention_audit where event='failed'")) === 1);
await is("fb15 audited failure is quiet", []);

// ---- Email
isolateRetention = false;
await q("insert into auth.users(id,email) values($1,'sched@example.test') on conflict (id) do nothing", [u]);
await q("insert into public.user_profiles(id,email) values($1,'sched@example.test') on conflict (id) do nothing", [u]);
await q("delete from public.member_email_outbox");
const ob = await one("insert into public.member_email_outbox(user_id,event_key,kind,source_id,available_at) values($1,'t1','welcome',$1,now()+interval '10 minutes') returning id", [u]);
await is("email delay respected", []);
await q("update public.member_email_outbox set available_at=now()-interval '1 second'");
await is("email due", ["email-dispatch"]);
await q("update public.member_email_outbox set status='sending', claimed_at=now()");
await is("email in-flight lease is quiet", []);
await q("update public.member_email_outbox set claimed_at=now()-interval '6 minutes'");
await is("email stale lease recovered", ["email-dispatch"]);
await q("update public.member_email_outbox set attempts=8");
await is("email at max attempts is quiet", []);
await q("update public.member_email_outbox set status='accepted'");

// ---- failure isolation
await q("update public.member_email_outbox set status='pending', attempts=0 where id=$1", [ob]);
await q("update public.storage_cleanup_jobs set status='pending', attempts=0, next_attempt_at=now()");
await q("delete from vault.secrets where name='fb14_cleanup_secret'");
await q("delete from net.sent");
let err = ""; try { await db.query(jobs[0].command); } catch (e) { err = e.message; }
check(`a broken step raises (${err})`, /fb14/.test(err));
check("other steps' requests survive the failure", (await one("select count(*)::int from net.sent where url like '%email-dispatch'")) === 1);
await q("insert into vault.secrets values('fb14_cleanup_secret', repeat('a',64))");

// ---- housekeeping
await q("insert into public.member_stories(author_id,image_base64,created_at,expires_at) values($1,'x',now()-interval '25 hours',now()-interval '1 hour'),($1,'x',now(),now()+interval '24 hours')", [u]);
await q("insert into cron.job_run_details(jobid,status,start_time,end_time) values(1,'succeeded',now()-interval '8 days',now()-interval '8 days'),(1,'starting',now()-interval '9 days',null),(1,'succeeded',now()-interval '6 days',now()-interval '6 days')");
await q("select public.freeborn_scheduler_housekeeping()");
check("expired story purged, live story kept", (await one("select count(*)::int from public.member_stories")) === 1);
check("history older than 7 days pruned (incl. null end_time), newer kept", (await one("select count(*)::int from cron.job_run_details")) === 1);
check("outbox history untouched", (await one("select count(*)::int from public.member_email_outbox")) === 1);
check("hourly gate present in the tick", (await one("select pg_get_functiondef('public.freeborn_scheduler_run'::regproc)")).includes("extract(minute from now()) = 0"));
for (const role of ["anon", "authenticated", "service_role"])
  check(`${role} cannot run the tick`, (await one("select has_function_privilege($1,'public.freeborn_scheduler_run()','execute')", [role])) === false);

// ---- rollback
await db.query(readFileSync("docs/operations/rollback/20261231000200_consolidated_scheduler.rollback.sql", "utf8"));
const after = await q("select jobname, command from cron.job order by jobname");
check("rollback restores the three jobs", after.map((r) => r.jobname).join() === "fb14-storage-cleanup,fb15-selfie-retention,member-email-dispatch");
check("rollback drops the tick", (await one("select to_regprocedure('public.freeborn_scheduler_run()')")) === null);

await c2.end(); await db.end();
console.log(`\n${pass} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
