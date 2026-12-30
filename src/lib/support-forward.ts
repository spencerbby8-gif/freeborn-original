/**
 * Forwards mail received at support@freeborndating.com to the operator's mailbox.
 *
 * Duplicate safety: the send carries `Idempotency-Key: inbound-forward/<inbound id>`.
 * Resend keeps keys for 24 hours, so webhook redeliveries inside that window do not
 * produce a second message. The payload must therefore be a pure function of the
 * inbound email (no timestamps, no signed URLs). A manual replay after 24 hours
 * can forward a second copy.
 */
export const SUPPORT_ADDRESS = "support@freeborndating.com";
export const FORWARDER_ADDRESS = "inbound@freeborndating.com";
const API = "https://api.resend.com";
const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;

type Received = {
  from: string;
  to?: string[] | null;
  cc?: string[] | null;
  received_for?: string[] | null;
  reply_to?: string[] | null;
  subject?: string | null;
  html?: string | null;
  text?: string | null;
  headers?: Record<string, string> | null;
  authentication?: { spf?: string; dkim?: string; dmarc?: string } | null;
};
type Attachment = {
  id: string;
  filename?: string | null;
  content_type?: string | null;
  content_id?: string | null;
  size?: number | null;
  download_url: string;
};

export type ForwardResult =
  | { status: "forwarded"; id: string }
  | { status: "ignored"; reason: "not_support" | "loop" }
  | { status: "duplicate" }
  | { status: "retry"; reason: string };

export function bareAddress(value: string): string {
  const match = /<([^<>]+)>\s*$/.exec(value);
  return (match ? match[1] : value).trim().toLowerCase();
}

export function addressedToSupport(email: Pick<Received, "to" | "cc" | "received_for">): boolean {
  return [...(email.to ?? []), ...(email.cc ?? []), ...(email.received_for ?? [])].some(
    (value) => bareAddress(value) === SUPPORT_ADDRESS,
  );
}

const clean = (value: string, max: number) =>
  value.replace(/[\u0000-\u001f\u007f"<>\\]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export async function forwardInbound(
  emailId: string,
  config: { apiKey: string; forwardTo: string },
  fetcher: typeof fetch = fetch,
): Promise<ForwardResult> {
  const auth = { Authorization: `Bearer ${config.apiKey}` };
  const get = async <T>(path: string): Promise<T> => {
    const res = await fetcher(`${API}${path}`, { headers: auth, signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`resend_get_${res.status}`);
    return (await res.json()) as T;
  };

  const email = await get<Received>(`/emails/receiving/${encodeURIComponent(emailId)}`);
  if (!addressedToSupport(email)) return { status: "ignored", reason: "not_support" };
  const headers = Object.fromEntries(Object.entries(email.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  if (bareAddress(email.from) === FORWARDER_ADDRESS || headers["x-freeborn-forwarded"]) {
    return { status: "ignored", reason: "loop" };
  }

  const listed = await get<{ data?: Attachment[] }>(`/emails/receiving/${encodeURIComponent(emailId)}/attachments`);
  const attachments: { filename: string; content: string; content_type?: string; content_id?: string }[] = [];
  const skipped: string[] = [];
  let total = 0;
  for (const item of [...(listed.data ?? [])].sort((a, b) => a.id.localeCompare(b.id))) {
    const filename = clean(item.filename ?? "", 150) || `attachment-${item.id}`;
    total += item.size ?? 0;
    if (total > MAX_ATTACHMENT_BYTES) {
      skipped.push(filename);
      continue;
    }
    const res = await fetcher(item.download_url, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`attachment_get_${res.status}`);
    attachments.push({
      filename,
      content: Buffer.from(await res.arrayBuffer()).toString("base64"),
      ...(item.content_type ? { content_type: item.content_type } : {}),
      ...(item.content_id ? { content_id: item.content_id } : {}),
    });
  }

  const address = bareAddress(email.from);
  const headerFrom = headers["from"] ?? email.from;
  const checks = email.authentication;
  const notes = [
    `Forwarded from ${SUPPORT_ADDRESS}`,
    `Original sender: ${clean(headerFrom.replace(/<[^<>]*>\s*$/, ""), 100)} (${address})`,
    `Sender checks: SPF ${checks?.spf ?? "unknown"}, DKIM ${checks?.dkim ?? "unknown"}, DMARC ${checks?.dmarc ?? "unknown"}`,
    ...(skipped.length ? [`Attachments too large to forward (open in Resend): ${skipped.join(", ")}`] : []),
  ];
  const displayName =
    clean(headerFrom.includes("<") ? headerFrom.replace(/<[^<>]*>\s*$/, "") : "", 60) || address.replace("@", " at ");

  const res = await fetcher(`${API}/emails`, {
    method: "POST",
    signal: AbortSignal.timeout(20000),
    headers: { ...auth, "Content-Type": "application/json", "Idempotency-Key": `inbound-forward/${emailId}` },
    body: JSON.stringify({
      from: `"${displayName} via Freeborn Support" <${FORWARDER_ADDRESS}>`,
      to: [config.forwardTo],
      reply_to: email.reply_to?.length ? email.reply_to : [address],
      subject: (email.subject ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, 900) || "(no subject)",
      text: `${notes.join("\n")}\n\n${email.text ?? (email.html ? "(HTML message; see HTML view)" : "(empty message)")}`,
      ...(email.html
        ? {
            html: `<div style="font:12px Arial,sans-serif;color:#555;border-bottom:1px solid #ccc;padding-bottom:8px;margin-bottom:12px">${notes.map(escapeHtml).join("<br>")}</div>${email.html}`,
          }
        : {}),
      headers: { "X-Freeborn-Forwarded": "1", "X-Freeborn-Inbound-Id": emailId },
      ...(attachments.length ? { attachments } : {}),
    }),
  });
  const body = (await res.json().catch(() => ({}))) as { id?: string; name?: string };
  if (res.ok && body.id) return { status: "forwarded", id: body.id };
  if (res.status === 409 && body.name === "invalid_idempotent_request") return { status: "duplicate" };
  return { status: "retry", reason: `resend_send_${res.status}` };
}
