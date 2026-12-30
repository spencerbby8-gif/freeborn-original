# Freeborn — Security & Reliability Backlog

> **2026-12-30 closeout:** SB-02 `bolt-runtime-patch-02f8068f` now returns 404 (not in the function list).
> New, HIGH: suspension was enforced only by the web client (fix in PR #145, unmerged); direct REST photo reads
> still ignore suspensions and blocks. See `docs/operations/CLOSEOUT-2026-12-30.md`.

**Recorded:** 2026-12-04 · **Source:** full read-only project audit of 2026-12-04 against `main` @ `c32cec26a59717daac0fd4685eca8e26ebb3646a` (repo, hosted Supabase `ihwtpwlszegrjgakqsxx`, Vercel `prj_3Y6fEI3YedWsffXGHXWPwesu7BOL`).
**Scope of this document:** documentation and backlog management only. No remediation, feature work, or configuration change is performed or authorized by this file.
**Governing rules:** `AGENTS.md` (Build Constitution), `CHECKLIST.md` (owner rulings), `FREEBORN-WEB-APP-VERIFICATION-AND-WIRING-PROTOCOL (1).md` (v2.0), `SECURITY.md` (rotation runbook), corrected Onboarding Blueprint pins L1233 / L1288.

---

## Re-verification — 2026-12-30 (read-only; nothing remediated)

| ID | Previous | Now | Next |
|---|---|---|---|
| SB-01 | Reported live 10-27 | Legacy `anon` and `service_role` keys still enabled. Historical keys not re-tested. GitHub returned no secret-scanning alerts. Engine variables were last updated 11-07, which does not prove rotation | Owner rotates; revoke tokens shared in chat |
| SB-02 | Unknown provenance | Static public file server for an unrelated 41,921-byte patch (SHA-256 `0b5cb000…e5367`); no secrets matched, no env or DB use, 0 calls in 23 h | Owner approves deletion |
| SB-03 | 62 vs 37 | 71 ledger entries vs 40 files; Supabase Preview still failing | Deferred |
| SB-04 | Min length 6 | **Min length 12.** HIBP off, CAPTCHA off; owner MFA not checked | Owner |
| SB-05 | No cap, no throttle | Daily cap shipped; no per-minute throttle | Batch 3 |
| SB-06 | FB-15 appears inert | **FB-15 is scheduled every minute and has run since 11-02** (18 retention jobs completed) | Owner confirms enabled is intended |
| SB-07 | Gaps | Not re-surveyed | Deferred |
| SB-08 | Not verified | RLS forced on 59/59; member-session matrix still not run | Needs test environment |
| SB-09 | Not started | `db-verification.yml` exists; `scripts/verification/` does not | Deferred |
| SB-10 | Gap | Signed-out public pages walked only | Needs test accounts |

New: branch Preview database strings stored as plain-type variables; `freeborn.netlify.app` still public.

---

## 0. How to read this backlog

| Field | Meaning |
|---|---|
| **Status** | Every item is **NOT STARTED** or **DEFERRED**. Nothing here is complete. Status may change only after the owner approves the corresponding work, per the CHECKLIST standing rule. |
| **Severity** | Audit ranking: HIGH / MEDIUM / LOW (informational). |
| **Evidence class** | VERIFIED (direct evidence, dated) · FAILED (direct evidence of defect) · UNVERIFIED (insufficient access/evidence at the stated date) · CONFLICT (documentation vs. reality). Historical claims keep their original date and are **not** re-presented as freshly confirmed. |
| **Scheduling** | This backlog executes as the **final dedicated security-hardening phase, after the remaining Freeborn product work** — **except** items flagged **⚠ IMMEDIATE OWNER ATTENTION** (credentials confirmed exposed and reported still active, or a confirmed active security-relevant condition). Those require owner action now; the owner may pull any item forward at any time. |
| **Secrets** | This document stores **names and evidence references only**. No credentials, tokens, keys, connection strings, or secret values are recorded here, and none may ever be added. |

### ⚠ IMMEDIATE OWNER ATTENTION (outstanding as of 2026-12-04)

- **SB-01** — credentials exposed in public git history and **reported still active** (liveness last confirmed 2026-10-27; **not re-tested on 2026-12-04 → UNVERIFIED today**).
- **SB-02** — **confirmed active** untracked Edge Function `bolt-runtime-patch-02f8068f` with `verify_jwt=false` and unknown provenance (VERIFIED 2026-12-04).

Everything else below is **DEFERRED** to the security-hardening phase unless the owner promotes it.

---

## 1. Immediate items

### SB-01 — Credential rotation & historical secret exposure
- **Status:** NOT STARTED — **⚠ IMMEDIATE OWNER ATTENTION** (owner/provider action only; no agent remediation authorized)
- **Severity:** HIGH
- **Evidence (historical, from `SECURITY.md`, audit date 2026-10-27 — preserved as recorded, not re-confirmed in 2026-12-04):**
  - Historical commit `51d5e62` tracked `.env` blobs (Netlify build artifacts) with real-looking values; values deliberately not reproduced anywhere.
  - Antigravity engine key (`ANTIGRAVITY_FREE_API_KEY`): **reported LIVE** on 2026-10-27 (production `/api/health/engines` key SHA prefix matched the historical key). **UNVERIFIED on 2026-12-04.**
  - Netlify PAT: **reported LIVE** on 2026-10-27 (`GET /api/v1/user` → HTTP 200). **UNVERIFIED on 2026-12-04.**
  - Supabase pooler/DB password from the blob: reported **DEAD** (auth failure) on 2026-10-27 — already rotated.
  - Legacy `service_role` JWT: present in the Supabase API key list and **shared with the out-of-scope `freeborn-web` Vercel project** using the same project ref — rotation requires coordination or that project breaks.
  - GitHub PATs: one previously pasted in chat (revocation status unknown); task-supplied PATs are owner-revocable at any time.
  - `npm run check:secrets` (blocking in CI, green on 2026-12-04: 1,182 files scanned) prevents **new** leaks in the current tree only; it does not invalidate live keys.
- **Dependencies:** provider accounts (Antigravity, Netlify, GitHub, Supabase dashboard); coordination with the `freeborn-web` project owner for the shared JWT.
- **Recommended remediation:** rotate every exposed-and-live credential at the provider, update the matching Vercel env var **names** (`ANTIGRAVITY_FREE_API_KEY`, etc.), revoke stale GitHub/Netlify PATs, and record completion dates in `SECURITY.md`. Optional history rewrite (`git filter-repo`) is explicitly secondary — rotation is the real fix on a public repo — and must be coordinated with Vercel (commit SHAs change).
- **Required approval:** owner (provider access; `freeborn-web` coordination).

### SB-02 — Untracked active Edge Function `bolt-runtime-patch-02f8068f`
- **Status:** NOT STARTED — **⚠ IMMEDIATE OWNER ATTENTION** (review/remove decision)
- **Severity:** HIGH
- **Evidence (VERIFIED 2026-12-04, read-only `list_edge_functions` on `ihwtpwlszegrjgakqsxx`):**
  - Function exists hosted: slug `bolt-runtime-patch-02f8068f`, name "Bolt Android runtime patch 02f8068f", **status ACTIVE**, version 1, **`verify_jwt=false`**, `created_at`/`updated_at` epoch `1794149814754` ms (≈ 2026-11-08).
  - Repository `supabase/functions/` contains **only** `fb14-storage-cleanup` and `fb15-selfie-retention` — the bolt function is **not in the repo** (FAILED: repo does not represent hosted state for this object).
  - Consequences: invisible to CI, code review, `check:secrets`, and migration/execution provenance; callable without JWT verification; provenance unknown (name suggests creation by an external tool).
- **Dependencies:** owner knowledge of why/when it was created.
- **Recommended remediation:** owner review → either **remove** it (preferred if unused) or **import it into the repo** with review, `verify_jwt` decision, and documented purpose; after either path, re-inventory hosted Edge Functions against the repo.
- **Required approval:** owner (hosted Supabase change — Hosted DDL/function law applies).

---

## 2. Deferred backlog (security-hardening phase, after remaining product work)

### SB-03 — Supabase migration-ledger divergence & Preview check failures
- **Status:** DEFERRED (security-hardening phase) — currently failing signal
- **Severity:** MEDIUM (schema-provenance / assurance)
- **Evidence (VERIFIED 2026-12-04):**
  - Hosted `supabase_migrations.schema_migrations` holds **62 versions**; repo `supabase/migrations/` holds **37 files** → **37 remote-only versions** (mostly auto-timestamps 2026-10-23 → 2026-11-15, plus `20261203024218`, `20261203222431`, `20261204055559`, `20261204055615`, `20261204055624`) and **12 local-only files** (`fb14*` ×3, `fb15*` ×2, `fix_profile_update_noop`, `hidden_story_authors`, `chat_realtime_fresh_authorization`, `mutual_filter_vault`, `four_category_filters`, `date_outcomes`, `like_notes`).
  - Column-level checks proved the DDL of the six feature migrations **is present hosted** despite missing ledger IDs → applied under different version identifiers (provenance CONFLICT).
  - Supabase GitHub App check **"Supabase Preview" FAILS**: run `144980629210` on merge commit `f1a71d4` (PR #112) with summary *"Remote migration versions not found in local migrations directory."*; also failure on `084531c` (PR #111); failing since at least `bcd0f09` (2026-11-26). Non-blocking in practice (both PRs merged while red) — whether it is *required* is **UNVERIFIED** (no admin/branch-protection access).
  - `npm run check:migrations` is **repo-internal only** (green 2026-12-04) and does not see hosted drift → CONFLICT with any reading that "check:migrations green ⇒ ledger aligned."
- **Dependencies:** Hosted DDL law (CHECKLIST pin 4): production Supabase changes require the owner's explicit per-instance override; a read-only mapping must come first.
- **Recommended remediation:** (1) produce a read-only mapping remote-version → source SQL and local-file → hosted object; (2) owner decides: one-time documented ledger reconciliation, or formally accept drift and repair/suppress the Supabase Preview signal; (3) add a hosted-ledger drift report to the control plane (SB-09) so this cannot silently reopen.
- **Required approval:** owner (any hosted write; even the "accept drift" ruling).

### SB-04 — Server-side authentication hardening (password policy, HIBP, CAPTCHA/Turnstile, MFA)
- **Status:** DEFERRED (owner dashboard actions; no code change)
- **Severity:** MEDIUM
- **Evidence (historical, from `SECURITY.md` §"Residual / owner actions (F9)", 2026-10-27 — not re-verified 2026-12-04 → UNVERIFIED today):**
  - GoTrue server-side `password_min_length` remains **6**; the client enforces 12 + complexity + HIBP k-anonymity — server-side does not.
  - CAPTCHA off: no Turnstile site/secret key was ever provided; client already passes `captchaToken` to `signUp`/`signInWithPassword`.
  - MFA (TOTP) not enrolled for the org owner.
  - The Supabase connector cannot set these — dashboard-only actions.
- **Dependencies:** Supabase Dashboard access; Turnstile key provisioning.
- **Recommended remediation:** set `password_min_length=12` + `password_hibp_enabled=true` (Auth → Providers → Email); provision Turnstile keys into the matching Vercel env var **names** + enable GoTrue CAPTCHA; enrol owner TOTP MFA.
- **Required approval:** owner (dashboard).

### SB-05 — Missing `/api/likes` rate limiting & A.7 daily likes cap
- **Status:** DEFERRED — A.7 itself remains in the product queue (CHECKLIST), rate-limit gap recorded here
- **Severity:** MEDIUM
- **Evidence (VERIFIED 2026-12-04, source):**
  - `src/app/api/likes/route.ts` has auth (`getMember`, lines 120/205) and cross-origin rejection (122/207) but **no rate limiter and no daily cap**; A.7 cap code does not exist anywhere (consistent with CHECKLIST "not started").
  - Owner ruling preserved: **A.7 = 8-likes/day cap — "cap likes, never chats."**
- **Dependencies:** product-queue ordering (A.7 is queued after owner re-baseline); pairs naturally with SB-07.
- **Recommended remediation:** per-minute throttle on `POST` likes immediately, plus the A.7 daily cap as product work; contract tests for both; never cap chats.
- **Required approval:** owner (A.7 build approval per standing rule; throttling task approval in hardening phase).

### SB-06 — FB-15 Edge Function & scheduling inconsistency
- **Status:** DEFERRED
- **Severity:** LOW
- **Evidence (VERIFIED 2026-12-04 for the facts; invocation UNVERIFIED):**
  - Edge Function `fb15-selfie-retention` is **ACTIVE** (version 9); repo README states **"FB-15 stays paused."**
  - Its scheduling migration `20261102090100_fb15_retention_scheduling.sql` is among the **12 local-only files absent from the hosted ledger** (SB-03) → no hosted cron/schedule row observed; the function therefore appears inert, but **actual invocation was not tested** (UNVERIFIED).
  - Sibling `fb14-storage-cleanup` also ACTIVE (version 9); fb14 scheduling migration likewise local-only.
- **Dependencies:** SB-03 (ledger truth); intended-state ruling.
- **Recommended remediation:** owner confirms intended state — (a) keep paused: pause the function(s) explicitly or document why ACTIVE-but-unscheduled is acceptable; or (b) enable: apply scheduling under Hosted DDL override with evidence of a firing run.
- **Required approval:** owner (any hosted change).

### SB-07 — Remaining write-endpoint rate-limit gaps
- **Status:** DEFERRED
- **Severity:** MEDIUM
- **Evidence (VERIFIED 2026-12-04, source survey):**
  - Dedicated rate-limiting logic appears in only **6 modules**: `src/lib/account-deletion.ts`, `api/verification/route.ts`, `api/verification/check/route.ts`, `api/reports/route.ts`, `api/chat/requests/route.ts`, `api/chat/media/route.ts`.
  - ~80 route handlers exist under `src/app/api`; most write endpoints (settings, profile, blocks, stories, likes, notifications, vault, appeals, support…) have **no dedicated throttle**; `src/middleware.ts` provides CSP/CSRF/session handling but **no rate limiting**.
  - Not every route needs identical limits — this is an inventory-and-design gap, not a claim that all listed routes are exploitable (FAILED: no evidence of abuse; gap = missing control).
- **Dependencies:** SB-05 (likes first); protocol Gate 7 expectations.
- **Recommended remediation:** write-endpoint inventory with per-endpoint throttle design (identity + route class), implemented in one hardening task with negative tests (burst → 429, auth failures → 429, no false positives on normal flows).
- **Required approval:** owner (task approval in hardening phase).

### SB-08 — Missing live RLS / member-session verification
- **Status:** DEFERRED
- **Severity:** MEDIUM
- **Evidence (audit limitation preserved):**
  - VERIFIED 2026-12-04: **RLS enabled on 58/58 public tables** (metadata query; zero tables with `relrowsecurity=false`).
  - NOT verified: row-level behavior with **real member JWTs** this session — no authorized/unauthorized member-session matrix was executed against hosted/preview.
  - Contract suites explicitly disclaim hosted acceptance (e.g., "No hosted RLS or SQL acceptance claim"); they run with substituted adapters.
  - `SECURITY.md` F1–F10 documents a 2026-10-27 posture review (grants, `security_invoker`, service-role-only functions) — historical record, not a live re-test.
- **Dependencies:** staging/preview environment with synthetic members (never production writes — Protocol Gate 6); control plane (SB-09) for evidence capture.
- **Recommended remediation:** run the Protocol Gate 6 matrix on a non-production environment: owner/other-user/unauthenticated reads and writes across private tables (profile, chat, likes, vault, outcomes, stories), storage policies, and function EXECUTE grants; attach redacted evidence to a verification run.
- **Required approval:** owner (staging environment + synthetic accounts).

### SB-09 — GitHub–Vercel–Supabase verification control plane
- **Status:** NOT STARTED
- **Severity:** MEDIUM (engineering assurance — directly targets SB-03/SB-08-class drift)
- **Evidence (VERIFIED 2026-12-04):**
  - Protocol v2.0 §5A/§16 makes the unified control plane a **required** Freeborn engineering capability.
  - `scripts/verification/` — **NOT FOUND** in the repo; `.github/workflows/` contains only `ci.yml`, `codeql.yml`, `public-crawl-health.yml`.
  - The audit produced exactly the drift classes the control plane exists to catch (SB-03), and GitHub/Vercel/Supabase identities had to be joined manually.
- **Dependencies:** SB-03 (ledger decision affects the schema-identity gate); staging topology decision (Supabase Branching availability is plan-dependent — verify, do not assume); secrets by **name** only; least-privilege CI permissions.
- **Recommended remediation:** follow Protocol §16 sequence — inventory → contract → one coordinator on a dedicated feature branch/PR → PR lifecycle wiring → safe preview-env linkage → end-to-end proof **including a deliberate misconfiguration test that fails the aggregate** → ops docs. Do not bundle with product features.
- **Required approval:** owner (scope; any plan features; secret provisioning by name).

### SB-10 — Playwright browser-walkthrough & runtime-evidence gaps
- **Status:** NOT STARTED (baseline) / DEFERRED (per-task cadence until control plane lands)
- **Severity:** MEDIUM
- **Evidence (audit limitation preserved):**
  - Protocol §5B makes a real-browser walkthrough mandatory for UI tasks; **no walkthrough evidence chain for current `main` exists in the repo** (no Preview URL + commit + screenshot/trace bundle discoverable from the commit).
  - Prior rig evidence lives outside the repo (`/home/user/rig/evidence/`, per CHECKLIST) and was **absent from the audit workspace → its 54–55-leg claim is UNVERIFIED**.
  - CI runs a Playwright browser job, but scoped to the settings-audit suite (`.github/workflows/ci.yml` second job) — not the full critical-journey walkthrough (auth → onboarding → discover → like → match → chat → report paths).
  - Vercel runtime logs were not pulled during the audit (access path exists but was not exercised) — runtime error posture **UNVERIFIED**.
- **Dependencies:** synthetic test accounts + Preview tied to a known commit (owner-approved environment); SB-09 for artifact linkage.
- **Recommended remediation:** (1) baseline walkthrough of critical journeys against the exact production-commit Preview with inspected screenshots + trace, headed/headless disclosed; (2) wire the walkthrough into the control plane so every UI PR carries one; (3) record known gaps rather than implying full coverage.
- **Required approval:** owner (test accounts/staging).

---

## 3. Evidence appendix (audit facts, preserved)

- Repo `main` @ `c32cec26a59717daac0fd4685eca8e26ebb3646a`; production Vercel deployment `dpl_DmVX9ngqYAb9bdZ9PTrw4s8cbPv1` = same SHA, READY/PROMOTED (2026-12-04) — production runs the current main, including the owner-rejected A.6 (PR #111) and PR #112 work (CHECKLIST ruling unchanged: **merged, not founder-accepted**).
- Local verification battery green on 2026-12-04 (sandbox, Node v20 vs pinned 24 — indicative only): `check:secrets`, `check:env`, `check:migrations`, `typecheck`, `lint`, `build` (RC=0), `test:harness` 656/656, `test:date-outcome` 16/16, `test:onboarding-gate` 10/10, `test:four-category` 16/16, `test:prototype-api` 29/29, `test:vault-visibility` 19, `test:discovery-privacy` 35, `test:vault-crypto` 17. `test:likes-note` NOT RUN locally (needs PostgreSQL; CI supplies it).
- Hosted schema spot-checks PRESENT: `date_outcomes`, `user_swipes.note_kind`/`note_photo_index`, `user_profiles.onboarding_stage`/`onboarding_step`, `user_profiles.diet`, `discovery_preferences.filter_values`/`non_negotiables`; `member_stories`, `messages`, `matches`, `reports`, `verification_challenges`, `vault_entries`.
- CI on PRs #111/#112: `verify` ✓, isolated-PostgreSQL contracts ✓, CodeQL ✓, **Supabase Preview ✗** (see SB-03).
- Positive controls verified: CSP in enforce mode with per-request nonce; CSRF (`rejectCrossOrigin`) middleware-wide; admin routes fail-closed on empty `FREEBORN_ADMIN_EMAILS`; env isolation (`check:env`) green; vault default-deny posture; `date_outcomes` server-only RLS.

## 4. Audit limitations (preserved from the 2026-12-04 audit)

- GitHub connector unavailable → local clone + public REST API only; **no** branch protection, required checks, repo secrets, or Actions-log inspection. Whether "Supabase Preview" is merge-required is UNVERIFIED (empirically non-blocking).
- No authenticated browser walkthrough this session; production not exercised with a real account.
- Supabase inspection read-only (tables/columns/ledger/RLS flags/edge-function list); no live RLS tests with member JWTs; no member data read; auth config not re-queried.
- Vercel: metadata verified; runtime/build logs not pulled; env values never decrypted (names only).
- Local runs on Node v20.20.2 vs pinned 24.22.1; no PostgreSQL in sandbox → PG-dependent suites not run locally.
- Historical docs (`FREEBORN-AUDIT-2026-10-28.md`, `RE-*`, `BROWSER-INTEGRITY-*`, most of `docs/**`) sampled, not read end-to-end; `CHECKLIST.md` (owner-ruled status page) read in full.
- Prior rig evidence (`/home/user/rig/evidence/`) not present in the audit workspace → UNVERIFIED.

## 5. Rules for this backlog

1. No item may be marked complete without the owner's explicit approval of the corresponding work (CHECKLIST standing rule).
2. No credentials, tokens, keys, or secret values may ever be written into this file or any sibling document — names and evidence references only.
3. This backlog does not modify the accepted A.5 frontier, and does not change the A.6 / PR #112 rulings.
4. Product work order stays with `CHECKLIST.md`; this backlog is scheduled **after** remaining product work, except the two ⚠ IMMEDIATE OWNER ATTENTION items.
5. Any hosted Supabase change, migration, or configuration change arising from these items requires the owner's explicit per-instance approval before execution.
