-- One shared pg_cron job replaces the three minute-level jobs.
-- Workers, secrets and claim/lease functions are unchanged. Idle ticks make no HTTP call.
-- Rollback: docs/operations/rollback/20261231000200_consolidated_scheduler.rollback.sql
begin;

-- FB-14: call the worker only when fb14_claim_cleanup_jobs would have something to do.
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
  if not exists (
    select 1 from public.storage_cleanup_jobs j
    where (j.status = 'pending' and j.next_attempt_at <= now() and j.attempts < j.max_attempts)
       or (j.status = 'processing' and j.lease_expires_at <= now())
  ) and not exists (
    -- a failed job whose deletion request has not been marked cleanup_failed yet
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

-- FB-15: the worker's first step (the scan that enqueues new candidates) runs here in SQL,
-- then the worker is called only when the claim function would do any work.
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
  perform public.fb15_scan_retention(100);

  if not exists (
    select 1 from public.verification_selfie_retention_jobs j
    where (j.status = 'pending' and j.next_attempt_at <= now() and j.attempts < j.max_attempts)
       or (j.status = 'processing' and j.lease_expires_at <= now())
       -- a hold appeared on queued work, or was released on held work
       or (j.status in ('pending', 'processing') and public.fb15_job_hold_reason(j.id) is not null)
       or (j.status = 'held' and public.fb15_job_hold_reason(j.id) is null)
       -- a failure that has no audit row yet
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

-- Story expiry and Cron history retention, run once an hour by the shared tick.
create or replace function public.freeborn_scheduler_housekeeping()
returns void
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $function$
begin
  perform public.purge_expired_member_stories();
  delete from cron.job_run_details
   where coalesce(end_time, start_time) < now() - interval '7 days';
end;
$function$;
revoke all on function public.freeborn_scheduler_housekeeping() from public, anon, authenticated, service_role;

-- The tick. Deliberately SECURITY INVOKER with no SET clause so it may COMMIT:
-- one failing step cannot roll back the requests another step already queued.
create or replace procedure public.freeborn_scheduler_run()
language plpgsql
as $procedure$
declare
  v_failed text[] := '{}';
begin
  begin
    perform public.member_email_trigger_dispatch();
  exception when others then v_failed := v_failed || ('email:' || sqlstate);
  end;
  commit;
  begin
    perform public.fb14_trigger_storage_cleanup();
  exception when others then v_failed := v_failed || ('fb14:' || sqlstate);
  end;
  commit;
  begin
    perform public.fb15_trigger_retention();
  exception when others then v_failed := v_failed || ('fb15:' || sqlstate);
  end;
  commit;
  if extract(minute from now()) = 0 then
    begin
      perform public.freeborn_scheduler_housekeeping();
    exception when others then v_failed := v_failed || ('housekeeping:' || sqlstate);
    end;
    commit;
  end if;
  -- Surface failures in cron.job_run_details as status = failed.
  if cardinality(v_failed) > 0 then
    raise exception 'freeborn scheduler steps failed: %', array_to_string(v_failed, ', ');
  end if;
end;
$procedure$;
revoke all on procedure public.freeborn_scheduler_run() from public, anon, authenticated, service_role;

do $$
declare
  v_name text;
begin
  foreach v_name in array array['fb14-storage-cleanup', 'fb15-selfie-retention', 'member-email-dispatch', 'freeborn-scheduler'] loop
    if exists (select 1 from cron.job where jobname = v_name) then
      perform cron.unschedule(v_name);
    end if;
  end loop;
  perform cron.schedule('freeborn-scheduler', '* * * * *', $job$call public.freeborn_scheduler_run()$job$);
end;
$$;

commit;
