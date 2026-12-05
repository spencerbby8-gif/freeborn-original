-- Four-category member-write grants (follow-up to 20261128000000_four_category_filters).
--
-- Evidence (traced 2026-12-05 from the production step-8 report
-- "permission denied for table user_profiles" on onboarding's "What matters
-- most?"):
--   * p0_security_core_20261101 established the column-level UPDATE allowlist
--     for authenticated on user_profiles ("members may edit profile content,
--     not grant themselves trust state") — relation-level UPDATE stays denied,
--     listed content columns are writable.
--   * four_category_filters added the nine preference columns below but never
--     extended that allowlist (the file contains no grant/revoke statement).
--   * POST /api/profile/me (registry apiField -> column) is called by
--     onboarding step 8 (ValuesGate "what I am" answers) and writes those
--     columns as role authenticated; with a column missing from the allowlist
--     PostgreSQL raises "permission denied for table user_profiles" (reproduced
--     locally against the replayed schema: update ... set diet=... as
--     authenticated fails with exactly that message, while a granted column
--     such as drinking updates cleanly).
--
-- Scope: content/preference columns only — the same member-editable class the
-- p0 allowlist already covers. The user_profiles_member_write_guard trigger,
-- the own-row RLS policies, and the value CHECK constraints all still bind;
-- no trust-state or verification column is touched, and anon is untouched.
grant update (
  diet,
  cannabis,
  fitness_level,
  school_preference,
  practice_level,
  political_lean,
  living_setting,
  relocation_openness,
  pets
) on public.user_profiles to authenticated;
