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
