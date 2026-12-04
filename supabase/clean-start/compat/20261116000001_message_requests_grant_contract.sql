-- Clean-replay grant contract fix (message_requests).
--
-- clean_replay_verification requires every authenticated table privilege to be
-- backed by a matching member RLS policy. The message_requests migration
-- inherits the baseline default privilege set (which includes DELETE), but
-- deleting a message request is server-only: no member DELETE policy exists,
-- and RLS already blocks the rows. Revoke the residual grant so the GRANT
-- layer matches the POLICY layer. Idempotent; additive to the reviewed replay
-- order; adds no grants and does not change any policy or runtime access.

revoke delete on table public.message_requests from anon, authenticated;
