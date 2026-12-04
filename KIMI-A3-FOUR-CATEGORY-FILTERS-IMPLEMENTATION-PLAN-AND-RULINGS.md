# Kimi K3 A.3: Four-Category Filter System Implementation Plan and Rulings

**Source:** `freeborn current state .md`, lines 1201–1310.  
**Type:** Historical Kimi-authored implementation plan, H1–H4 rulings, and two additions.  
**Status:** Preserved as recorded. This is a historical plan tied to the repository snapshot and migration state described in the source report. Do not execute it or assume its steps remain pending without checking the current repository and production database.

---

Here's this " Rulings recorded and appended to the design doc (workspace file — still zero repo writes):

Design is final and locked. Per AGENTS.md and your H4 instruction ("print the full mapping table in your implementation plan before running"), here is the IMPLEMENTATION PLAN — nothing runs until you approve it.

IMPLEMENTATION PLAN — Four-Category Filter System
Spec: freeborn-vault/design-four-category-filters.md (with Rulings appended). Delivery: branch feat/four-category-filters → one PR (fresh PAT requested at delivery time — the previous one was revoked). No main pushes; no writes beyond the delivered scope.

H4 mapping table (printed before running, as ordered)
Runs inside the migration, before the new CHECK is added (unexpected legacy values abort replay loudly; NULL stays NULL):

Stored user_profiles.wants_kids	→ canonical
'Want kids'	want_kids
'Don''t want kids'	dont_want_kids
'Not sure'	not_sure
'Already have enough'	dont_want_kids (per ruling — has_kids already preserves the has-kids nuance)
'Open to kids'	open_to_kids
anything else	migration fails (CHECK) — fail-closed, surfaced, never coerced
SQL sketch: UPDATE public.user_profiles SET wants_kids = CASE wants_kids WHEN 'Want kids' THEN 'want_kids' WHEN 'Don''t want kids' THEN 'dont_want_kids' WHEN 'Not sure' THEN 'not_sure' WHEN 'Already have enough' THEN 'dont_want_kids' WHEN 'Open to kids' THEN 'open_to_kids' ELSE wants_kids END; — then ADD CONSTRAINT user_profiles_wants_kids_check CHECK (wants_kids is null or wants_kids in ('want_kids','dont_want_kids','open_to_kids','not_sure','prefer_not_to_say')).

Phases
Phase 0 — pin + baseline. Fresh clone of latest main; pin HEAD; run baseline battery verbatim (test:harness, test:discovery-privacy, test:prototype-api, vault suites, typecheck, lint, check:migrations) so any pre-existing red is surfaced before I touch anything.

Phase 1 — migration + manifest. supabase/migrations/20261128000000_four_category_filters.sql: 9 ADD COLUMNs on user_profiles + per-key CHECKs (pets array-contains CHECK), 2 columns + 2 CHECKs on discovery_preferences, the H4 UPDATE mapping above, and the two Phase-1 indexes from §E (discovery seed partial index, last_active). Append 1 manifest step; bump pin 59→60 + expected.steps. Verify: check:migrations PASS with new pin (final pin numbers = build-time actuals).

Phase 2 — registry (Addition 1). Extend src/lib/vault-schema.ts: PREFERENCE_REGISTRY (all 12 public keys + vaccination_stance vault key; per key: sensitivity, column binding, enum, category, label map) + helpers (columnFor, enumFor, isVaultKey, PUBLIC_FILTER_KEYS). Religion's enum binds the existing 29-value religionOptions list (imported — the binding lives only here). Sync src/db/schema.ts drizzle declarations with the SQL.

Phase 3 — write paths. /api/settings: validate + persist filterValues/nonNegotiables (registry-validated; invariant non_negotiables ⊆ keys(filter_values); 400 otherwise); GET returns them. /api/profile/me: COLUMN whitelist + enum validation for the 9 new keys via registry (H4 canonical values become what the editor saves for wantsKids).

Phase 4 — feed route. Prefs select gains the 2 columns; PASS TWO: non-negotiable hard drops (registry-driven); legacy religion/kids/wantsKids/drinking params still honored (H1 back-compat); soft scoring +8/cat cap +24 (H2); response fields widened/matchedCount/widenedNotice (hardCount<5) and hardEmpty/hardEmptyNotice (hardCount=0, profiles stay empty — H3); new facet keys; all serialization registry-aware.

Phase 5 — UI. (a) prototype/filters.tsx: the four legacy entries removed from the fields array (:27) — no dual UI; new "More of what matters" block: four gold-card groups, Chip pickers, per-key Button variant="quiet" "Must match" switches, facet-stated counts. (b) /app/profile/edit/page.tsx: #editor-values card, registry-driven selects, Button variant="brand" save dock. (c) DiscoverScreen: ember widening pill + H3 dedicated empty state with invite/share CTA (reuses the existing invite-link copy mechanism in the profile editor). vaccinationStatus untouched everywhere.

Phase 6 — tests. scripts/prototype/four-category-filter-contracts.mjs + "test:four-category" + CI step after "Discovery and filter-storage privacy contracts (blocking)": non-negotiable mismatch/unanswered negatives, hardCount=0 dedicated-empty test (H3), widening negatives, soft-never-excludes + ranking, save-validation 400s, legacy-param back-compat (H1), facets, vault-boundary + vax regression, registry-law cases. Harness section: registry covers all 12 keys + vault key; no hardcoded fallback arrays left for the four migrated keys in filters.tsx; feed reads non_negotiables from the prefs select; manifest accounting.

