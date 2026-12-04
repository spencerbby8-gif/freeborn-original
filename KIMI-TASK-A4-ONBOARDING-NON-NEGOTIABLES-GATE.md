# Kimi K3 Task A.4: Onboarding Non-Negotiables Gate

**Source:** `freeborn current state .md`, lines 253–378.  
**Type:** Historical Kimi-authored implementation prompt and accompanying review checklist.  
**Status:** Preserved from the source report. Verify all repository paths, APIs, registry details, and product decisions against the current codebase before reuse.

**Source discrepancy:** The prompt refers to `DECISIONS.md #5` as a locked decision. The same source report records `DECISIONS.md` as **NOT FOUND** at line 237. Treat that approval reference as unverified. The separate corrected onboarding blueprint remains the controlling onboarding specification where requirements conflict.

---

kimi-k3
📋 TASK A.4 — Onboarding Non-Negotiables Gate (design + build, one task)
This is the feature that makes A.3 actually get used. Filters that exist but nobody sets = the dealBreakers disease all over again. This forces 3 non-negotiables before browsing — the Hinge-style friction that creates quality.

Send this to the same agent session:

text

TASK: Implement the Onboarding Non-Negotiables Gate — require 3
non-negotiables before a member can browse the deck.

CONTEXT:
- The Four-Category Filter System is LIVE in production (12 keys,
  non-negotiables enforced in the feed, honest widening, registry law).
- The Vault is LIVE (encrypted mutual-only preferences).
- Locked decision (DECISIONS.md #5): users must set 3 non-negotiables
  during onboarding before they can browse. This is deliberate friction
  — it filters out low-effort signups and guarantees every member has
  working filters from day one.
- The registry (src/lib/vault-schema.ts PREFERENCE_REGISTRY) is the
  single source of truth for all 12 public keys + vault key.
- The feed route already reads non_negotiables from
  discovery_preferences and enforces them as hard drops.
- The onboarding flow lives at src/app/onboarding/page.tsx +
  src/components/onboarding/* (steps-a, steps-b, flow, gate) +
  src/app/api/onboarding/{route,state,complete}. The profile editor is
  src/app/app/profile/edit/page.tsx. The filter UI is
  src/components/prototype/filters.tsx (DiscoveryFilters, proven live).
- Production design system: src/components/ui/button.tsx (brand/
  secondary/ghost/danger/quiet variants + loading), src/components/ui/
  chip.tsx (aria-pressed), gold-card patterns from profile-view.tsx.
- WARNING: verify every component is MOUNTED before modifying it.
  Dead-code components are a known disease in this codebase.

FEATURE SPEC:
1. During onboarding, AFTER the member completes their profile basics
   (photos, bio, etc.) but BEFORE they reach the deck, a new step
   appears: "What matters most?"
2. The step shows the 12 public preference keys grouped by category
   (Health & Body / Family / Faith & Values / Lifestyle), each with
   its closed-enum Chip options (from the registry).
3. The member must:
   a. Answer at least 3 keys (pick a value for each)
   b. Mark those 3 (or more) as "Must match" (non-negotiable)
4. They CANNOT proceed to the deck until 3 non-negotiables are set.
   The "Continue" button is disabled with honest copy:
   "Pick at least 3 things that matter to you. We'll only show you
   people who match."
5. A "Skip for now" option exists BUT is visually de-emphasized
   (variant="quiet", small, below the fold) and shows a confirmation:
   "You can set these later in Settings, but your matches will be
   better if you pick now." Skipping sets zero non-negotiables.
6. The answers write to BOTH:
   a. user_profiles columns (the "what I am" values) via the existing
      /api/profile/me path
   b. discovery_preferences (filter_values + non_negotiables) via the
      existing /api/settings path
   Both writes happen when the member taps Continue.
7. vaccination_stance (vault key) is NOT shown here. The vault consent
   card is a separate later task.

RULES:
- All enum values, labels, and key→column mappings come from the
  PREFERENCE_REGISTRY. No hardcoded arrays.
- UI uses production design-system primitives only (Button variants,
  Chip with aria-pressed, gold-card patterns). No prototype classes.
- The onboarding completion route (/api/onboarding/complete) must NOT
  be modified to write vault or filter data — the existing write
  paths handle it. Onboarding UI calls /api/profile/me and
  /api/settings directly.
- Verify every component you modify is actually mounted (import chain
  proof).
- The gate must be enforceable server-side: if a member has zero
  non-negotiables AND has not explicitly skipped, the deck route
  (/api/profiles) returns a flag that the client uses to redirect to
  the gate. This prevents URL-skipping.

VERIFICATION:
- npm run typecheck, npm run lint
- npm run test:harness (must stay green + new assertions)
- New contract test: scripts/prototype/onboarding-gate-contracts.mjs
  with assertions:
  a. Member with 0 non-negotiables and no skip flag → deck returns
     gate flag
  b. Member with 3 non-negotiables → deck returns profiles normally
  c. Member who skipped → deck returns profiles (with zero
     non-negotiables)
  d. The 3-non-negotiable minimum is enforced (2 → blocked, 3 → pass)
  e. Registry-law: no hardcoded enum arrays in the onboarding step
- npm script "test:onboarding-gate" + CI step after four-category
- check:migrations (no new migration needed — this uses existing
  columns)

DELIVERY:
- Branch feat/onboarding-gate off latest main
- One PR titled "feat: onboarding non-negotiables gate"
- Fresh PAT requested only at delivery time
- No production SQL. No vault changes. No new dependencies.

REPORTING LAW:
- Every claim cites file:line or verbatim output
- "NOT FOUND" where something doesn't exist
- End with: "SKIPPED: none" or "SKIPPED: [items + exact reason]"
- If any instruction contradicts the codebase, STOP and surface it

CONSTRAINTS: Follow AGENTS.md exactly. PLAN first (understanding in
3 bullets, exact file list, one sentence per change, what you will
NOT touch). Wait for APPROVED before writing any code.
🧠 What's baked into this prompt (the lessons)
Server-side gate enforcement — the client can always be bypassed. The deck route itself returns a flag, so URL-skipping doesn't work.
Skip option exists but is de-emphasized — forced friction without a safety valve = rage-quits. The skip is there, but it's quiet and confirms the trade-off.
Dual-write pattern — answers go to both user_profiles (what I am) and discovery_preferences (what I want + non-negotiable). One tap, two writes, no drift.
Registry law enforced — no hardcoded enums. The registry-law harness test from A.3 gets extended.
No new migration — this uses the columns A.3 just shipped. Zero schema risk.
Vault explicitly excluded — the vault consent card stays a separate task. Clean boundaries.
📤 When the plan comes back, I'm checking:
Which onboarding step file it modifies — and proof it's the live one
The server-side gate mechanism — exactly where the flag lives in the deck response
That skip is tracked — a member who skipped should be distinguishable from one who hasn't seen the gate yet
Paste me the plan when it lands. 🚀




Drop A.4
