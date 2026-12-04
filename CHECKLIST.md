# FREEBORN — BUILD CHECKLIST & AGENT HANDOFF

> Owner-ruled status page. Read this before touching anything.
> Last updated: 2026-12-04 by the outgoing agent, exactly per owner instruction.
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

- [ ] **WE-MET BANNER — UNFINISHED (owner, 2026-12-04).**
      The owner reports: _"it literally pops up immediately after match and you open the
      chat screen. **It shouldn't work that way.**"_
      The banner currently renders as soon as a matched chat opens. Per blueprint law
      (pin below, L1233) the outcome question may only appear **after the member reports
      an offline date** — never automatically on chat open.
      Fix required: nothing renders until there is a member-initiated report path.
      Also re-do under owner direction: the banner's text was cut off (`truncate` class
      next to buttons) and, once answered, the card never closed.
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
  (this docs pack). CI: verify + isolated-PostgreSQL contracts + CodeQL, all green
  on both PRs.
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
