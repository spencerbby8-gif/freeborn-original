// Adds delivery events to the existing inbound webhook (no new endpoint). Dry run unless --apply.
// Run only AFTER the code that records delivery events is live, otherwise they are acknowledged and lost.
const key = process.env.RESEND_ADMIN_API_KEY;
if (!key) throw new Error("Set RESEND_ADMIN_API_KEY.");
const endpoint = "https://freeborndating.com/api/email/inbound";
const events = ["email.received", "email.delivered", "email.bounced", "email.complained", "email.failed"];
const api = async (path, init) => {
  const res = await fetch(`https://api.resend.com${path}`, { ...init, headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" } });
  if (!res.ok) throw new Error(`Resend ${res.status}`);
  return res.json();
};
const { data } = await api("/webhooks");
const hook = data.find((w) => w.endpoint === endpoint);
if (!hook) throw new Error("Inbound webhook not found.");
console.log({ before: hook.events });
if (process.argv.includes("--apply")) {
  await api(`/webhooks/${hook.id}`, { method: "PATCH", body: JSON.stringify({ events }) });
  console.log({ after: (await api(`/webhooks/${hook.id}`)).events });
} else console.log({ wouldSet: events });
