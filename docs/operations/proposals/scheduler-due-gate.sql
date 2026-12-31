-- PROPOSAL ONLY. NOT APPLIED TO ANY HOSTED DATABASE. Requires explicit owner approval.
-- Deliberately outside supabase/migrations/ so no tool applies it automatically.
-- See docs/operations/SUPABASE-SCHEDULER-REPORT.md.
--
-- Keeps the same three pg_cron jobs, names, schedules and commands. Creates no job.
-- Only replaces the two FB trigger function bodies (CREATE OR REPLACE keeps owner and ACL):
--   * call an Edge Function only when its claim function would have something to do;
--   * once an hour, in the same job: purge expired stories and prune cron history (7 days).
-- Test: node scripts/db/scheduler-due-gate-test.mjs (disposable local database).

begin;

create or replace function public.fb14_trigger_storage_cleanup()
returns bigint
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  v_url text;
  v_secret text;
  v_request_id bigint;
begin
  -- Mirrors fb14_claim_cleanup_jobs: due, expired lease, or a failure not yet propagated.
  if not exists (
    select 1 from public.storage_cleanup_jobs j
    where (j.status = 'pending' and j.next_attempt_at <= now() and j.attempts < j.max_attempts)
       or (j.status = 'processing' and j.lease_expires_at <= now())
  ) and not exists (
    select 1 from public.storage_cleanup_jobs j
    join public.account_deletion_requests r on r.account_id = j.deletion_account_id
    where j.status = 'failed' and r.status <> 'cleanup_failed'
  ) then
    return null;
  end if;

  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'fb14_project_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'fb14_cleanup_secret';
  if v_url is null or v_secret is null then
    raise exception 'FB-14 scheduling secrets are missing';
  end if;

  select net.http_post(
    url := v_url || '/functions/v1/fb14-storage-cleanup',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-fb14-cron-secret', v_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 10000
  ) into v_request_id;
  return v_request_id;
end;
$function$;

create or replace function public.fb15_trigger_retention()
returns bigint
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
declare
  v_url text;
  v_secret text;
  v_request_id bigint;
begin
  -- Hourly housekeeping. Each block is isolated so it can never block retention.
  if extract(minute from now()) = 0 then
    begin
      perform public.purge_expired_member_stories();
    exception when others then
      raise warning 'story purge failed: %', sqlstate;
    end;
    begin
      delete from cron.job_run_details where end_time < now() - interval '7 days';
    exception when others then
      raise warning 'cron history prune failed: %', sqlstate;
    end;
  end if;

  -- The worker runs this same scan first; running it here keeps discovery identical.
  perform public.fb15_scan_retention(100);

  -- Mirrors fb15_claim_retention_jobs: claimable, expired lease, hold change,
  -- hold release, or a failure without its audit row.
  if not exists (
    select 1 from public.verification_selfie_retention_jobs j
    where (j.status = 'pending' and j.next_attempt_at <= now() and j.attempts < j.max_attempts)
       or (j.status = 'processing' and j.lease_expires_at <= now())
       or (j.status in ('pending', 'processing') and public.fb15_job_hold_reason(j.id) is not null)
       or (j.status = 'held' and public.fb15_job_hold_reason(j.id) is null)
       or (j.status = 'failed' and not exists (
             select 1 from public.verification_selfie_retention_audit a
             where a.job_id = j.id and a.event = 'failed' and a.attempts = j.attempts))
  ) then
    return null;
  end if;

  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'fb15_project_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'fb15_retention_secret';
  if v_url is null or v_secret is null then
    raise exception 'FB-15 scheduling secrets are missing';
  end if;

  select net.http_post(
    url := v_url || '/functions/v1/fb15-selfie-retention',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-fb15-cron-secret', v_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 10000
  ) into v_request_id;
  return v_request_id;
end;
$function$;

commit;
