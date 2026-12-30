# Supabase scheduler and quota report

Verified 2026-12-30 (read-only) on project `ihwtpwlszegrjgakqsxx`, Vercel team plan **Hobby**.
**Nothing in Production was changed.** The proposed change needs explicit owner approval.

## 1. What runs today

Three `pg_cron` jobs, all `* * * * *`, all active. Each command is one SQL function.

| Job | Purpose | Behaviour | Guarantee it must keep |
|---|---|---|---|
| `fb14-storage-cleanup` | Erase files of deleted accounts | Calls its Edge Function **every minute**, work or not | 5-minute lease, `max_attempts`, failure propagated to the deletion request |
| `fb15-selfie-retention` | Purge refused, superseded, withdrawn and orphaned selfies | Calls its Edge Function **every minute**; the function scans, then claims | Scan discovery, holds and releases, lease recovery, failure audit |
| `member-email-dispatch` | Send outbox mail | Calls Vercel **only when a row is due** | 10-minute message delay, 1-hour like delay, 5-minute retry, 8 attempts, 20-hour cutoff, idempotency key, unsubscribe, suppression |

FB-15 is **running** (since 2026-11-02). Older documents that call it paused are wrong.

## 2. Measured evidence

| Measure | Value |
|---|---|
| Edge Function calls, last 23 h | fb14: 1,374 × 200 and 1 × 401; fb15: 1,377 × 200 |
| Response bodies in the `pg_net` window (about 6 h) | 718 × `{"claimed":0,...}`; 3 email sends; 1 × 401 and 1 × transport failure, both at 07:40 UTC |
| Other hosted function `bolt-runtime-patch-02f8068f` | 0 calls in the same log window |
| Cron history | 145,219 rows, 25 MB table (28 MB whole `cron` schema); never pruned |
| Database size | 90 MB of the 500 MB Free quota |
| Job cleanup queues | storage cleanup 4 completed; deletion 2 completed; retention 18 completed; none pending |

Important: a `succeeded` row in `cron.job_run_details` only means the SQL ran and queued the
HTTP request. **It says nothing about the HTTP result.**

## 3. Cost

- Edge invocations: about 2,880/day ≈ 86,400/month ≈ **17% of the 500,000 Free quota**, almost all doing nothing.
- History growth: 4,320 rows/day at about 172 bytes per row ≈ 0.75 MB/day ≈ **270 MB/year** (estimate from the current table). This is the larger risk: it alone would approach the 500 MB quota.
- Email job: a few milliseconds of SQL per minute, no HTTP unless due. Already economical.
- Egress: not measured.

## 4. Alternatives

| Option | Verdict |
|---|---|
| **Keep the three jobs; gate the two FB calls on real work; prune history hourly inside an existing job** | **Recommended** |
| Event-triggered dispatch only | Rejected. Delayed mail, retries, lease recovery and retention are time-based, so a timer is still needed |
| Vercel Cron on Hobby | Rejected. Once per day, within the hour ([docs](https://vercel.com/docs/cron-jobs/usage-and-pricing)) |
| GitHub Actions schedule | Rejected. 5-minute minimum, runs may be delayed or dropped, disabled after 60 days without activity in public repositories ([docs](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)) |
| External pinger (cron-job.org, Cloudflare) | Rejected. New account, a bearer secret held by a third party, and it does not remove the empty calls unless it also queries the database |
| Run FB jobs every 5 minutes | Optional extra. Not needed once gated, and it delays erasure by up to 5 minutes |

No new cron job. No higher frequency. The email job is unchanged.

## 5. The proposal

`docs/operations/proposals/scheduler-due-gate.sql` (rollback beside it) replaces two function bodies:

1. `fb14_trigger_storage_cleanup`: call only if the claim function would do something.
2. `fb15_trigger_retention`: run the same scan the worker runs, then call only if there is something to claim, hold, release or audit.
3. Once an hour in the same function: delete cron history older than 7 days, and run `purge_expired_member_stories()`, which exists in Production but **has no caller or schedule** (0 stories stored today).

Expected afterwards: close to zero Edge invocations while idle, and about 30,000 history rows
(roughly 5 MB) at steady state.

Test: `node scripts/db/scheduler-due-gate-test.mjs` — 13/13 on local PostgreSQL 15 with the
repository's real FB functions and stand-ins for `cron`, `net` and `vault`. **Not hosted proof.**

## 6. Risks to accept before approving

- **Free-project pausing.** Supabase pauses Free projects with too little "user database activity" over 7 days ([docs](https://supabase.com/docs/guides/platform/free-project-pausing)) and does not say whether internal cron work or these function calls count. Removing about 2,880 daily gateway requests could matter in a very quiet week. Supabase emails a warning first. Watch for it.
- A missing Vault secret would surface only when work is due, not every minute.
- Pruned history cannot be restored. The first prune deletes most of the 145,000 rows; table space is reused, not necessarily returned.

## 7. After approval

1. Run the SQL file once in the SQL editor.
2. Confirm `cron.job` still lists exactly three jobs, unchanged.
3. Confirm `net._http_response` shows no FB calls while idle, and a call after a test deletion in a non-production account.
4. Record it as a migration plus clean-start manifest entry in a follow-up pull request.

## 8. Related limits

- **Resend Free:** 100 emails/day, 3,000/month, shared by application, Auth and received mail; one webhook endpoint ([docs](https://resend.com/docs/knowledge-base/account-quotas-and-limits)).
- **Vercel Hobby** is for non-commercial use. Decide whether Freeborn qualifies before it charges or grows.
- The Supabase organization's plan could not be read with the supplied token (403). Free is assumed.
