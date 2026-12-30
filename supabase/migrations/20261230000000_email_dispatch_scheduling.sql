-- Application email scheduling: pg_cron + pg_net + Vault (same pattern as FB-14).
-- Additive and idempotent. No secret value in this file or in the cron command.
-- Before this existed nothing called /api/internal/email-dispatch, so
-- member_email_outbox rows stayed pending forever.
-- The Vercel Production CRON_SECRET must equal vault secret `email_dispatch_secret`.

begin;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'email_dispatch_secret') then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'email_dispatch_secret',
      'Bearer secret for the application email dispatch worker'
    );
  end if;
end;
$$;

create or replace function public.member_email_trigger_dispatch()
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_secret text;
  v_request_id bigint;
begin
  -- Call the worker only when a row is actually due.
  if not exists (
    select 1 from public.member_email_outbox
    where attempts < 8
      and ((status = 'pending' and available_at <= now())
        or (status = 'sending' and claimed_at < now() - interval '5 minutes'))
  ) then
    return null;
  end if;

  select decrypted_secret into v_secret
  from vault.decrypted_secrets
  where name = 'email_dispatch_secret';

  if v_secret is null then
    raise exception 'email dispatch scheduling secret is missing';
  end if;

  select net.http_post(
    url := 'https://freeborndating.com/api/internal/email-dispatch',
    headers := jsonb_build_object('Authorization', 'Bearer ' || v_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  ) into v_request_id;

  return v_request_id;
end;
$$;

revoke all on function public.member_email_trigger_dispatch() from public, anon, authenticated;
grant execute on function public.member_email_trigger_dispatch() to postgres;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'member-email-dispatch') then
    perform cron.unschedule('member-email-dispatch');
  end if;
  perform cron.schedule(
    'member-email-dispatch',
    '* * * * *',
    $job$select public.member_email_trigger_dispatch()$job$
  );
end;
$$;

commit;
