-- Suspension identity and database enforcement (additive; safe to apply BEFORE the
-- application deploy: the currently deployed code keeps working against it).
-- Rollback notes: docs/operations/suspension-access.md

create schema if not exists freeborn_private;  -- not exposed through PostgREST
revoke all on schema freeborn_private from public, anon;
grant usage on schema freeborn_private to authenticated, service_role;

-- 1. Immutable account identity. No FK on purpose: the record outlives the account.
alter table public.suspensions
  add column if not exists account_id uuid,
  add column if not exists source text,
  add column if not exists created_by text,
  add column if not exists identity_basis text,
  add column if not exists account_deleted_at timestamptz;
alter table public.appeals
  add column if not exists account_id uuid,
  add column if not exists suspension_id uuid;

create table if not exists public.suspension_events (
  id uuid primary key default gen_random_uuid(),
  suspension_id uuid not null,
  account_id uuid,
  action text not null check (action in ('imposed','lifted','identity_mapped','appeal_upheld','appeal_cleared','account_deleted')),
  actor text not null,
  note text,
  created_at timestamptz not null default now()
);
create index if not exists suspension_events_account_idx on public.suspension_events (account_id, created_at);
create index if not exists suspension_events_suspension_idx on public.suspension_events (suspension_id, created_at);
alter table public.suspension_events enable row level security;
alter table public.suspension_events force row level security;
revoke all on public.suspension_events from public, anon, authenticated;
revoke all on public.suspensions from public, anon, authenticated;
revoke all on public.appeals from public, anon, authenticated;

-- 2. Backfill ONLY unambiguous ownership: exactly one Auth user holds the email,
-- it existed before the record was written, and no profile disagrees.
with owner as (
  select s.id, (array_agg(u.id))[1] as account_id
  from public.suspensions s
  join auth.users u on lower(u.email) = lower(s.email)
  where s.account_id is null
  group by s.id, s.created_at
  having count(*) = 1 and bool_and(u.created_at <= s.created_at)
)
update public.suspensions s
set account_id = o.account_id, identity_basis = 'backfill_email_and_account_age'
from owner o
where s.id = o.id
  and not exists (select 1 from public.user_profiles p
                  where lower(p.email) = lower(s.email) and p.id <> o.account_id);
-- Historical reasons are deliberately left untouched.
update public.suspensions set source = 'legacy' where source is null;

update public.appeals a set account_id = u.id
from auth.users u
where a.account_id is null and lower(u.email) = lower(a.email) and u.created_at <= a.created_at;

create unique index if not exists suspensions_one_active_per_account
  on public.suspensions (account_id) where active and account_id is not null;
create index if not exists suspensions_account_idx on public.suspensions (account_id, created_at desc);
create index if not exists appeals_account_idx on public.appeals (account_id, created_at desc);

-- 3. Writers that only know an email (the pre-deploy application, a runbook) are
-- bound to whoever holds that email at the moment of writing.
create or replace function freeborn_private.suspension_fill_identity() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_ids uuid[];
begin
  if new.account_id is null then
    select array_agg(u.id) into v_ids from auth.users u where lower(u.email) = lower(new.email);
    if cardinality(v_ids) = 1 then
      new.account_id := v_ids[1];
      new.identity_basis := coalesce(new.identity_basis, 'email_at_creation');
    end if;
  end if;
  new.source := coalesce(new.source,
    case when new.reason = 'datacenter_ip' then 'automatic_datacenter' else 'manual' end);
  new.created_by := coalesce(new.created_by, 'system:unattributed');
  return new;
end $$;

-- 4. History is append-only: no delete, no rewriting, no silent re-activation.
create or replace function freeborn_private.suspension_guard() returns trigger
language plpgsql set search_path = pg_catalog, public as $$
begin
  if tg_op = 'DELETE' then return null; end if;  -- skip; older deletion code keeps working
  if new.id is distinct from old.id or new.email is distinct from old.email
     or new.reason is distinct from old.reason or new.created_at is distinct from old.created_at
     or (old.account_id is not null and new.account_id is distinct from old.account_id)
     or (not old.active and new.active) then
    raise exception 'suspension history is immutable; record a new decision instead';
  end if;
  if old.active and not new.active then
    new.lifted_at := coalesce(new.lifted_at, now());
    new.lifted_by := coalesce(new.lifted_by, 'sql:' || current_user);
  end if;
  return new;
end $$;

create or replace function freeborn_private.suspension_audit() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if tg_op = 'INSERT' then
    insert into public.suspension_events(suspension_id, account_id, action, actor, note)
    values (new.id, new.account_id, 'imposed', coalesce(new.created_by,'system:unattributed'), new.reason);
    return null;
  end if;
  if old.account_id is null and new.account_id is not null then
    insert into public.suspension_events(suspension_id, account_id, action, actor, note)
    values (new.id, new.account_id, 'identity_mapped', coalesce(current_setting('freeborn.actor', true), 'sql:' || current_user), new.identity_basis);
  end if;
  if old.active and not new.active then
    insert into public.suspension_events(suspension_id, account_id, action, actor, note)
    values (new.id, new.account_id, 'lifted', new.lifted_by, new.lift_note);
  end if;
  if old.account_deleted_at is null and new.account_deleted_at is not null then
    insert into public.suspension_events(suspension_id, account_id, action, actor)
    values (new.id, new.account_id, 'account_deleted', 'member');
  end if;
  return null;
