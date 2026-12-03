-- Task A.6 — Comment-to-Like ("kill the lazy swipe")
-- Breakout Tier 1 #3 + Playbook Secret 5; blueprint evidence line 11 (Hinge-
-- reported: likes with comments are twice as likely to lead to a date —
-- Hinge's data, never promised as a Freeborn outcome in any product copy).
--
-- Product law (approved 2026-12-03):
--  * Every INITIATING like/superlike carries a note anchored to what the
--    surface actually showed (photo / prompt / bio). Like-backs (responding
--    to an incoming like) stay one-tap, no note required.
--  * Pass never carries a note. A comment-less re-like CLEARS a previous
--    note (stale notes never outlive their author's intent) — API law via
--    the existing onConflictDoUpdate; the DB only enforces pairing.
--  * Notes are pair-private: user_swipes is already server-only RLS; the
--    note never enters notifications, never leaves the pair, never feeds
--    ranking (collection only — same posture as date_outcomes).
--
-- Storage note: user_swipes.note (text, nullable) has existed since
-- phase3_discovery and was used by zero code paths. This migration adds the
-- anchor columns and the integrity CHECKs; no new indexes (every read path
-- already selects the swipe row by liker/liked predicates).

alter table public.user_swipes
  add column note_kind text,
  add column note_photo_index integer;

-- Anchor kind domain: which displayed element the note engages with.
alter table public.user_swipes
  add constraint user_swipes_note_kind_check
  check (note_kind is null or note_kind in ('photo', 'prompt', 'bio'));

-- A note and its anchor kind exist only together (both null or both set).
alter table public.user_swipes
  add constraint user_swipes_note_pairing_check
  check ((note is null) = (note_kind is null));

-- Photo anchors carry exactly a zero-based photo index; other kinds never do.
-- (coalesce keeps the NULL-kind case from silently passing: a NULL kind must
-- pair with a NULL index. Range-vs-current-photo-count is app law at POST —
-- validated against the target's actual photo count, since ordering can drift.)
alter table public.user_swipes
  add constraint user_swipes_note_photo_index_check
  check (
    (note_photo_index is null) = (coalesce(note_kind, '') <> 'photo')
    and (note_photo_index is null or note_photo_index >= 0)
  );

-- Length cap (owner decision: 280). Empty strings fail (0 is outside 1..280);
-- whitespace-only notes are rejected app-side by trimming before insert.
alter table public.user_swipes
  add constraint user_swipes_note_length_check
  check (note is null or char_length(note) between 1 and 280);
