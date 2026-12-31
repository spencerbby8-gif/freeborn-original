# Freeborn support routing runbook

## Path
1. MX for `freeborndating.com`: `receive.forge.rmta.net` (priority 9, Resend) wins over
   `mailserver.businessidentity.llc` (priority 10, older mailbox host, left in place as fallback).
2. Resend stores the message and calls `POST https://freeborndating.com/api/email/inbound`
   (`email.received`, Svix-signed).
3. The route forwards mail addressed to `support@freeborndating.com` to `SUPPORT_FORWARD_TO`,
   from `inbound@freeborndating.com`, with Reply-To set to the original sender.
   Mail to any other address at the domain is stored in Resend and not forwarded.

## Configuration (Vercel, Production only, type Sensitive)
`RESEND_INBOUND_API_KEY` (full access; reading received mail requires it),
`RESEND_INBOUND_WEBHOOK_SECRET`, `SUPPORT_FORWARD_TO`.

## Gmail "Send mail as"
Gmail > Settings > Accounts and Import > Send mail as > Add another email address.
- Name `Freeborn Support`, address `support@freeborndating.com`, "Treat as an alias" on.
- SMTP `smtp.resend.com`, port `465`, SSL, username `resend`,
  password: a new Resend API key with **Sending access** limited to `freeborndating.com`.
  Create it in the Resend dashboard and paste it straight into Gmail.
- Gmail's verification code is sent to support@ and arrives through the forwarder.

## Duplicates and retries
Idempotency key `inbound-forward/<id>` suppresses duplicates for 24 hours. A manual replay of an
older event sends a second copy. A non-2xx response makes Resend retry.

## Troubleshooting
- Nothing arrives: Resend > Webhooks shows each attempt and status. 401 = signing secret mismatch,
  503 = missing environment variable, 502 = Resend API refused the read or send.
- The original is always readable in Resend > Emails > Receiving.
- Check Gmail Spam and add a filter "from:inbound@freeborndating.com → never send to Spam".

## Rollback
Disable the webhook in Resend. Mail keeps being received and stored.

## Verified on Production, 2026-12-30 (UTC)
- Deployment `dpl_CkDiQMhdTSqHJ5Tj1rdj3wjy8sY3`, commit `f89b957`.
- Unsigned, forged and one-hour-old signatures: 401.
- Inbound `fce4849c-8303-411e-b6a9-b585de8f50fa` forwarded as `01a2c4e3-2d0a-7c30-881b-f6f98738bdb6`
  (`delivered`, attachment intact). Four signed replays, two concurrent, returned the same id; one email.
- SMTP as `support@` via `smtp.resend.com:465`: SPF, DKIM, DMARC pass.
- Signup confirmation, password recovery, login: passed; auth mail SPF, DKIM, DMARC pass.
  The QA account was then deleted (file cleanup reported pending).
- "delivered" means the receiving server accepted the message. Inbox placement was not observed.

## Status 2026-12-30
Item 3 below is superseded: application mail was enabled (PR #140). **Item 2 is still open:** PR #138
added the branded templates to the repository, but the hosted Auth configuration read on this date does
not match them (only signup confirmation is Freeborn-branded; recovery and security notices are the
Supabase defaults). Item 1 (Gmail) was not verified.

## Open items
1. Gmail "Send mail as" (above), then reply to a forwarded message and check "Show original".
2. Apply templates: `SUPABASE_ACCESS_TOKEN=... node scripts/email/apply-auth-config.mjs`, then `--apply`.
   Needs a token from an account with access to `ihwtpwlszegrjgakqsxx`.
3. Application mail (welcome, ticket forwarding/acknowledgement, activity alerts) is off in Production:
   `RESEND_API_KEY`, `FREEBORN_EMAIL_FROM`, `RESEND_WEBHOOK_SECRET` and `CRON_SECRET` are not set.
   Review the queued outbox before enabling, so old messages are not sent by surprise.
