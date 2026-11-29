-- Four-Category Filter System (additive): closed-enum public preference values
-- plus per-member filter selections and non-negotiable flags. Nothing existing
-- is modified, renamed or dropped — except the two explicitly ruled value
-- canonicalizations below (wants_kids per ruling H4; drinking required by the
-- approved design spec §B alcohol enum, same fail-closed pattern). The Vault is
-- untouched; vaccination_status is deliberately untouched.
-- PRODUCTION APPLICATION IS A SEPARATE AUTHORIZED TASK (Rule 8): this file is
-- created, statically verified and reviewed here; it replays cleanly on the
-- clean-start chain.

-- 1) New value columns on user_profiles. NULL = the member has not answered;
--    every consumer must treat NULL as "no answer", never as a match or a
--    mismatch for hard-filter purposes at the storage layer.
alter table public.user_profiles add column if not exists diet text;
alter table public.user_profiles add column if not exists cannabis text;
alter table public.user_profiles add column if not exists fitness_level text;
alter table public.user_profiles add column if not exists school_preference text;
alter table public.user_profiles add column if not exists practice_level text;
alter table public.user_profiles add column if not exists political_lean text;
alter table public.user_profiles add column if not exists living_setting text;
alter table public.user_profiles add column if not exists relocation_openness text;
alter table public.user_profiles add column if not exists pets text[] not null default '{}';

-- 2) Closed-enum CHECKs for the new columns. Closed enums only; no free text.
alter table public.user_profiles add constraint user_profiles_diet_check
  check (diet is null or diet in ('omnivore','pescatarian','vegetarian','vegan','halal','kosher','other','prefer_not_to_say'));
alter table public.user_profiles add constraint user_profiles_cannabis_check
  check (cannabis is null or cannabis in ('never','socially','regularly','prefer_not_to_say'));
alter table public.user_profiles add constraint user_profiles_fitness_level_check
  check (fitness_level is null or fitness_level in ('rarely','moderate','dedicated','athlete','prefer_not_to_say'));
alter table public.user_profiles add constraint user_profiles_school_preference_check
  check (school_preference is null or school_preference in ('homeschool','public_school','private_school','undecided','prefer_not_to_say'));
alter table public.user_profiles add constraint user_profiles_practice_level_check
  check (practice_level is null or practice_level in ('daily','weekly','holidays','rarely','secular','prefer_not_to_say'));
alter table public.user_profiles add constraint user_profiles_political_lean_check
  check (political_lean is null or political_lean in ('progressive','liberal','moderate','conservative','libertarian','apolitical','prefer_not_to_say'));
alter table public.user_profiles add constraint user_profiles_living_setting_check
  check (living_setting is null or living_setting in ('urban','suburban','rural','homestead'));
alter table public.user_profiles add constraint user_profiles_relocation_openness_check
  check (relocation_openness is null or relocation_openness in ('open','considering','not_open','prefer_not_to_say'));
alter table public.user_profiles add constraint user_profiles_pets_check
  check (pets <@ array['dog_owner','cat_owner','both','other_pets','no_pets','allergic','prefer_not_to_say']::text[]);

-- 3) Ruling H4 — wants_kids canonicalization. Approved mapping, applied BEFORE
--    the CHECK so an unexpected legacy value aborts replay loudly (fail-closed),
--    never silently coerced. NULL stays NULL.
--    'Want kids'          -> want_kids
--    'Don''t want kids'   -> dont_want_kids
--    'Not sure'           -> not_sure
--    'Already have enough'-> dont_want_kids (has_kids preserves the has-kids nuance)
--    'Open to kids'       -> open_to_kids
update public.user_profiles set wants_kids = case wants_kids
  when 'Want kids' then 'want_kids'
  when 'Don''t want kids' then 'dont_want_kids'
  when 'Not sure' then 'not_sure'
  when 'Already have enough' then 'dont_want_kids'
  when 'Open to kids' then 'open_to_kids'
  else wants_kids
end;
alter table public.user_profiles add constraint user_profiles_wants_kids_check
  check (wants_kids is null or wants_kids in ('want_kids','dont_want_kids','open_to_kids','not_sure','prefer_not_to_say'));

-- 4) drinking canonicalization — design spec §B defines the alcohol enum as
--    never/rarely/socially/regularly/sober/prefer_not_to_say and ruling H1
--    migrates the drinking filter into that one model, so the stored values
--    canonicalize with the same update-before-CHECK fail-closed pattern.
--    'Never'->never  'Rarely'->rarely  'Socially'->socially  'Regularly'->regularly.
--    The editor never offered other values; an unmapped value aborts replay.
update public.user_profiles set drinking = case drinking
  when 'Never' then 'never'
  when 'Rarely' then 'rarely'
  when 'Socially' then 'socially'
  when 'Regularly' then 'regularly'
  else drinking
end;
alter table public.user_profiles add constraint user_profiles_drinking_check
  check (drinking is null or drinking in ('never','rarely','socially','regularly','sober','prefer_not_to_say'));

-- 5) Filter selections on discovery_preferences: what I want (match-any value
--    sets per key) plus which keys are non-negotiable (hard filters). Keys are
--    the canonical registry keys; the registry (src/lib/vault-schema.ts) is the
--    single source of truth for key -> column and enums (Addition 1).
alter table public.discovery_preferences
  add column if not exists filter_values jsonb not null default '{}'::jsonb,
  add column if not exists non_negotiables text[] not null default '{}';
alter table public.discovery_preferences add constraint discovery_preferences_filter_values_json_check
  check (jsonb_typeof(filter_values) = 'object');
alter table public.discovery_preferences add constraint discovery_preferences_non_negotiables_keys_check
  check (non_negotiables <@ array['diet','alcohol','cannabis','fitness','schooling','wants_kids','religion','practice','politics','living_setting','pets','relocation']::text[]);

-- 6) Phase-1 indexes (design §E): the discovery seed query filters
--    onboarding_stage/profile_status/discoverable on every deck request; the
--    recency scorer orders by last_active_at. Capacity-phase pushdown indexes
--    are a separate later task and deliberately not added here.
create index if not exists user_profiles_discovery_seed_idx
  on public.user_profiles (onboarding_stage, profile_status)
  where discoverable and handle is distinct from 'preview_visitor';
create index if not exists user_profiles_last_active_idx
  on public.user_profiles (last_active_at);
