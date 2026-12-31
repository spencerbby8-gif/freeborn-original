-- Removes only what this migration introduced for the suspension release.
-- The hidden-story and retention-job grants pre-exist on Production: keep them.
revoke select on public.member_exclusions from freeborn_runtime;
revoke execute on all functions in schema freeborn_private from freeborn_runtime;
revoke usage on schema freeborn_private from freeborn_runtime;
