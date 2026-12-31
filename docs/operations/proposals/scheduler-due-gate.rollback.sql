-- Rollback for scheduler-due-gate.sql: the exact Production definitions read on 2026-12-30.
-- Also requires owner approval. Does not restore pruned cron history.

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
$function$;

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
$function$;

commit;