end $$;

drop trigger if exists suspension_fill_identity on public.suspensions;
create trigger suspension_fill_identity before insert on public.suspensions
  for each row execute function freeborn_private.suspension_fill_identity();
drop trigger if exists suspension_guard on public.suspensions;
create trigger suspension_guard before update or delete on public.suspensions
  for each row execute function freeborn_private.suspension_guard();
drop trigger if exists suspension_audit on public.suspensions;
create trigger suspension_audit after insert or update on public.suspensions
  for each row execute function freeborn_private.suspension_audit();

create or replace function freeborn_private.event_append_only() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin raise exception 'suspension_events is append-only'; end $$;
drop trigger if exists suspension_events_append_only on public.suspension_events;
create trigger suspension_events_append_only before update or delete on public.suspension_events
  for each row execute function freeborn_private.event_append_only();

-- 5. Operator lifecycle. One lock per account serialises every cooperating writer.
create or replace function freeborn_private.impose_suspension(
  p_account uuid, p_email text, p_ip text, p_reason text, p_source text, p_actor text,
  out suspension_id uuid, out created boolean)
language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if p_account is null or coalesce(p_actor,'') = '' or coalesce(p_reason,'') = '' then
    raise exception 'account, reason and actor are required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('suspension:' || p_account::text, 0));
  select s.id into suspension_id from public.suspensions s where s.account_id = p_account and s.active;
  if found then created := false; return; end if;
  insert into public.suspensions(account_id, email, ip, reason, source, created_by, identity_basis)
  values (p_account, lower(p_email), p_ip, p_reason, p_source, p_actor, 'created_with_account')
  returning id into suspension_id;
  created := true;
end $$;

create or replace function freeborn_private.lift_suspension(p_suspension uuid, p_actor text, p_reason text)
returns boolean language plpgsql security definer set search_path = pg_catalog, public as $$
declare v_account uuid;
begin
  if coalesce(p_actor,'') = '' or coalesce(p_reason,'') = '' then raise exception 'actor and reason are required'; end if;
  select account_id into v_account from public.suspensions where id = p_suspension;
  perform pg_advisory_xact_lock(hashtextextended('suspension:' || coalesce(v_account, p_suspension)::text, 0));
  update public.suspensions set active = false, lifted_at = now(), lifted_by = p_actor, lift_note = p_reason
   where id = p_suspension and active;
  return found;
end $$;

create or replace function freeborn_private.map_legacy_suspension(p_suspension uuid, p_account uuid, p_actor text, p_basis text)
returns boolean language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if coalesce(p_actor,'') = '' or coalesce(p_basis,'') = '' then raise exception 'actor and evidence are required'; end if;
  if not exists (select 1 from auth.users where id = p_account) then raise exception 'unknown account'; end if;
  perform pg_advisory_xact_lock(hashtextextended('suspension:' || p_account::text, 0));
  perform set_config('freeborn.actor', p_actor, true);
  update public.suspensions set account_id = p_account, identity_basis = 'manual:' || p_basis
   where id = p_suspension and account_id is null;
  return found;
end $$;

-- A decision applies only to the suspension the appeal was filed against.
create or replace function freeborn_private.resolve_appeal(p_appeal uuid, p_verdict text, p_actor text, p_note text)
returns boolean language plpgsql security definer set search_path = pg_catalog, public as $$
declare a public.appeals%rowtype;
begin
  if p_verdict not in ('cleared','upheld') then raise exception 'verdict must be cleared or upheld'; end if;
  if coalesce(p_actor,'') = '' or coalesce(p_note,'') = '' then raise exception 'actor and note are required'; end if;
  select * into a from public.appeals where id = p_appeal;
  if not found or a.suspension_id is null then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended('suspension:' || coalesce(a.account_id, a.suspension_id)::text, 0));
  update public.appeals set status = p_verdict, verdict = p_note, reviewed_at = now(), reviewed_by = p_actor
   where id = p_appeal and status = 'under_review';
  if not found then return false; end if;
  insert into public.suspension_events(suspension_id, account_id, action, actor, note)
  values (a.suspension_id, a.account_id, 'appeal_' || p_verdict, p_actor, p_note);
  if p_verdict = 'cleared' then
    perform freeborn_private.lift_suspension(a.suspension_id, p_actor, p_note);
  end if;
  return true;
end $$;

