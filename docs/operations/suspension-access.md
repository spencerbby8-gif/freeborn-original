# Suspended accounts: access, operation, release and rollback

## Enforcement
Identity is the immutable Auth user id (`suspensions.account_id`), never the email.

| Layer | Behaviour |
|---|---|
| API | `src/middleware.ts` and `getMember()` refuse every `/api` route not listed in `src/lib/access.ts` (403 `account_restricted`; 503 if the lookup fails) |
| Pages | `/app`, `/onboarding`, `/admin` redirect to `/suspended` |
| Database | restrictive policy `freeborn_not_suspended` on every RLS table in `public` and on `realtime.messages` |
| Storage | `profile-photos` is private; signed URLs last 15 minutes; suspended members cannot upload |
| Realtime | chat and call topics require both participants to be eligible to join |

Still open to a suspended member: appeal, support, account notices, data export,
account deletion and vault erasure. The exact list is `SUSPENDED_ALLOWED`.

## Known limits
- A Realtime socket joined **before** the suspension still receives peer
  broadcasts until it rejoins or its token expires (3600 s on Preview). Neither
  side can create new messages.
- A signed photo URL issued before the suspension works until it expires (900 s).
- Operator actions are API only (`/api/admin/suspensions`, for addresses in
  `FREEBORN_ADMIN_EMAILS`): `impose`, `lift`, `resolve_appeal`, `map_legacy`.
- History is append-only. Suspension rows survive account deletion, including
  their email address.

## Production release sequence
`main` deploys to Production automatically, and the new code reads
`suspensions.account_id`. **Migration 1 must be applied before the merge**, or
member APIs answer 503.

1. Approval of #145 by someone other than its author; `verify` green; branch up to date.
2. Take a database backup and record the current Production deployment id.
3. Apply `20261231000000_suspension_identity_enforcement.sql`. Additive for the
   deployed application. Enforcement starts at once in the database and Realtime
   for every account it can map: on the day of writing, both active legacy rows.
4. Check: `select count(*) from suspensions where active and account_id is null;` must be 0,
   or each remaining row must be mapped with `map_legacy`.
5. Merge #145 and wait for the Production deployment. Smoke test: `/api/health`,
   sign in, deck, photos, chat.
6. Apply `20261231000100_private_profile_photos.sql`. **Only after step 5**: the
   previous build links public photo URLs. Smoke test photos again.

## Rollback
| Problem | Action |
|---|---|
| Application fault after step 6 | Run `rollback/20261231000100_private_profile_photos.rollback.sql`, **then** promote the previous Vercel deployment |
| Application fault after step 5 | Promote the previous deployment |
| Database authorization fault | Run the `20261231000100` rollback, then `rollback/20261231000000_suspension_identity_enforcement.rollback.sql`. This re-opens direct database access to suspended accounts |

Both rollback scripts were run on a fully migrated local PostgreSQL database.
Policies, `public` function bodies and grants, bucket visibility and views then
matched a database built without the two migrations; re-applying the migrations
afterwards succeeded. Production's `profile_photo_visible_to` body differs from
the repository copy; the rollback restores its grant and does not redefine it.
