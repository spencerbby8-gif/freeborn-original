# Support email: how the pieces fit

The private destination mailbox is deliberately not written in this public repository.
It lives only in the Vercel Production variable `SUPPORT_FORWARD_TO`.

## Paths

| Path | Component |
| --- | --- |
| Inbound `support@freeborndating.com` | Resend `email.received` webhook → `/api/email/inbound` → `SUPPORT_FORWARD_TO` |
| Application mail | DB triggers → `member_email_outbox` → pg_cron `member-email-dispatch` → `/api/internal/email-dispatch` → Resend |
| Delivery evidence | **Code ready, not active until subscribed.** The single inbound webhook (`/api/email/inbound`) also records `email.delivered`, `email.bounced`, `email.complained` and `email.failed`; the owner must add those event types to that webhook in Resend after deploy. `/api/email/webhook` remains for a plan with a second webhook |
| Auth mail | Supabase Auth SMTP (configured in Supabase, independent of the above) |

## Production variables

`RESEND_API_KEY` (sending-only, restricted to freeborndating.com),
`FREEBORN_EMAIL_FROM=support@freeborndating.com`, `CRON_SECRET` (equal to Vault
`email_dispatch_secret`), plus the three inbound variables. `RESEND_WEBHOOK_SECRET` is not set
(not needed for the single-webhook path). Until the delivery event types are subscribed, bounces
and complaints are not recorded and suppression does not trigger: check them in Resend.

## Quota (Resend Free)

100 emails per UTC day and 3,000 per month, **shared** by application mail, Auth SMTP and inbound
mail (received messages count). A `429` is retried every 5 minutes up to 8 attempts, so a mail that
hits an exhausted daily quota more than about 40 minutes before midnight UTC ends as `failed`.

## Resend API keys

`freeborn-app-sending` (application mail), `freeborn-inbound-forwarder` (inbound forwarding),
`Freeborn` (by last-used timing, Supabase Auth SMTP). Do not revoke these without a replacement.

## Gmail "Send mail as" (done by the mailbox owner)

1. Resend → API Keys → create `gmail-send-as`: Sending access, domain freeborndating.com.
2. Gmail → Settings → Accounts and Import → Add another email address.
   Name `Freeborn Support`, address `support@freeborndating.com`, **untick** "Treat as an alias".
3. SMTP `smtp.resend.com`, port `465`, SSL, username `resend`, password = that key.
4. Gmail emails a confirmation code to support@, which is forwarded to the mailbox.
5. Same screen: "make default"; choose **Always reply from default address**; edit the
   identity and set the reply-to address to `support@freeborndating.com`.

Why not "reply from the same address the message was sent to": forwarded mail is
addressed to the private mailbox, so that option would reply from the private address.

Do not answer a member from Gmail until a test reply shows the support address as From.
