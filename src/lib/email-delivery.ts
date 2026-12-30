import { sql } from "drizzle-orm";
import { db } from "@/db";

const RECONCILE_WINDOW_MS = 15 * 60 * 1000;

/** Resend event types that carry delivery evidence for an outbox send. */
const DELIVERY_STATUS: Record<string, string> = {
  "email.delivered": "delivered",
  "email.bounced": "bounced",
  "email.complained": "complained",
  "email.failed": "failed",
};

export function isDeliveryEvent(type: unknown): boolean {
  return typeof type === "string" && Object.hasOwn(DELIVERY_STATUS, type);
}

/**
 * Record a delivery event. Call ONLY after the Svix signature has been verified.
 * Bounce and complaint are sticky and suppress future member sends.
 * Do not log recipient data or the event body.
 */
export async function recordDeliveryEvent(event: {
  type?: string;
  created_at?: string;
  data?: { email_id?: unknown };
}): Promise<Response> {
  const status = isDeliveryEvent(event.type) ? DELIVERY_STATUS[event.type as string] : undefined;
  if (!status) return Response.json({ ok: true, ignored: true });
  const emailId = event.data?.email_id;
  const createdAt = event.created_at ?? "";
  if (typeof emailId !== "string" || !Number.isFinite(Date.parse(createdAt))) {
    return Response.json({ error: "Invalid event." }, { status: 400 });
  }
  try {
    const { rows: known } = await db.execute(sql`select id from public.member_email_outbox where provider_id=${emailId} limit 1`);
    if (!known.length) {
      // Provider webhooks are account-wide (auth, forwarding, other domains). Ask for a
      // redelivery only while this event could still belong to a send that has not recorded
      // its provider id: the event is fresh and a claim is live. Both bounds are needed so an
      // unrelated event is always acknowledged by a later retry, even if a row is stuck.
      if (Date.now() - Date.parse(createdAt) < RECONCILE_WINDOW_MS) {
        const { rows: inFlight } = await db.execute(sql`select 1 from public.member_email_outbox where status='sending' and claimed_at > now()-interval '10 minutes' limit 1`);
        if (inFlight.length) return Response.json({ error: "Send result not yet reconciled." }, { status: 503 });
      }
      return Response.json({ ok: true, ignored: true });
    }
    // Bounce and complaint apply whatever order events arrive in; other statuses only move
    // forward in event time and never replace a bounce or complaint.
    await db.execute(sql`update public.member_email_outbox set delivery_status=${status},delivery_event_at=greatest(delivery_event_at,${createdAt}::timestamptz) where provider_id=${emailId} and (${status} in ('bounced','complained') or ((delivery_event_at is null or delivery_event_at<=${createdAt}::timestamptz) and delivery_status not in ('bounced','complained')))`);
    return Response.json({ ok: true });
  } catch {
    console.error("member_email_webhook_record_failed");
    return Response.json({ error: "Delivery evidence could not be recorded." }, { status: 503 });
  }
}
