-- Rollback of the AUTHORIZATION changes in 20261231000000_suspension_identity_enforcement.
-- Run 20261231000100_private_profile_photos.rollback.sql FIRST.
-- This re-opens suspended accounts' direct database and Realtime access. It is
-- only for a database-level fault; an application rollback does not need it.
-- Kept on purpose: the added columns, suspension_events, the history triggers and
-- the revoked client grants on suspensions/appeals. No history is destroyed.
begin;
do $$
declare t record;
begin
  for t in select schemaname, tablename from pg_policies where policyname = 'freeborn_not_suspended' loop
    execute format('drop policy freeborn_not_suspended on %I.%I', t.schemaname, t.tablename);
  end loop;
end $$;

drop policy if exists "Discoverable members' photos are visible" on public.profile_photos;
create policy "Discoverable members' photos are visible" on public.profile_photos
  for select to authenticated using (public.profile_photo_visible_to(user_id, auth.uid()));
grant execute on function public.profile_photo_visible_to(uuid, uuid) to authenticated;
grant execute on function public.profile_is_public(uuid) to authenticated;

CREATE OR REPLACE FUNCTION public.can_use_call_topic(p_topic text, p_write boolean)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select case
    when (select auth.uid()) is null then false
    when p_topic = 'fb-ring:' || (select auth.uid())::text then not p_write
    when p_topic like 'fb-ring:%' and p_write then exists (
      select 1
      from public.call_sessions cs
      join public.matches m on m.id = cs.match_id
      where cs.caller_id = (select auth.uid())
        and p_topic = 'fb-ring:' || cs.callee_id::text
        and cs.status = 'ringing'
        and cs.expires_at > now()
        and m.status = 'active'
        and not exists (
          select 1 from public.blocked_users b
          where (b.blocker_id = cs.caller_id and b.blocked_id = cs.callee_id)
             or (b.blocker_id = cs.callee_id and b.blocked_id = cs.caller_id)
        )
    )
    when p_topic ~ '^fb-call:[0-9a-fA-F-]{36}$' then exists (
      select 1
      from public.call_sessions cs
      join public.matches m on m.id = cs.match_id
      where cs.id = substring(p_topic from 9)::uuid
        and (select auth.uid()) in (cs.caller_id, cs.callee_id)
        and cs.status in ('ringing','active')
        and cs.expires_at > now()
        and m.status = 'active'
        and not exists (
          select 1 from public.blocked_users b
          where (b.blocker_id = cs.caller_id and b.blocked_id = cs.callee_id)
             or (b.blocker_id = cs.callee_id and b.blocked_id = cs.caller_id)
        )
    )
    else false
  end;
$function$
;
CREATE OR REPLACE FUNCTION public.can_use_chat_topic(p_topic text, p_write boolean)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select case
    when (select auth.uid()) is null or p_write is null then false
    when p_topic ~ '^fb-chat:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      exists (
        select 1 from public.matches m
        where m.id = substring(p_topic from 9)::uuid
          and (m.user_a = (select auth.uid()) or m.user_b = (select auth.uid()))
          and m.status in ('active', 'archived')
          and not exists (
            select 1 from public.blocked_users b
            where (b.blocker_id = m.user_a and b.blocked_id = m.user_b)
               or (b.blocker_id = m.user_b and b.blocked_id = m.user_a)
          )
      )
    else false
  end;
$function$
;

drop view if exists public.member_exclusions;
drop function if exists freeborn_private.can_view_member(uuid);
drop function if exists freeborn_private.viewer_allowed();
commit;
