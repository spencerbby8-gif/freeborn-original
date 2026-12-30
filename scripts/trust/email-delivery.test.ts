/** Real webhook route, real Svix verification and real dispatcher on a disposable
 *  local database (created by scripts/db/local-replay.mjs). Only Resend is substituted. */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { sql } from "drizzle-orm";
import { Webhook } from "svix";
import { db, pool } from "@/db";
import { POST } from "@/app/api/email/inbound/route";
import { dispatchMemberEmails } from "@/lib/member-notifications";

if (!/@(127\.0\.0\.1|localhost)[:/]/.test(process.env.SUPABASE_TRANSACTION_POOLER ?? "")) throw new Error("local database only");

const secret = "whsec_" + Buffer.from("freeborn-delivery-test-secret-32b").toString("base64");
Object.assign(process.env, {
  RESEND_INBOUND_WEBHOOK_SECRET: secret, RESEND_INBOUND_API_KEY: "test", SUPPORT_FORWARD_TO: "owner@example.test",
  RESEND_API_KEY: "test", FREEBORN_EMAIL_FROM: "support@freeborndating.com", NEXT_PUBLIC_APP_URL: "https://freeborndating.com",
});

type Sent = { key: string; body: Record<string, unknown> };
const sent: Sent[] = [];
let duringSend: ((providerId: string) => Promise<void>) | undefined;
let failWith: number | undefined;
globalThis.fetch = (async (_url: string | URL, init?: RequestInit) => {
  if (failWith) return new Response("{}", { status: failWith });
  const key = new Headers(init?.headers).get("Idempotency-Key")!;
  sent.push({ key, body: JSON.parse(String(init?.body)) });
  const id = "prov-" + key.split(":")[1];
  await duringSend?.(id);
  return Response.json({ id });
}) as typeof fetch;

let n = 0;
const event = (type: string, emailId: string, at = new Date(), key = secret, signedAt = new Date()) => {
  const raw = JSON.stringify({ type, created_at: at.toISOString(), data: { email_id: emailId } });
  const id = `msg_${++n}`;
  return new Request("https://t.local/api/email/inbound", { method: "POST", body: raw, headers: {
    "svix-id": id, "svix-timestamp": String(Math.floor(signedAt.getTime() / 1000)),
    "svix-signature": new Webhook(key).sign(id, signedAt, raw) } });
};
const rows = async <T = Record<string, string>>(q: ReturnType<typeof sql>) => (await db.execute(q)).rows as T[];
const user = "33333333-3333-4333-8333-333333333333";
const row = async (key: string) => (await rows(sql`select * from public.member_email_outbox where event_key=${key}`))[0];
const queue = (key: string, kind = "welcome") => db.execute(sql`insert into public.member_email_outbox(user_id,event_key,kind,source_id,available_at)
  values(${user}::uuid,${key},${kind},gen_random_uuid(),now()-interval '1 second')`);

test("setup", async () => {
  await db.execute(sql`delete from public.member_email_outbox`);
  await db.execute(sql`insert into auth.users(id,email,email_confirmed_at) values(${user}::uuid,'delivery@example.test',now()) on conflict (id) do nothing`);
  await db.execute(sql`insert into public.user_profiles(id,email) values(${user}::uuid,'delivery@example.test') on conflict (id) do nothing`);
  await db.execute(sql`delete from public.member_email_outbox`);
});

test("concurrent dispatchers send each row exactly once, from the support identity", async () => {
  for (let i = 0; i < 8; i++) await queue(`c${i}`);
  await Promise.all([dispatchMemberEmails(20), dispatchMemberEmails(20), dispatchMemberEmails(20)]);
  assert.equal(sent.length, 8);
  assert.equal(new Set(sent.map((s) => s.key)).size, 8);
  for (const s of sent) {
    assert.equal(s.body.from, "Freeborn Support <support@freeborndating.com>");
    assert.equal(s.body.reply_to, "support@freeborndating.com");
  }
});

