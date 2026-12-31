-- Server runtime grants (additive, idempotent).
--
-- The application connects as the least-privilege role `freeborn_runtime`, and
-- no default privilege covers new objects, so every object the server reads must
-- be granted explicitly. 20261231000000 created `public.member_exclusions` and
-- the `freeborn_private` operator functions without doing so: with it alone,
-- discovery, likes, chat, calls, notifications and stories fail with 42501, and
-- neither automatic nor operator suspension can be written.
--
-- The hidden-story and selfie-retention-job grants already exist on hosted
-- Production (applied there directly) but were missing from this repository, so
-- a clean replay could not serve Stories.
--
-- Apply immediately after 20261231000000 and BEFORE deploying the application.
do $$
declare
  t text;
begin
  if not exists (select 1 from pg_roles where rolname = 'freeborn_runtime') then
    return;
  end if;

  -- Blocks plus suspensions (view owned by the migration role; server only).
  grant select on public.member_exclusions to freeborn_runtime;

  -- Suspension writes go through SECURITY DEFINER functions, never raw DML.
  grant usage on schema freeborn_private to freeborn_runtime;
  grant execute on function
    freeborn_private.impose_suspension(uuid, text, text, text, text, text),
    freeborn_private.lift_suspension(uuid, text, text),
    freeborn_private.map_legacy_suspension(uuid, uuid, text, text),
    freeborn_private.resolve_appeal(uuid, text, text, text)
  to freeborn_runtime;

  grant select, insert, delete on public.hidden_story_authors to freeborn_runtime;
  grant select on public.verification_selfie_retention_jobs to freeborn_runtime;

  foreach t in array array['hidden_story_authors', 'verification_selfie_retention_jobs'] loop
    if not exists (
      select 1 from pg_policies p
      where p.schemaname = 'public' and p.tablename = t and 'freeborn_runtime' = any (p.roles)
    ) then
      execute format(
        'create policy server_access on public.%I for %s to freeborn_runtime using (true)%s',
        t,
        case when t = 'hidden_story_authors' then 'all' else 'select' end,
        case when t = 'hidden_story_authors' then ' with check (true)' else '' end
      );
    end if;
  end loop;
end $$;
