# FREEBORN — BUILD CHECKLIST & AGENT HANDOFF

> Owner-ruled status page. Read this before touching anything.
> Last updated: 2026-12-05 — **We-Met recorded as owner-verified PARTIAL** (owner
> checked production with two accounts: no prompt at match/chat open; full verification
> pending the ≥7-day window, ~2026-12-12 — tick `[x]` only after that check). Earlier:
> 2026-12-04 owner-directed documentation pass (security backlog + We-Met direction).
>
> **STANDING RULE (owner, 2026-12-04): after EVERY task the owner approves end-to-end,
> update THIS checklist in the same delivery — mark the task `[x]` with the date and
> the evidence reference, and move the "start from" pointer. An unmarked checklist
> means the task is not closed. No exceptions.**

---

## ⚠️ CURRENT STATUS — READ FIRST

**The project is at A.5. The owner does not agree with the work delivered after A.5.**

Owner's words (2026-12-04): _"we're still at A.5 cause I don't agree with what you've done"_.

That means:

- The **A.6 Comment-to-like build** (merged via PR #111) and the **production UI pass**
  (PR #112, commit 79a3704, merged f1a71d4) are **NOT accepted** as the baseline.
- They are recorded here only so nobody rebuilds them blindly. **Get the owner's
  specific disagreements and direction first.** Do not build on top of them.

**Next agents start from: A.5 — owner review and direction.**

---

## Research & documents (now in this repo root)

| File | What it is |
|---|---|
| `FREEBORN ONBOARDING BLUEPRINT.corrected.md` | Master blueprint — the build law. Pin lines L1233 and L1288 below come from here. |
| `freeborn-domination-playbook.md` | Growth/ops playbook. |
| `freeborn-internet-breakout-strategy.md` | Marketing/breakout strategy. |
| `KIMI-FREEBORN-REMAINING-MD-FILES.zip` | Zip containing exactly the 4 Kimi docs listed below (byte-identical). |
| `KIMI-A3-FOUR-CATEGORY-FILTERS-DESIGN-EXCERPT.md` | Kimi — A.3 four-category filters design. |
| `KIMI-A3-FOUR-CATEGORY-FILTERS-IMPLEMENTATION-PLAN-AND-RULINGS.md` | Kimi — A.3 implementation plan + rulings. |
| `KIMI-TASK-A4-ONBOARDING-NON-NEGOTIABLES-GATE.md` | Kimi — A.4 non-negotiables gate task. |
| `KIMI-FREEBORN-ARTIFACTS-INDEX.md` | Kimi — artifact index. |

All four Drive source files were downloaded in full (sizes match Drive's records:
153,823 / 28,015 / 48,538 / 15,948 bytes) and the zip extracts cleanly.

---

## Task checklist

### Accepted, done through A.5

- [x] Through **A.5** — date-outcome DB/API layer (`date_outcomes` migration, private
      report/answer loop contracts) delivered, CI-green, applied to hosted Supabase.
      This is the accepted frontier.
- [x] Earlier accepted work (A.3 four-category filters, A.4 onboarding non-negotiables
      gate, A.5 private outcome recording) is on `main` and verified.

### UNFINISHED — owner-flagged

- [ ] **WE-MET — OWNER-VERIFIED PARTIAL (2026-12-05); full verification opens after
      the ≥7-day window (~2026-12-12). Do NOT tick until the owner's 7-day check.**
      - **Owner's words (2026-12-05):** checked with two accounts — the prompt did
        **not** appear immediately after matching; "working as intended" for the
        immediate-behavior rule, but *"I wouldn't mark it fully verified… After seven
        days I'll know what's going on."*
      - **Defect closed by PR #120** (merged 2026-12-05, main `5a13504`): one shared
        `wemmetEligible` helper (`src/lib/wemmet-eligibility.ts`) — **≥7 days since
        match AND ≥1 message from each member** — enforced server-side on the **first**
        `POST /api/matches/outcome` → **409 `not_eligible`, zero writes**; existing
        reports keep the 24h edit; GET and private per-reporter handling unchanged.
        This **supersedes the earlier PR #114 built thresholds** (reporter ≥2 / peer ≥4
        / ≥48h) — the owner's ruling ≥7d + both-sides stands (roadmap Batch 0.5 resolved).
      - Evidence: `test:date-outcome` **21/21** (j1–j5, incl. shared-helper source-law
        pin); harness 656/656; likes suites untouched (10/10, 18/18);
        `check:migrations` + `db:local-replay` green; real-browser walkthrough
        **24/24** (fresh/young/one-sided chats → no We-Met UI; eligible → check-in →
        question → slim note → persists on reload; direct ineligible POSTs → 409;
        screenshots `/home/user/study/wemmet-elig-shots/`, results.json); CI green on
        PR #120 (verify + db-verification + CodeQL); owner two-account production
        check 2026-12-05.
      - History: PR #114 (initial We-Met build) → PR #116 (mobile full-bleed fit fix,
        `mx-4` inset, merged `d8f5a00`) → **PR #120 (server eligibility gate — this
        defect's fix)**.
      - **Next: after ~2026-12-12 the owner observes a real ≥7-day, two-way match to
        confirm the check-in appears only then; tick `[x]` with date + that evidence.**