test("event arriving before the provider id is stored gets 503, then records on retry", async () => {
  await queue("race");
  let early = 0, request: (() => Request) | undefined;
  duringSend = async (id) => { request = () => event("email.delivered", id); early = (await POST(request())).status; };
  await dispatchMemberEmails(20);
  duringSend = undefined;
  assert.equal(early, 503);
  assert.equal((await POST(request!())).status, 200);
  assert.equal((await row("race")).delivery_status, "delivered");
});

test("unrelated events are never stuck: old event, or stuck claim, is acknowledged", async () => {
  await queue("busy");
  await db.execute(sql`update public.member_email_outbox set status='sending',claimed_at=now() where event_key='busy'`);
  assert.equal((await POST(event("email.delivered", "auth-mail"))).status, 503);
  assert.equal((await POST(event("email.delivered", "auth-mail", new Date(Date.now() - 16 * 60_000)))).status, 200);
  await db.execute(sql`update public.member_email_outbox set claimed_at=now()-interval '11 minutes' where event_key='busy'`);
  assert.equal((await POST(event("email.delivered", "auth-mail"))).status, 200);
  await db.execute(sql`update public.member_email_outbox set status='suppressed' where event_key='busy'`);
});

test("forged and stale signatures are rejected; redelivery is harmless", async () => {
  const id = (await row("c0")).provider_id;
  const other = "whsec_" + Buffer.from("a-different-secret-of-32-bytes!!!").toString("base64");
  assert.equal((await POST(event("email.bounced", id, new Date(), other))).status, 401);
  assert.equal((await POST(event("email.bounced", id, new Date(), secret, new Date(Date.now() - 3600_000)))).status, 401);
  assert.equal((await row("c0")).delivery_status, "unknown");
  const at = new Date();
  for (let i = 0; i < 2; i++) assert.equal((await POST(event("email.delivered", id, at))).status, 200);
  assert.equal((await row("c0")).delivery_status, "delivered");
});

test("out of order: an older event never regresses, but a late-arriving bounce still applies", async () => {
  const id = (await row("c1")).provider_id;
  const t = Date.now();
  await POST(event("email.delivered", id, new Date(t)));
  await POST(event("email.failed", id, new Date(t - 5000)));
  assert.equal((await row("c1")).delivery_status, "delivered");
  await POST(event("email.bounced", id, new Date(t - 5000)));
  assert.equal((await row("c1")).delivery_status, "bounced");
  await POST(event("email.delivered", id, new Date(t + 5000)));
  assert.equal((await row("c1")).delivery_status, "bounced");
});

for (const bad of ["email.bounced", "email.complained"]) {
  test(`${bad} suppresses later member sends`, async () => {
    await db.execute(sql`update public.member_email_outbox set delivery_status='unknown', delivery_event_at=null`);
    await POST(event(bad, (await row("c2")).provider_id));
    const before = sent.length;
    await queue(`after-${bad}`); await queue(`after-like-${bad}`, "like");
    await dispatchMemberEmails(20);
    assert.equal(sent.length, before);
    assert.equal((await row(`after-${bad}`)).status, "suppressed");
    assert.equal((await row(`after-like-${bad}`)).status, "suppressed");
  });
}

test("transient provider errors retry with the same idempotency key; permanent ones fail", async () => {
  await db.execute(sql`update public.member_email_outbox set delivery_status='unknown'`);
  await queue("retry"); failWith = 500; await dispatchMemberEmails(20);
  let r = await row("retry");
  assert.equal(r.status, "pending"); assert.ok(new Date(r.available_at) > new Date());
  failWith = undefined;
  await db.execute(sql`update public.member_email_outbox set available_at=now() where event_key='retry'`);
  await dispatchMemberEmails(20);
  assert.equal(sent.at(-1)!.key, "freeborn:" + r.id);
  await queue("perm"); failWith = 422; await dispatchMemberEmails(20); failWith = undefined;
  assert.equal((await row("perm")).status, "failed");
});

after(async () => { await pool.end(); });
