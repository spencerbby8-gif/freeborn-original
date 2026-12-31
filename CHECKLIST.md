# FREEBORN — BUILD CHECKLIST & AGENT HANDOFF

> **Update (later session, 2026-12-30):** read `docs/operations/CLOSEOUT-2026-12-30.md` first. It corrects rows
> 0.1 SB-02 (function no longer exists), 0.4 (hosted API acceptance ran on Preview, 151/151) and 10b (Auth
> templates now match). New: PR #145 (server-side suspension) awaits review. No box is ticked.

> Owner-ruled status page. Read this before touching anything.
> Last updated: 2026-12-04 — owner-directed documentation pass: security backlog + new
> We-Met direction recorded (docs only; no task marked complete; nothing implemented).
>
> **STANDING RULE (owner, 2026-12-04): after EVERY task the owner approves end-to-end,
> update THIS checklist in the same delivery — mark the task `[x]` with the date and
> the evidence reference, and move the "start from" pointer. An unmarked checklist
> means the task is not closed. No exceptions.**

---

## VERIFIED STATUS — 2026-12-30 (start here)

> Verified against `main` @ `c33e044`, Production deployment `dpl_BL9BBnvAUkTJmzCYC3mUMFd7gTnF`
> (same commit, READY) and hosted Supabase `ihwtpwlszegrjgakqsxx`. Where this section and the
> older text below differ, **this section is the current fact**. Older text is kept as history.
> **No box here records a new owner acceptance.** `[ ]` means not accepted, even when code is live.
> Full detail: `docs/operations/STATUS-2026-12-30.md`.

**Frontier:** unchanged at A.5 for acceptance. **Production is well past it in code.**

### Ledger, in dependency order

