/** Real route handler and real svix verification; the Resend HTTP API is substituted. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Webhook } from "svix";
import { POST } from "@/app/api/email/inbound/route";

const secret = "whsec_" + Buffer.from("freeborn-inbound-test-secret-32b").toString("base64");
const id = "11111111-2222-3333-4444-555555555555";
const sent = new Map<string, { body: string; id: string }>();
let delivered = 0;
let received: Record<string, unknown> = {};
let signedUrl = 0;

globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.endsWith("/attachments")) {
    return Response.json({ data: [{ id: "a1", filename: "n.txt", content_type: "text/plain", size: 2, download_url: `https://files.test/a1?sig=${++signedUrl}` }] });
  }
  if (url.startsWith("https://files.test/")) return new Response("hi");
  if (url.includes("/emails/receiving/")) return Response.json(received);
  const key = new Headers(init?.headers).get("Idempotency-Key")!;
  const body = String(init?.body);
  const prior = sent.get(key);
  if (prior) {
    return prior.body === body ? Response.json({ id: prior.id }) : Response.json({ name: "invalid_idempotent_request" }, { status: 409 });
  }
  sent.set(key, { body, id: `out-${++delivered}` });
  return Response.json({ id: `out-${delivered}` });
}) as typeof fetch;

const reset = () => {
  sent.clear();
  delivered = 0;
  received = { from: "person@example.com", to: ["support@freeborndating.com"], subject: "Help", text: "Hello", headers: { from: 'Pat "P" <person@example.com>' } };
};

function request(payload: object, options: { secret?: string; at?: Date; tamper?: boolean } = {}) {
  const raw = JSON.stringify(payload);
  const at = options.at ?? new Date();
  const signature = new Webhook(options.secret ?? secret).sign("msg_1", at, raw);
  return new Request("https://freeborndating.com/api/email/inbound", {
    method: "POST",
    headers: { "svix-id": "msg_1", "svix-timestamp": String(Math.floor(at.getTime() / 1000)), "svix-signature": signature },
    body: options.tamper ? raw + " " : raw,
  });
}
const event = { type: "email.received", data: { email_id: id } };

process.env.RESEND_INBOUND_WEBHOOK_SECRET = secret;
process.env.RESEND_INBOUND_API_KEY = "test-key";
process.env.SUPPORT_FORWARD_TO = "owner@example.com";

test("fails closed without configuration", async () => {
  reset();
  delete process.env.SUPPORT_FORWARD_TO;
  assert.equal((await POST(request(event))).status, 503);
  process.env.SUPPORT_FORWARD_TO = "owner@example.com";
  assert.equal(delivered, 0);
});

test("rejects unsigned, wrong-secret, tampered and stale requests", async () => {
  reset();
  const other = "whsec_" + Buffer.from("a-different-secret-of-32-bytes!!").toString("base64");
  const unsigned = new Request("https://x.test", { method: "POST", body: JSON.stringify(event) });
  for (const req of [unsigned, request(event, { secret: other }), request(event, { tamper: true }), request(event, { at: new Date(Date.now() - 3600_000) })]) {
    assert.equal((await POST(req)).status, 401);
  }
  assert.equal(delivered, 0);
});

test("duplicate and concurrent events forward exactly once", async () => {
  reset();
  const first = await (await POST(request(event))).json();
  const again = await (await POST(request(event))).json();
  await Promise.all([POST(request(event)), POST(request(event))]);
  assert.equal(first.status, "forwarded");
  assert.equal(again.id, first.id);
  assert.equal(delivered, 1);
  const payload = JSON.parse(sent.get(`inbound-forward/${id}`)!.body);
  assert.deepEqual(payload.to, ["owner@example.com"]);
  assert.deepEqual(payload.reply_to, ["person@example.com"]);
  assert.equal(payload.attachments[0].content, Buffer.from("hi").toString("base64"));
  assert.equal(payload.from, '"Pat P via Freeborn Support" <inbound@freeborndating.com>');
});

test("ignores other recipients, loops and other event types", async () => {
  reset();
  received = { ...received, to: ["qa@freeborndating.com"] };
  assert.equal((await (await POST(request(event))).json()).reason, "not_support");
  reset();
  received = { ...received, from: "inbound@freeborndating.com" };
  assert.equal((await (await POST(request(event))).json()).reason, "loop");
  assert.equal((await (await POST(request({ type: "email.sent", data: {} }))).json()).ignored, "event_type");
  assert.equal((await POST(request({ type: "email.received", data: { email_id: "../x" } }))).status, 400);
  assert.equal(delivered, 0);
});

test("delivery events are never forwarded and malformed ones are rejected", async () => {
  reset();
  assert.equal((await POST(request({ type: "email.bounced", data: { email_id: id } }))).status, 400);
  const other = "whsec_" + Buffer.from("a-different-secret-of-32-bytes!!").toString("base64");
  const forged = request({ type: "email.bounced", created_at: new Date().toISOString(), data: { email_id: id } }, { secret: other });
  assert.equal((await POST(forged)).status, 401);
  assert.equal(delivered, 0);
});
