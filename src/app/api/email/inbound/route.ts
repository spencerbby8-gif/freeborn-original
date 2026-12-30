import { Webhook } from "svix";
import { isDeliveryEvent, recordDeliveryEvent } from "@/lib/email-delivery";
import { forwardInbound } from "@/lib/support-forward";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Resend `email.received` webhook. The Free plan allows one webhook endpoint, so
 * this endpoint also records delivery events when it is subscribed to them. Svix verifies the raw bytes and timestamp
 * before anything is parsed. Never log sender, recipient or message content.
 */
export async function POST(request: Request) {
  const secret = process.env.RESEND_INBOUND_WEBHOOK_SECRET;
  const apiKey = process.env.RESEND_INBOUND_API_KEY;
  const forwardTo = process.env.SUPPORT_FORWARD_TO;
  if (!secret || !apiKey || !forwardTo) {
    return Response.json({ error: "Inbound forwarding unavailable." }, { status: 503 });
  }
  if (Number(request.headers.get("content-length") ?? 0) > 65536) return new Response(null, { status: 413 });
  const raw = await request.text();
  if (raw.length > 65536) return new Response(null, { status: 413 });

  let event: { type?: string; created_at?: string; data?: { email_id?: unknown } };
  try {
    new Webhook(secret).verify(raw, {
      "svix-id": request.headers.get("svix-id") ?? "",
      "svix-timestamp": request.headers.get("svix-timestamp") ?? "",
      "svix-signature": request.headers.get("svix-signature") ?? "",
    });
    event = JSON.parse(raw);
  } catch {
    return Response.json({ error: "Invalid webhook signature." }, { status: 401 });
  }

  if (isDeliveryEvent(event?.type)) return recordDeliveryEvent(event);
  if (event?.type !== "email.received") return Response.json({ ok: true, ignored: "event_type" });
  const emailId = event.data?.email_id;
  if (typeof emailId !== "string" || !/^[0-9a-f-]{36}$/i.test(emailId)) {
    return Response.json({ error: "Invalid event." }, { status: 400 });
  }

  try {
    const result = await forwardInbound(emailId, { apiKey, forwardTo });
    // A non-2xx response makes Resend redeliver the event.
    if (result.status === "retry") return Response.json({ error: result.reason }, { status: 502 });
    return Response.json({ ok: true, ...result });
  } catch (error) {
    const reason =
      error instanceof Error && /^(resend|attachment)_get_\d{3}$/.test(error.message) ? error.message : "forward_failed";
    console.error("inbound_forward_failed", reason);
    return Response.json({ error: reason }, { status: 502 });
  }
}