| # | Task | Previous status | Actual status | Evidence | Remaining / gate | Next action |
|---|---|---|---|---|---|---|
| 1 | [ ] 0.1 SB-01 credentials | Open, "immediate" | **Partly unverified.** Legacy `anon` and `service_role` keys still enabled | Management API 2026-12-30. Historical Netlify and engine keys not re-tested | Owner: rotate; revoke the tokens pasted into the 2026-12-30 session | Owner |
| 2 | [ ] 0.1 SB-02 `bolt-runtime-patch-02f8068f` | Unknown function | **Identified:** serves one static 41,921-byte diff of an unrelated "Bolt" app. No env or database access, `verify_jwt=false`, 0 calls in 23 h | Source downloaded and decoded without running | Owner approval to delete | Delete |
| 3 | [ ] 0.2 A.6 (PR #111) and PR #112 | Merged, rejected | Unchanged; both are live in Production | `main` history | Owner: keep, rework or revert | Owner |
| 4 | [ ] 0.3 We-Met | Awaiting PR #116 approval | PR #116 merged; **PR #120 then changed the gate**. Owner (2026-12-30) still holds acceptance open | Unmerged PR #121 records a partial owner check on 12-05. Production now has 0 matches and 0 outcomes | Owner acceptance of the fit fix and a real match at least 7 days old | Owner |
| 5 | [ ] 0.5 We-Met threshold | Built: ≥7 days, ≥2 / ≥4 messages, ≥48 h | Code is **≥7 days and ≥1 message from each member** | `src/lib/wemmet-eligibility.ts` | Owner confirms the rule | Owner |
| 6 | [ ] 0.4 Isolated test environment | Not available | A Preview Supabase project `tqiyuqbyypidwvaawrgj` exists and previews use it. The supplied token cannot access it | Vercel variables; host responds | Owner: approve it, grant access, supply two test inboxes | Unblocks #8, #9 |
| 7 | [ ] A.7 daily likes cap | "Not started" | **Built and live** (PR #118) | Contracts in CI; PR #121 records owner "passed independent verification" | Owner confirms (merge or restate #121) | Tick on confirmation |
| 8 | [ ] Batch 1 core readiness | Not run | **Blocked**; partial read-only evidence only | Public pages render; 8 member APIs return 401; foreign-origin write 403; 59/59 tables RLS forced; account deletion covers all 44 child tables | #6 | Six-point walkthrough |
| 9 | [ ] Batch 2 member experience | "Local only, not released" | **Merged (PR #97) and migrations applied**, without recorded release-gate acceptance | Hosted tables, `dismissed_before`, `file` media kind | #6, physical-device calls; story purge is unscheduled | Run the gate against what is live |
| 10 | [ ] Email dispatch (PRs #140, #141) | Mail never sent | **Scheduled and sending**: provider accepted 10 messages on 12-30. **Delivery and bounce events not recorded** | `pg_net` responses; webhook returns 503 | Review PR #142, then subscribe events in Resend | Merge #142 |
| 10b | [ ] Branded Auth emails (PR #138) | "All nine branded" (merged) | **Not applied to Production.** Only signup confirmation is Freeborn-branded | Hosted Auth config compared with `reviewed-auth-config.json`: 3 of 22 settings match | Owner approves a hosted Auth config change | `node scripts/email/apply-auth-config.mjs` (dry run), then `--apply` |
| 11 | [ ] Scheduler quota | Not assessed | **Proposal tested locally, not applied** | `docs/operations/SUPABASE-SCHEDULER-REPORT.md` | Owner approves hosted SQL | Apply |
| 12 | [ ] Batch 3 remainder | Proposed | Cap done. No per-minute like throttle (SB-05), no We-Met funnel events | Source | Batch approval | After 0/1 |
| 13 | [ ] Batch 4 Common Ground → Real Plans | Future | Not started | No code | **Blocked behind Batch 1 PASS** | After #8 |
| 14 | [ ] Batch 5 (A.8 + A.10), Batch 6 (incl. A.9) | Not started | Not started | No matching code | Batch 1, and owner re-baseline | After #8 |
| 15 | [ ] Batch 7 growth/SEO | "Exists locally" | **Pages are live** (7 checked, all 200). Search baseline still missing | HTTP checks | Owner: accept the release; supply console exports | Observe |
| 16 | [ ] Batch 8 security hardening | Deferred | Partly changed, see the backlog | `docs/security/SECURITY-AND-RELIABILITY-BACKLOG.md` | After product batches | Later |
| 17 | [ ] Batch 9 deferred | Founder-gated | Unchanged | Blueprint Part 13 | Founder answers | Later |

### Needs the owner soon

- [ ] `https://freeborn.netlify.app` still serves a second copy of the app (sign-in 200, health 500) and Netlify still builds previews. Unpublish and disconnect it.
- [ ] Branch-scoped Preview variables hold database connection strings as **plain** type. Make them Sensitive or delete the stale ones.
- [ ] PRs #117 and #121 (checklist) conflict with each other and with this section. Close #117; decide #121.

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

- [ ] **WE-MET — IMPLEMENTED AND MERGED (PR #114, 2026-12-04); awaiting owner
      end-to-end sign-off on the production fit fix (PR #116).**
      The approved direction below shipped as PR #114 (merged; origin/main `05cc2cc`),
      superseding the old immediate-on-match banner:
      - Never on match/chat open; eligibility **≥7 days** + genuine two-way conversation
        (built: reporter ≥2 and peer ≥4 messages, ≥48h active window — **product-spec
        confirmation of the activity threshold still open**; no threshold invented).
      - Subtle, optional, non-blocking, dismissible check-in (session dismissal + 24h gate).
      - Date-outcome question only after an explicit offline **"Yes, we met"** report
        (blueprint pin L1233); privacy preserved (own row only, never exposed).
      - New We-Met API + ephemeral DB verification pipeline (protocol §19) + CI workflow.
      Evidence: 26/26 two-viewport production walkthrough; clean-start replay 63/63 with
      RLS assertions (`/home/user/study/db-verification-evidence.txt`); CI green on #114.
      **Owner-reported defect (2026-12-04):** card rendered full-bleed, cutting corners/
      border/× on mobile — fixed in **PR #116** (branch `fix/wemmet-card-fit`, `mx-4` inset
      on all card stages + reply preview; measured left=16/right=vw-16 at six viewports;
      walkthrough still 26/26; tsc/eslint/build green).
      **Tick `[x]` with date + evidence when the owner approves PR #116 end-to-end.**
- [ ] **A.6 Comment-to-like** — built and merged (PR #111) but **not accepted**.
      Confirm with owner what they disagree with before reworking or removing.
- [ ] **Production UI pass (PR #112)** — commit 79a3704 (we-met banner layout +
      close-on-answer, ✓ selected-pickers on gate/filter chips): **merged to main**
      (merge commit f1a71d4) — but the owner **rejects the work and pins the project
      at A.5**. Treat it as an unaccepted baseline: do not build on it without the
      owner's direction.

### Not started (queue after owner re-baselines A.5/A.6)

- [ ] **A.7** — 8-likes/day cap (cap likes, never chats).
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
  084531c (PR #111, A.6) → f1a71d4 (PR #112 merge, owner action) → 5000dc8
  (docs pack) → 05cc2cc (PR #114, We-Met). Open: PR #116 (`fix/wemmet-card-fit`,
  We-Met production fit fix). CI: verify + isolated-PostgreSQL contracts + CodeQL,
  all green on merged PRs; PR #116 ephemeral clean-replay check already green.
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
