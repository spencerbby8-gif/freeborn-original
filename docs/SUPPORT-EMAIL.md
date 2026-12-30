# Support email: how the pieces fit

The private destination mailbox is deliberately not written in this public repository.
It lives only in the Vercel Production variable `SUPPORT_FORWARD_TO`.

## Paths

| Path | Component |
| --- | --- |
| Inbound `support@freeborndating.com` | Resend `email.received` webhook → `/api/email/inbound` → `SUPPORT_FORWARD_TO` |
| Application mail | DB triggers → `member_email_outbox` → pg_cron `member-email-dispatch` → `/api/internal/email-dispatch` → Resend |
| Delivery evidence | Resend delivery webhook → `/api/email/webhook` |
| Auth mail | Supabase Auth SMTP (configured in Supabase, independent of the above) |

## Production variables

`RESEND_API_KEY` (sending-only, restricted to freeborndating.com),
`FREEBORN_EMAIL_FROM=support@freeborndating.com`, `CRON_SECRET` (equal to Vault
`email_dispatch_secret`), `RESEND_WEBHOOK_SECRET`, plus the three inbound variables.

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
