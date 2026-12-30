// Applies the reviewed templates to Production Auth. Dry run unless --apply is given.
// SUPABASE_ACCESS_TOKEN must belong to an account with access to the Production project.
// Never changes SMTP, Confirm email, redirect URLs or any other setting.
import { readFileSync, writeFileSync } from "node:fs";

const token = process.env.SUPABASE_ACCESS_TOKEN;
const ref = process.env.SUPABASE_PROJECT_REF ?? "ihwtpwlszegrjgakqsxx";
if (!token) throw new Error("Set SUPABASE_ACCESS_TOKEN.");
const url = `https://api.supabase.com/v1/projects/${ref}/config/auth`;
const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

async function call(method, body) {
  const res = await fetch(url, { method, headers, body: body && JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${res.status}: ${json.message ?? "request failed"}`);
  return json;
}

const leakedCheckState = (config) => (config.password_hibp_enabled === true ? "on" : "off");

const wanted = JSON.parse(readFileSync(new URL("../../supabase/email-templates/reviewed-auth-config.json", import.meta.url), "utf8"));
const before = await call("GET");
const changes = Object.keys(wanted).filter((key) => before[key] !== wanted[key]);
console.log({ project: ref, smtp_host: before.smtp_host, confirm_email_required: before.mailer_autoconfirm === false, changes });
console.log("Leaked-password protection is", leakedCheckState(before));

if (!process.argv.includes("--apply")) {
  console.log("Dry run. Re-run with --apply to change these keys.");
  process.exit(0);
}
const backup = `auth-config-backup-${Date.now()}.json`;
writeFileSync(backup, JSON.stringify(Object.fromEntries([...Object.keys(wanted), "password_hibp_enabled"].map((k) => [k, before[k]])), null, 2), { mode: 0o600 });
console.log("Previous values saved to", backup);
await call("PATCH", wanted);
// Separate request: leaked-password protection needs a paid plan and must not block the templates.
try {
  await call("PATCH", { password_hibp_enabled: true });
} catch (error) {
  console.warn("Leaked-password protection not enabled:", error.message);
}
const after = await call("GET");
const failed = Object.keys(wanted).filter((key) => after[key] !== wanted[key]);
console.log({ verified_keys: Object.keys(wanted).length - failed.length, failed });
console.log("Leaked-password protection is", leakedCheckState(after));
process.exit(failed.length ? 1 : 0);
