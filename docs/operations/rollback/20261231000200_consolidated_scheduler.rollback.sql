-- Exact rollback: restores the three jobs and the two function bodies captured from
-- Production (ihwtpwlszegrjgakqsxx) before the change. Pruned Cron history is not restored.
begin;
CREATE OR REPLACE FUNCTION public.fb14_trigger_storage_cleanup()
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_url text;
  v_secret text;
  v_request_id bigint;
begin
  select decrypted_secret into v_url
  from vault.decrypted_secrets
  where name = 'fb14_project_url';

  select decrypted_secret into v_secret
  from vault.decrypted_secrets
  where name = 'fb14_cleanup_secret';

  if v_url is null or v_secret is null then
    raise exception 'FB-14 scheduling secrets are missing';
  end if;

  select net.http_post(
    url := v_url || '/functions/v1/fb14-storage-cleanup',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-fb14-cron-secret', v_secret
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 10000
  ) into v_request_id;

  return v_request_id;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.fb15_trigger_retention()
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_url text;
  v_secret text;
  v_request_id bigint;
begin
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
$function$
;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'freeborn-scheduler') then
    perform cron.unschedule('freeborn-scheduler');
  end if;
  perform cron.schedule('fb14-storage-cleanup', '* * * * *', $job$select public.fb14_trigger_storage_cleanup()$job$);
  perform cron.schedule('fb15-selfie-retention', '* * * * *', $job$select public.fb15_trigger_retention()$job$);
  perform cron.schedule('member-email-dispatch', '* * * * *', $job$select public.member_email_trigger_dispatch()$job$);
end;
$$;

drop procedure if exists public.freeborn_scheduler_run();
drop function if exists public.freeborn_scheduler_housekeeping();
commit;
