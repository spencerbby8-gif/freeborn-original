// Behaviour test for docs/operations/proposals/scheduler-due-gate.sql against the
// repository's real FB-14/FB-15 functions in the disposable local database.
// Prepare first: npm run test:settings-prepare. Everything runs in one rolled-back
// transaction. cron, net and vault are local stand-ins; this is NOT hosted proof.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import pg from "pg";

const url = process.env.FREEBORN_SCHEDULER_TEST_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:5432/member_experience_test";
const u = new URL(url);
if (!["127.0.0.1", "localhost"].includes(u.hostname) || u.pathname !== "/member_experience_test") {
  throw new Error("refusing: only the disposable loopback member_experience_test database");
}

const db = new pg.Client({ connectionString: url });
await db.connect();
const q = (text, values) => db.query(text, values);
const one = async (text, values) => (await q(text, values)).rows[0];
let passed = 0;
async function check(name, fn) { await fn(); passed += 1; console.log("PASS " + name); }

const proposal = (await fs.readFile("docs/operations/proposals/scheduler-due-gate.sql", "utf8"))
  .replace(/^begin;$/m, "").replace(/^commit;$/m, "");
const rollback = (await fs.readFile("docs/operations/proposals/scheduler-due-gate.rollback.sql", "utf8"))
  .replace(/^begin;$/m, "").replace(/^commit;$/m, "");

try {
  await q("begin");
  await q(`
    create schema cron; create table cron.job_run_details(runid serial, end_time timestamptz);
    create schema net; create table net.calls(url text);
    create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds int) returns bigint
      language plpgsql as $$ begin insert into net.calls values (url); return 1; end $$;
    create schema vault; create table vault.decrypted_secrets(name text, decrypted_secret text);
    insert into vault.decrypted_secrets values
      ('fb14_project_url','http://local'),('fb14_cleanup_secret','x'),
      ('fb15_project_url','http://local'),('fb15_retention_secret','y');
    delete from storage_cleanup_jobs; delete from account_deletion_requests;
    delete from verification_selfie_retention_audit; delete from verification_selfie_retention_jobs;
    delete from verification_requests; delete from verification_selfie_checks;
    delete from storage.objects where bucket_id='verification-selfies';
  `);
  // Every assertion about "calls" must hold for the proposed body, so load it now.
  await q(proposal.replace("extract(minute from now()) = 0", "true"));
  const calls = async (fn) => {
    await q("delete from net.calls");
    await q(`select public.${fn}()`);
    return Number((await one("select count(*) n from net.calls")).n);
  };
  const fb14 = () => calls("fb14_trigger_storage_cleanup");
  const fb15 = () => calls("fb15_trigger_retention");

  await check("idle database: neither worker is called", async () => {
    assert.equal(await fb14(), 0);
    assert.equal(await fb15(), 0);
  });

  const account = "99999999-0000-4000-8000-000000000001";
  await q("insert into account_deletion_requests(account_id,status) values($1,'cleanup_pending')", [account]);
  const job = (await one(
    "insert into storage_cleanup_jobs(deletion_account_id,bucket,owner_prefix,status,next_attempt_at) values($1,'profile-photos',$2,'pending',now()+interval '5 minutes') returning id",
    [account, account + "/"])).id;

  await check("fb14: a retry scheduled for later is not called early", async () => assert.equal(await fb14(), 0));
  await check("fb14: a due job is called", async () => {
    await q("update storage_cleanup_jobs set next_attempt_at=now() where id=$1", [job]);
    assert.equal(await fb14(), 1);
  });
  await check("fb14: live lease is left alone; expired lease is recovered", async () => {
    await q("update storage_cleanup_jobs set status='processing',lease_token=gen_random_uuid(),lease_expires_at=now()+interval '1 minute' where id=$1", [job]);
    assert.equal(await fb14(), 0);
    await q("update storage_cleanup_jobs set lease_expires_at=now()-interval '1 second' where id=$1", [job]);
    assert.equal(await fb14(), 1);
  });
  await check("fb14: an unpropagated failure is called once, then stops", async () => {
    await q("update storage_cleanup_jobs set status='failed' where id=$1", [job]);
    assert.equal(await fb14(), 1);
    await q("select * from public.fb14_claim_cleanup_jobs(5)"); // what the worker does
    assert.equal(await fb14(), 0);
  });

  await q("insert into accounts(id,email) select id, 'scheduler-' || id || '@example.test' from user_profiles on conflict do nothing");
  const owner = (await one("select p.id from user_profiles p join accounts a on a.id=p.id limit 1")).id;
  const request = (await one(
    "insert into verification_requests(account_id,status,selfie_media) values($1,'rejected','data:image/jpeg;base64,AA') returning id", [owner])).id;

  await check("fb15: the trigger's own scan discovers a rejected selfie and calls the worker", async () => {
    assert.equal(await fb15(), 1);
    assert.equal(Number((await one("select count(*) n from verification_selfie_retention_jobs where source_id=$1", [request])).n), 1);
  });
  await check("fb15: claimed job with a live lease is left alone; expired lease is recovered", async () => {
    await q("select * from public.fb15_claim_retention_jobs(10)");
    assert.equal(await fb15(), 0);
    await q("update verification_selfie_retention_jobs set lease_expires_at=now()-interval '1 second'");
    assert.equal(await fb15(), 1);
  });
  await check("fb15: a newly protected (approved) job is called so it can be held, then stops", async () => {
    await q("update verification_requests set status='approved' where id=$1", [request]);
    assert.equal(await fb15(), 1);
    await q("select * from public.fb15_claim_retention_jobs(10)");
    assert.equal((await one("select status from verification_selfie_retention_jobs")).status, "held");
    assert.equal(await fb15(), 0);
  });
  await check("fb15: releasing a hold is noticed", async () => {
    await q("update verification_requests set status='rejected' where id=$1", [request]);
    assert.equal(await fb15(), 1);
  });
  await check("fb15: a failure without its audit row is called once, then stops", async () => {
    await q("update verification_selfie_retention_jobs set status='failed',attempts=8,lease_token=null,lease_expires_at=null");
    assert.equal(await fb15(), 1);
    await q("select * from public.fb15_claim_retention_jobs(10)");
    assert.equal(await fb15(), 0);
  });

  await check("housekeeping purges only expired stories and history older than 7 days", async () => {
    const author = (await one("select id from user_profiles limit 1")).id;
    await q("delete from member_stories");
    await q("insert into member_stories(author_id,image_base64,created_at,expires_at) values($1,'AA',now()-interval '25 hours',now()-interval '1 hour'),($1,'AA',now(),now()+interval '24 hours')", [author]);
    await q("insert into cron.job_run_details(end_time) values(now()-interval '8 days'),(now()-interval '6 days')");
    await q("select public.fb15_trigger_retention()");
    assert.equal(Number((await one("select count(*) n from member_stories")).n), 1);
    assert.equal(Number((await one("select count(*) n from cron.job_run_details")).n), 1);
  });
  await check("a failing housekeeping step cannot block retention", async () => {
    await q("drop table cron.job_run_details");
    await q("update verification_selfie_retention_jobs set status='pending',attempts=0,next_attempt_at=now()");
    assert.equal(await fb15(), 1);
  });
  await check("rollback file restores the unconditional Production behaviour", async () => {
    await q("delete from storage_cleanup_jobs; delete from verification_selfie_retention_jobs;");
    await q(rollback);
    assert.equal(await fb14(), 1);
    assert.equal(await fb15(), 1);
  });
  console.log(`ALL PASS (${passed} checks)`);
} finally {
  await q("rollback").catch(() => {});
  await db.end();
}