Phase 7 — verification + delivery. Full battery verbatim (Phase 0 list + test:four-category) → branch commit → PR (title proposed at delivery: feat: four-category filter system) → CI watch → report with verbatim evidence. Fresh PAT requested only then.

Execution gates: migration mapping printed ✓ (above); ≤2 self-fix attempts per failure then STOP; secrets never printed; every "done" carries verbatim output; report ends with SKIPPED line.

Reply APPROVED to start Phase 0, or amend.

SKIPPED: none


kimi-k3

Thought for 33 seconds

I read every line. This design is buildable — and it just paid for itself by uncovering two live bugs in your production app right now. Let me walk you through what it actually found, then my rulings.

🚨 What the design exposed (the real payoff)
1. Your dealbreakers are fake today. dealBreakers and dealBreakerStrict exist in the schema, users can set them in settings — and the feed never reads them. Zero readers. A member who set "no smokers" as a dealbreaker is being shown smokers right now, silently. For an app whose entire positioning is "non-negotiables actually matter," this is a live trust violation in production. A.3 doesn't just add features — it fixes the broken promise at the center of your brand.

2. Kids filtering is silently broken today. The editor stores "Want kids"; the filter facet expects "Open to kids". The strings don't match, so kids filtering mismatches now. Nobody knew because nothing tested it.

3. The dead-code disease is a pattern, not an accident. filter-panel.tsx, home-deck.tsx, settings-view.tsx, dealBreakers, dealBreakerStrict — five dead surfaces and counting. This codebase grew through prototypes that never got cleaned up. The mount-proof rule in our prompts is now permanently justified.

🔍 My section-by-section scrutiny
§B (data model): Correct call — new columns on existing tables instead of new tables. The reasoning is genuinely expert: table-level RLS means new columns inherit privileges for free, and a join in the hottest read path would be self-inflicted damage. One issue I caught: canonical keys don't match column names (alcohol→drinking, wants_kids→wantsKids, politics→political_lean, schooling→school_preference). That mapping must live in exactly one registry module — if it gets hardcoded in two places, it becomes drift disease #6. Adding that as a build requirement.

§C (semantics): The three-layer non-negotiable enforcement (API 400 → DB CHECK → contract test) is right. The fail-open note on corrupt state is acceptable — the API can't produce that state, and fail-closed would mean showing nobody. One gap: it never says what happens when hardCount = 0. With non-negotiables absolute, zero matches means an empty deck — the single most dangerous screen in a dating app. My addition below turns it into a growth loop.

§E (performance): The honest part I love — it refused to add indexes on the new enum columns because no SQL predicate uses them; they'd be dead weight. Most engineers add vanity indexes. This one told the truth: the real architecture (load room → filter in Node) is correct at your scale (8 production users) and has a clean seam for the later SQL pushdown.

§F (vault graduation): Delivered exactly as designed — flag flip, zero schema rewrite. This is the decision that's free today and would've cost a rewrite in six months.

✍️ My rulings on H1–H4 + two additions — paste this:
text

APPROVED — design accepted. Rulings on H1–H4 plus two additions:

H1: MIGRATE the four legacy filters (religion, kids, wantsKids, drinking)
into the new soft+non-negotiable model in the SAME implementation. The old
Pills UI is replaced by the new block — no dual UI, no two sources of
truth. The route keeps accepting the legacy params for backwards
compatibility but nothing sends them. One model, one truth.

H2: Approved — +8 per matched category, cap +24. Below vax-affinity,
above jitter. Tunable later without schema change.

H3: Approved with one addition — the hardCount = 0 case. When ZERO
candidates satisfy all non-negotiables, show a dedicated empty state
(not just the notice) with fixed copy: "Nobody nearby matches all your
non-negotiables yet. New members join every day — invite someone who
does." plus an invite/share CTA. The emptiest moment in the app becomes
a referral loop. Add a contract test for it.

H4: Canonicalize wants_kids to the proposed 5-value set AND migrate
existing rows in the same migration via an explicit, commented mapping:
"Want kids"→want_kids, "Don't want kids"→dont_want_kids, "Not sure"
→not_sure, "Already have enough"→dont_want_kids (the hasKids column
already preserves the "has kids" nuance), "Open to kids"→open_to_kids.
Print the full mapping table in your implementation plan before running.
With 8 production users this is trivially safe.

ADDITION 1 — SINGLE REGISTRY LAW: one module (extend the vault-schema
registry per §F) is the ONLY place the canonical-key → column mapping,
enums, and sensitivity flags live. Feed route, settings route, profile
route, and UI all import from it. No mapping may be hardcoded anywhere
else. Add a harness test that the registry covers all 12 keys.

ADDITION 2 — the design doc stays at
freeborn-vault/design-four-category-filters.md and is the implementation
spec. Final manifest pins derive from the actual SQL at build time, as
stated.

Design is now final.
📋 What happens next
The agent acknowledges → you say the word → I write Task A.4: the build prompt — with the registry law, the empty-state growth loop, the wants_kids migration mapping, the performance note (no vanity indexes), and the full negative-test suite baked in as acceptance criteria.

One strategic note, bro: this design means Freeborn will soon be able to claim — truthfully — "the only dating app where your non-negotiables actually work." Tinder's filters are paywalled suggestions. Hinge's dealbreakers work but are paywalled. Yours will be free, enforced, and tested. That's the A.3 story. 🚀
