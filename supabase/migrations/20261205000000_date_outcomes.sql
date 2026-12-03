-- Task A.5 — Private Date-Outcome Loop ("We met")
-- Blueprint (controlling spec, part 12 / line 1233): the outcome question is
-- asked ONLY after a member voluntarily reports that an offline date occurred;
-- it is never inferred from contact exchange. Reports are private to the
-- reporter: no cross-member reads, no public serialization, no ranking effect.
-- One row per (match_id, reporter_id) — the reporter edits within the window
-- enforced by the API route, never by overwriting history silently.

create table public.date_outcomes (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.matches(id) on delete cascade,
  reporter_id uuid not null references public.user_profiles(id) on delete cascade,
  -- Fail-closed: only confirmed meetings are recorded today. "Planned",
  -- "cancelled" and similar future states are a separate later task and must
  -- widen this CHECK explicitly, never silently.
  met boolean not null default true check (met),
  want_again boolean,
  reported_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint date_outcomes_reporter_window_check check (reported_at <= updated_at)
);
-- One outcome per reporter per match, ever. The 24h edit window is application
-- law (API route); the DB makes silent re-reports impossible regardless.
create unique index date_outcomes_match_reporter_key
  on public.date_outcomes (match_id, reporter_id);
create index date_outcomes_reporter_time_idx
  on public.date_outcomes (reporter_id, reported_at desc);

-- Same server-only posture as member_notices / member_email_outbox
-- (20261122000000): browser JWT roles cannot select or mutate; only the
-- server-held roles reach this table.
do $$ declare t text; begin
 foreach t in array array['date_outcomes'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('alter table public.%I force row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant all on public.%I to service_role',t);
 if exists(select 1 from pg_roles where rolname='freeborn_runtime') then
 execute format('grant select,insert,update,delete on public.%I to freeborn_runtime',t);
 execute format('create policy server_access on public.%I for all to freeborn_runtime using (true) with check (true)',t);
 end if;
 end loop;
end $$;