-- 6. Authorization predicates. They return booleans only: never reason or email.
create or replace function freeborn_private.is_account_suspended(p_account uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public as
$$ select exists (select 1 from public.suspensions s where s.account_id = p_account and s.active) $$;

create or replace function freeborn_private.viewer_allowed() returns boolean
language sql stable security definer set search_path = pg_catalog, public as
$$ select auth.uid() is not null and not freeborn_private.is_account_suspended(auth.uid()) $$;

create or replace function freeborn_private.can_view_member(p_owner uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, public as $$
  select freeborn_private.viewer_allowed() and (
    p_owner = auth.uid() or (
      not freeborn_private.is_account_suspended(p_owner)
      and not exists (select 1 from public.blocked_users b
        where (b.blocker_id = p_owner and b.blocked_id = auth.uid())
           or (b.blocker_id = auth.uid() and b.blocked_id = p_owner))
      and public.profile_is_public(p_owner)
      and (not coalesce((select s.incognito from public.user_private_settings s where s.user_id = p_owner), false)
        or exists (select 1 from public.user_swipes w where w.liker_id = p_owner and w.liked_id = auth.uid() and w.action = 'like')
        or exists (select 1 from public.matches m where m.status = 'active'
             and ((m.user_a = p_owner and m.user_b = auth.uid()) or (m.user_a = auth.uid() and m.user_b = p_owner))))
    ))
$$;

revoke all on all functions in schema freeborn_private from public, anon, authenticated;
grant execute on function freeborn_private.viewer_allowed(), freeborn_private.can_view_member(uuid)
  to authenticated, service_role;

-- 7. Blocks plus suspensions, for the server's interaction checks (server only).
create or replace view public.member_exclusions as
  select b.id, b.blocker_id, b.blocked_id from public.blocked_users b
  union all
  select s.id, s.account_id, p.id from public.suspensions s
    join public.user_profiles p on p.id <> s.account_id where s.active and s.account_id is not null
  union all
  select s.id, p.id, s.account_id from public.suspensions s
    join public.user_profiles p on p.id <> s.account_id where s.active and s.account_id is not null;
revoke all on public.member_exclusions from public, anon, authenticated;

-- 8. RLS. RESTRICTIVE policies are ANDed with every existing permissive policy.
do $$
declare t record;
begin
  for t in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r','p') and c.relrowsecurity
  loop
    execute format('drop policy if exists freeborn_not_suspended on public.%I', t.relname);
    execute format('create policy freeborn_not_suspended on public.%I as restrictive for all to authenticated
      using ((select freeborn_private.viewer_allowed())) with check ((select freeborn_private.viewer_allowed()))', t.relname);
  end loop;
end $$;

drop policy if exists "Discoverable members' photos are visible" on public.profile_photos;
create policy "Discoverable members' photos are visible" on public.profile_photos
  for select to authenticated using (freeborn_private.can_view_member(user_id));
-- The older public predicates let any signed-in caller probe other accounts over RPC.
revoke execute on function public.profile_photo_visible_to(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.profile_is_public(uuid) from public, anon, authenticated;

-- 9. Realtime: chat and call topics require both participants to be eligible.
create or replace function public.can_use_chat_topic(p_topic text, p_write boolean)
returns boolean language sql stable security definer set search_path = pg_catalog, public as $$
  select case
    when p_write is null or not freeborn_private.viewer_allowed() then false
    when p_topic ~ '^fb-chat:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      exists (select 1 from public.matches m
        where m.id = substring(p_topic from 9)::uuid
          and (select auth.uid()) in (m.user_a, m.user_b)
          and m.status in ('active','archived')
          and not exists (select 1 from public.member_exclusions b
            where (b.blocker_id = m.user_a and b.blocked_id = m.user_b)
               or (b.blocker_id = m.user_b and b.blocked_id = m.user_a)))
    else false
  end
$$;

create or replace function public.can_use_call_topic(p_topic text, p_write boolean)
returns boolean language sql stable security definer set search_path = pg_catalog, public as $$
  select case
    when not freeborn_private.viewer_allowed() then false
    when p_topic = 'fb-ring:' || (select auth.uid())::text then not p_write
    when p_topic like 'fb-ring:%' and p_write then exists (
      select 1 from public.call_sessions cs join public.matches m on m.id = cs.match_id
      where cs.caller_id = (select auth.uid()) and p_topic = 'fb-ring:' || cs.callee_id::text
        and cs.status = 'ringing' and cs.expires_at > now() and m.status = 'active'
        and not exists (select 1 from public.member_exclusions b
          where b.blocker_id = cs.caller_id and b.blocked_id = cs.callee_id
             or b.blocker_id = cs.callee_id and b.blocked_id = cs.caller_id))
    when p_topic ~ '^fb-call:[0-9a-fA-F-]{36}$' then exists (
      select 1 from public.call_sessions cs join public.matches m on m.id = cs.match_id
      where cs.id = substring(p_topic from 9)::uuid
        and (select auth.uid()) in (cs.caller_id, cs.callee_id)
        and cs.status in ('ringing','active') and cs.expires_at > now() and m.status = 'active'
        and not exists (select 1 from public.member_exclusions b
          where b.blocker_id = cs.caller_id and b.blocked_id = cs.callee_id
             or b.blocker_id = cs.callee_id and b.blocked_id = cs.caller_id))
    else false
  end
$$;

drop policy if exists freeborn_not_suspended on realtime.messages;
create policy freeborn_not_suspended on realtime.messages as restrictive for all to authenticated
  using ((select freeborn_private.viewer_allowed())) with check ((select freeborn_private.viewer_allowed()));
