# Freeborn — Next-Phase Batch Roadmap

> **2026-12-30 closeout:** #142, #144 and #145 are open and await one approving review; none is live. SB-02 is
> no longer present. See `docs/operations/CLOSEOUT-2026-12-30.md`.

**Status: PROPOSED — 2026-12-04. Owner approval required per batch before any build
starts.** Nothing here is authorised work until its batch is approved.

Sourced from: `CHECKLIST.md`, `docs/product/EXECUTION-PLAN.md`, `OWNER-REQUIREMENTS.md`,
`docs/member-experience/RELEASE-GATE.md`, `docs/growth/BUILD-QUEUE.md`,
`docs/security/SECURITY-AND-RELIABILITY-BACKLOG.md`, the onboarding blueprint
(Parts 10/11/13), and `docs/research/` (design-system + mechanism-map passes).

## Reconciliation — 2026-12-30 (verified; dependency order unchanged)

- **Batch 0** is still open: A.6/#112 direction, We-Met acceptance and threshold, test environment, SB-01, SB-02.
- **Batch 1** not run. **Batch 4** stays blocked behind it.
- **Batch 2:** the text below says "NOT released". That is stale: merged as PR #97 and its migrations are applied. The gate itself has no recorded acceptance.
- **Batch 3:** A.7 shipped (PR #118). SB-05 throttle and We-Met funnel events remain.
- **Batch 7:** pages are live; the measurement baseline is not.
- **Batch 8:** SB-03 is now 71 ledger entries vs 40 files; password minimum is 12; FB-15 is scheduled.
- Task-by-task evidence: `CHECKLIST.md`, "VERIFIED STATUS — 2026-12-30".

## Batch discipline (owner rule, 2026-12-04)

- Every batch is **one coherent outcome with multiple items** (UI + API + tests +
  evidence together). No single-button / single-screen phases.
- Sub-features may ship as separate PRs, but a batch is **accepted end-to-end as one
  delivery** with hard evidence (DB rows, screenshots, network captures) and all gates
  green (typecheck, lint, build, tests, CI).
- ⚠ marks an **owner gate** — the batch (or item) is blocked until explicit approval.
- Laws that never move: blueprint **L1233** (outcome only after reported offline date),
  **L1288** (completion never gates), style law, hosted-DDL law, PAT-in-memory rule.

## Dependency order

```
Batch 0 (owner gates)
   ├──> Batch 1 (core readiness gate) ──> Batch 4 (Common Ground → Real Plans)
   ├──> Batch 2 (member-experience release)      ‖
   ├──> Batch 3 (conversation quality + safety)  ‖  (2 ∥ 3 after 0/1)
   ├──> Batch 5 (compatibility line)   ── after 1
   ├──> Batch 6 (profile depth)        ── after 1
   ├──> Batch 7 (growth/SEO release)   ‖ parallel after 0 (owner publishing gate only)
   ├──> Batch 8 (security hardening)   ── after product batches (CHECKLIST scheduling)
   └──> Batch 9 (deferred / founder-gated) ── after Part-13 questions answered
```

---

## Batch 0 — Owner gates (no build; unblocks everything)

| # | Item | Why now |
|---|---|---|
| 0.1 | ⚠ **SB-01 credential rotation** + **SB-02 remove/absorb rogue Edge Function** `bolt-runtime-patch-02f8068f` | CHECKLIST: immediate owner attention; both still recorded active |
| 0.2 | ⚠ **A.6 (PR #111) + PR #112 direction**: state exactly what you disagree with (keep / rework / revert) | CHECKLIST pins the project at A.5 until this is answered |
| 0.3 | ⚠ **Approve PR #116** (We-Met full-bleed fit fix) → We-Met task ticks `[x]` with evidence | Last open item on We-Met |
| 0.4 | ⚠ **Isolated hosted test environment URL + two controlled test accounts** | Blocks Batch 1 and Batch 2 (RELEASE-GATE blockers 1/3) |
| 0.5 | ⚠ **Product-spec confirmation: We-Met reciprocal-activity threshold** (built rule: ≥7d, ≥2 reporter / ≥4 peer messages, ≥48h active window) | Message-count law: never invented; needs owner sign-off |

## Batch 1 — Core product readiness gate (EXECUTION-PLAN first gate)

Six PASS/FAIL points, each with evidence, two consented test accounts in isolation
(never real members; ephemeral pipeline §19 for DB claims):

1. Signup, confirmation, duplicate-account guidance, login, recovery, onboarding.
2. Discovery, preferences, location/time, real empty states vs errors, own-profile preview.
3. Mutual likes, match creation, two-way chat, persistence, access control.
4. Notifications: actual delivery, read state, permissions (includes the
   `notification_preferences.dismissed_before` 42703 fix — migration already exists).
5. Block, report, unmatch, account deletion, profile/media restrictions, verification-data handling.
6. Deployment/CI/database alignment, migrations, realtime delivery.

**Deliverable:** core-readiness report (per-point PASS/FAIL + evidence paths); any FAIL
becomes a fix list consumed inside the batch. Output feeds Batch 4's go/no-go.

## Batch 2 — Member-experience release slice

The `feat/member-stories-calls-chat` work is **implemented locally with evidence**
(624/624 trust harness, 28 route/SQL, 13 browser, 7 migration tests — see
`docs/member-experience/RELEASE-GATE.md`) and is NOT released. Batch = release it:

- Run `scripts/member-experience/preflight.sql`; verify least-privilege grants + hosted
  RLS in isolation (§19 replay of `20261121210000_notification_dismissal.sql` and
  `20261121230000_member_stories_calls_chat.sql`).
- Configure restricted story-expiry purge schedule + monitoring.
- Controlled authenticated walkthrough: matches-inside-notifications with click-through,
  pencil conversation management (nicknames/pin/archive/folders), all three story
  audiences, exact-image reply + viewer list, 24h expiry, block/unmatch revocation,
  notification error states, 320px + 393px layouts.
- ⚠ Physical-device voice/video tests (owner): abort before acceptance, decline, live
  end attribution, reconnect signalling, front/back switching, mirror tip, TURN on a
  restrictive network.
- Production runbook + rollback plan → ⚠ explicit approval → merge/deploy/migrate batch.
- Constraints: discovery screen/cards untouched; four bottom tabs preserved; no
  real-member contact.

## Batch 3 — Conversation quality + safety (one "how chats behave" batch)

- **We-Met follow-through:** analytics funnel events for check-in/question/outcome
  (blueprint Part 10; no PII, no outcome content) + confirm ephemeral DB verification
  stays in CI for future We-Met migrations.
- **A.7 8-likes/day cap** ("cap likes, never chats") **+ SB-05 `/api/likes` rate
  limiting** — one like-economy batch, product + abuse control together.
- **SB-07 write-endpoint rate-limit inventory + design** (done while the limiter code
  is hot; implementation of the design can wait for Batch 8 if scope is large).
- Safety surface verification pass: block/report/unmatch flows end-to-end evidence
  (pairs with Batch 1 point 5; re-run after any chat changes).

## Batch 4 — Common Ground → Real Plans pilot (canonical product direction)

Per `docs/product/EXECUTION-PLAN.md`, **after Batch 1 gate PASS**:

- Optional everyday-values prompts (no completion pressure).
- Mutual Common Ground question in chat (both must answer; nothing surfaced early).
- Consent-based **date-plan card**: format, budget, times, public place —
  accept / change / decline. No automatic booking, no external sharing, no
  home-address or live-location requirement, no fake compatibility percentage,
  no impersonated AI messaging.
- Evaluation: two-way conversations, mutually accepted plans, optional "did this
  help?" feedback, safety outcomes. Accepted plans are never proof a date happened.
- Four bottom tabs unchanged.

## Batch 5 — Compatibility line (A.8 + A.10 together)

- **A.8 blind compatibility preview** + **A.10 compatibility card** as one surface
  (one design pass, one test pass — not two phases).
- Inputs audit: no special-category data (L1335), no completion gating (L1288),
  percentages only if ever owner-approved as honest and explainable.
- Evidence: algorithm-input contract tests + both-viewport walkthrough screenshots.

## Batch 6 — Profile depth (blueprint Phase-3 slice)

- Profile prompts (Hinge-style) + prompt feedback.
- Additional photo upload quality pass (no authenticity vendor yet — vendor is Batch 9).
- Non-sensitive optional profile checklist (no numeric score, no sensitive incentives).
- **A.9 referral unlock** rides here (profile-depth + growth mechanics, one batch).
- Golden invites: **conditional** on verification being complete — else record as held.

## Batch 7 — Growth / SEO release (builds already exist locally)

`docs/growth/BUILD-QUEUE.md`: Builds 1–7 implemented locally, Build 8/9 tooling done.
Release as one batch, gated by the owner:

1. ⚠ Human review of the actual pages + exact diff (content/product errors first).
2. ⚠ Authorized Google/Bing aggregate baseline + server signup data (or ship without
   claims — unknowns stay unknown).
3. ⚠ Publishing permission → normal CI/deploy → verify live URLs.
4. Post-release: day-7/day-28 observation plan; **held list stays held** (no new city
   pages, no new offline-meeting destinations, no rankings pages).

## Batch 8 — Security hardening phase (per CHECKLIST scheduling)

After the remaining product work (SB-01/02 already in Batch 0):

- **SB-03** migration-ledger divergence (62 hosted vs 37 repo) + Preview-check repair.
- **SB-04** server-side auth hardening (password policy, HIBP, CAPTCHA, owner MFA).
- **SB-06** FB-15 Edge-Function vs paused-scheduling inconsistency.
- **SB-08** live RLS / member-session verification matrix on staging only.
- **SB-09** GitHub–Vercel–Supabase verification control plane (`scripts/verification/`,
  protocol §16) — plus fold the §19 ephemeral replay + walkthrough rigs into a
  documented per-task cadence (**SB-10**).

## Batch 9 — Deferred / founder-gated (blueprint Part 13)

Only after the founder questions are answered: 6-screen redesign (Q6.4 gate),
religion/politics consent pass, Health Vault + Mutual-Filter Vault (privacy counsel +
DPIA first), age/photo verification vendor selection, A/B infrastructure + funnel
dashboard (Part 10), adjacent-city expansion and native app (Part 11 Phase 4).

---

### What this roadmap deliberately does NOT do

- No build on the unaccepted A.6 / PR #112 baseline until Batch 0.2 answers it.
- No message-count thresholds, no outcome privacy exceptions, no production DDL
  without approvals — the standing rules stay exactly as recorded in CHECKLIST.
- No discovery-screen or four-tab changes (owner constraint).