- [ ] **A.6 Comment-to-like** — built and merged (PR #111) but **not accepted**.
      Confirm with owner what they disagree with before reworking or removing.
- [ ] **Production UI pass (PR #112)** — commit 79a3704 (we-met banner layout +
      close-on-answer, ✓ selected-pickers on gate/filter chips): **merged to main**
      (merge commit f1a71d4) — but the owner **rejects the work and pins the project
      at A.5**. Treat it as an unaccepted baseline: do not build on it without the
      owner's direction.

### Not started (queue after owner re-baselines A.5/A.6)

- [x] **A.7** — 8-likes/day cap (cap likes, never chats). **Delivered:** PR #118
      (merged `58fd575`, 2026-12-05), migration `20261205063225` applied + verified;
      `test:likes-cap` 10/10 + independent probe 7/7 (superlike consumes, UTC
      boundary, undo never refunds, real chat POST at cap ok). Owner (2026-12-05):
      *"Leave A.7 unchanged. It has already passed independent verification."*
      Recorded here so nobody rebuilds it — the queue line above was stale.
- [ ] **A.8** — blind compatibility preview.
- [ ] **A.9** — referral unlock.
- [ ] **A.10** — compatibility card.
- Deferred by owner: 6-screen redesign (gated on Q6.4), religion/politics consent pass.

---

## Security & reliability backlog (recorded 2026-12-04 — all NOT STARTED / DEFERRED)

Full details for every item — severity, evidence, dependencies, remediation, required
approval — live in **`docs/security/SECURITY-AND-RELIABILITY-BACKLOG.md`** (added in this
documentation-only delivery). **Nothing below is started, approved for execution, or
complete. No box in this section may be ticked without the owner's explicit approval**,
per the standing rule. Recording this section changes no code, no UI, and no behaviour.

- [ ] **⚠ SB-01 — Credential rotation / historical secret exposure.** Credentials exposed
      in public git history were reported **still active on 2026-10-27** (not re-tested
      2026-12-04). **Immediate owner attention** — owner/provider action only; no agent
      remediation is authorised here.
- [ ] **⚠ SB-02 — Untracked active Edge Function `bolt-runtime-patch-02f8068f`**
      (`verify_jwt=false`, not present in the repo, ACTIVE on hosted Supabase as of
      2026-12-04). **Immediate owner attention** — remove it or import it into the repo
      after owner review.
- [ ] **SB-03** — Supabase migration-ledger divergence (62 hosted versions vs 37 repo
      files) + failing Supabase Preview check. Deferred to the final security-hardening
      phase; any hosted change needs the owner's per-instance override.
- [ ] **SB-04** — Server-side auth hardening (password min-length, HIBP, CAPTCHA/Turnstile,
      owner MFA) — Supabase dashboard actions, deferred.
- [ ] **SB-05** — `/api/likes` rate limiting + A.7 8-likes/day cap (A.7 stays queued behind
      the owner's re-baseline rule; "cap likes, never chats").
- [ ] **SB-06** — FB-15 Edge Function vs "paused" scheduling inconsistency.
- [ ] **SB-07** — Remaining write-endpoint rate-limit gaps (inventory + design task).
- [ ] **SB-08** — Live RLS / member-session verification matrix on staging only.
- [ ] **SB-09** — GitHub–Vercel–Supabase verification control plane (`scripts/verification/`
      does not exist yet; Protocol §16 sequence).
- [ ] **SB-10** — Playwright browser-walkthrough & runtime-evidence gaps (baseline now,
      per-task cadence once the control plane exists).

**Scheduling:** the backlog runs as the **final dedicated security-hardening phase,
after the remaining product work** — except SB-01/SB-02, which need immediate owner
attention. The A.5 frontier, the A.6 (PR #111) and PR #112 merged-but-not-accepted
rulings above, and every unfinished item are unchanged by this section.

---

## Blueprint law pins (never violate)

1. **L1233** — the date-outcome question appears **only after a member-reported offline
   date**. Never inferred, never shown pre-report, never auto-shown on chat open.
2. **L1288** — completion score **never** gates likes, messages, or any feature.
3. **Style law** — verify everything with hard evidence using the installed stack tools;
   never damage the UI; everything sleek, organized, perfect; read everything thoroughly.
4. **Hosted DDL law** — production Supabase changes need the owner's explicit per-instance
   override. New migrations are replay-verified on a local fixture + `check:migrations`.

---

## Where things technically stand (so nobody rebuilds blindly)

- **Repo:** `github.com/spencerbby8-gif/freeborn-original` — `main` history:
  084531c (PR #111, A.6) → f1a71d4 (PR #112 merge, owner action) → 05cc2cc
  (PR #114, We-Met) → d8f5a00 (PR #116, We-Met fit) → 58fd575 (PR #118, A.7
  8-likes/day cap) → bd6fc61 (PR #119, four-category member-write grants) →
  **5a13504 (PR #120, We-Met eligibility gate — current head)**. CI: verify +
  isolated-PostgreSQL contracts + CodeQL all green on PR #120 (one flaky
  Stories/settings job rerun passed).
  Proposed next-phase batch roadmap: `docs/product/NEXT-PHASE-BATCH-ROADMAP.md`
  (PROPOSED — owner approval required per batch).
- **Hosted Supabase:** project `ihwtpwlszegrjgakqsxx`. On 2026-12-03 three migrations
  were applied with owner override (`hidden_story_authors`, `like_notes`,
  `chat_realtime_fresh_authorization`). On 2026-12-04 the 8-step onboarding schema was
  verified present hosted (`onboarding_stage`/`onboarding_step`/`onboarding_completed_at`
  + the 18-value step CHECK).
- **Vercel:** project `prj_3Y6fEI3YedWsffXGHXWPwesu7BOL` — production deploys from `main`.
- **Verification rig (local agent sandbox):** boundary mock on :8943 + Postgres fixture
  + Playwright walkthrough (54–55 legs) + mitmproxy capture. Full details and evidence
  live in the agent workspace under `/home/user/rig/evidence/` (not in this repo).
- **PAT:** request a fresh GitHub PAT from the owner at delivery time — old ones can be
  revoked without notice. Never commit tokens to this repo.

---

## Working rules for the next agent

1. **Keep this checklist current — it is the owner's status page.** After every task the
   owner approves end-to-end, update this file in that same delivery: mark the task `[x]`
   (with date + evidence reference), add any newly agreed tasks, and move the
   "start from" pointer. The owner's approval is what makes a task "done"; your job is to
   record it here immediately. Never leave an approved task unmarked.
2. Start from A.5 — ask the owner what they disagree with and what direction they want.
3. Every claim gets hard evidence (DB rows, screenshots, network captures). No AI sht.
4. Never damage the UI. Exact Freeborn UI experience, sleek and organized.
5. Blueprint pins above are law. The we-met banner must never auto-appear on chat open.
6. Do not build on the PR #112 changes or the A.6 build without the owner's explicit go.
