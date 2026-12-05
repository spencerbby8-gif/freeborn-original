-- Task A.7 — Daily likes quota ledger ("8 likes/day, never chats")
-- Owner rulings (2026-12-04):
--   * Maximum 8 outbound positive likes per UTC calendar day.
--   * Super Likes count toward the 8.
--   * Like-backs and matched re-likes are EXEMPT (responding never consumes).
--   * Passes do not count.
--   * Applies to all current accounts until a real premium subscription exists
--     (no paid tier exists today — no exemption column is invented here).
--   * Chats and messages are NEVER restricted by this ledger.
--   * Undo/unlike NEVER refunds a consumed slot: the ledger is increment-only
--     per (member, UTC day), so an undo -> re-like cycle can only consume
--     another slot, never bypass the cap.
--
-- Atomicity: the API increments inside the swipe transaction with
--   INSERT ... ON CONFLICT DO UPDATE SET consumed = consumed + 1
--   WHERE consumed < 8 RETURNING consumed
-- so concurrent requests serialize on the ledger row and can never push a
-- day past 8 (a failed WHERE returns no row -> the API answers 429).
--
-- Server-only posture (same as date_outcomes / member_notices): browser JWT
-- roles cannot read or write this table; only the server-held roles reach it.

create table public.daily_like_usage (
  member_id uuid not null references public.user_profiles(id) on delete cascade,
  -- UTC calendar day (the API writes new Date().toISOString()[0..10]).
  usage_date date not null,
  consumed integer not null default 0,
  primary key (member_id, usage_date),
  constraint daily_like_usage_consumed_check check (consumed between 0 and 8)
);

do $$ declare t text; begin
 foreach t in array array['daily_like_usage'] loop
   execute format('alter table public.%I enable row level security', t);
   execute format('alter table public.%I force row level security', t);
   execute format('revoke all on public.%I from public,anon,authenticated', t);
   execute format('grant all on public.%I to service_role', t);
   if exists(select 1 from pg_roles where rolname='freeborn_runtime') then
     execute format('grant select,insert,update,delete on public.%I to freeborn_runtime', t);
     execute format('create policy server_access on public.%I for all to freeborn_runtime using (true) with check (true)', t);
   end if;
 end loop;
end $$;
