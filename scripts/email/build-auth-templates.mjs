// Generates the nine Supabase Auth templates from one layout. The layout matches the
// signup confirmation email that Production was sending on 2026-12-30.
// Usage: node scripts/email/build-auth-templates.mjs [--check]
import { readFileSync, writeFileSync } from "node:fs";

const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const EMAIL = '<span style="color:#fbf7f2;font-weight:700;">{{ .Email }}</span>';
const p = (margin, size, lh, color, body) =>
  `<p style="margin:${margin};font-family:${SANS};font-size:${size};line-height:${lh};color:${color};">${body}</p>`;

const codeBlock = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="#10131c" style="background-color:#10131c;border:1px solid rgba(217,167,82,0.35);border-radius:16px;padding:20px 12px;"><p style="margin:0;font-family:'Courier New',Courier,monospace;font-size:34px;font-weight:700;letter-spacing:10px;color:#fbf7f2;">{{ .Token }}</p></td></tr></table>`;
const button = (href, label) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="#fbf7f2" style="background-color:#fbf7f2;border-radius:12px;"><a href="${href}" target="_blank" style="display:inline-block;padding:13px 26px;font-family:${SANS};font-size:14px;font-weight:800;color:#05070d;text-decoration:none;">${label}</a></td></tr></table>`;
const after = (text) => p("14px 0 22px 0", "12.5px", "1.55", "#9aa1b8", text);

function layout({ preheader, eyebrow, title, intro, block, note, cta, closing }) {
  return `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#05070d" style="background-color:#05070d;">
<tr><td align="center" style="padding:28px 16px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:100%;">
<tr><td style="padding:6px 4px 22px 4px;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td width="48" valign="middle" style="padding-right:12px;"><img src="https://freeborndating.com/images/brand/monogram-96.png" width="48" height="48" alt="Freeborn" style="display:block;width:48px;height:48px;border:0;" /></td>
<td valign="middle"><p style="margin:0;font-family:${SANS};font-size:22px;font-weight:800;letter-spacing:-0.2px;color:#fbf7f2;">Freeborn</p><p style="margin:2px 0 0 0;font-family:${SANS};font-size:9.5px;font-weight:700;letter-spacing:2.6px;color:#cfc4b4;">DATE LIKE YOU MEAN IT.</p></td>
</tr></table>
</td></tr>
<tr><td bgcolor="#0b0e17" style="background-color:#0b0e17;border:1px solid rgba(251,247,242,0.10);border-radius:20px;padding:30px 26px 28px 26px;">
<p style="margin:0 0 10px 0;font-family:${SANS};font-size:10.5px;font-weight:800;letter-spacing:2.4px;color:#d9a752;">&#9679;&nbsp; ${eyebrow}</p>
<h1 style="margin:0 0 10px 0;font-family:Georgia,'Times New Roman',serif;font-size:27px;line-height:1.15;font-weight:600;letter-spacing:-0.3px;color:#fbf7f2;">${title}</h1>
${p("0 0 22px 0", "14px", "1.6", "#9aa1b8", intro)}
${block}
${note ? after(note) : '<div style="height:4px;">&nbsp;</div>'}
${cta ? button(cta[0], cta[1]) : ""}
${p("20px 0 0 0", "12px", "1.55", "#9aa1b8", closing)}
</td></tr>
<tr><td style="padding:20px 6px 4px 6px;">
${p("0 0 6px 0", "11px", "1.6", "#9aa1b8", 'Help: <a href="mailto:support@freeborndating.com" style="color:#cfc4b4;text-decoration:underline;">support@freeborndating.com</a>. Freeborn will never ask you for a sign-in or verification code. <a href="https://freeborndating.com/#safety" style="color:#cfc4b4;text-decoration:underline;">Read the standard</a>')}
<p style="margin:0;font-family:${SANS};font-size:10.5px;color:#6b7185;">&copy; 2026 Freeborn &middot; Date like you mean it.</p>
</td></tr>
</table>
</td></tr>
</table>
`;
}

const home = ["https://freeborndating.com", "Open Freeborn"];
const reset = ["https://freeborndating.com/auth", "Secure your account"];
const link = (label) => ({ block: button("{{ .ConfirmationURL }}", label) });
const notice = (subject, title, intro) => ({
  subject,
  preheader: title,
  eyebrow: "SECURITY NOTICE",
  title,
  intro,
  block: "",
  cta: reset,
  closing: "If this was not you, reset your password and contact support straight away.",
});

export const templates = {
  confirmation: {
    subject: "Your Freeborn confirmation code",
    preheader: "Your confirmation code is inside — it expires in 60 minutes.",
    eyebrow: "CONFIRM IT'S YOU",
    title: "Enter your code to finish joining",
    intro: `We sent this code to ${EMAIL}. Type it on the confirmation screen to create your account.`,
    block: codeBlock,
    note: "The code expires in 60 minutes. If it expires, request a fresh one from the confirmation screen.",
    cta: home,
    closing: "Didn't create this account? Ignore this email — nothing happens without the code.",
  },
  magic_link: {
    subject: "Your Freeborn sign-in code",
    preheader: "Your sign-in code is inside.",
    eyebrow: "SIGN IN",
    title: "Your sign-in code",
    intro: `Enter this code on the Freeborn sign-in screen for ${EMAIL}.`,
    block: codeBlock,
    note: "The code expires in 60 minutes.",
    cta: home,
    closing: "Didn't ask to sign in? Ignore this email.",
  },
  recovery: {
    subject: "Reset your Freeborn password",
    preheader: "Choose a new password for your Freeborn account.",
    eyebrow: "ACCOUNT RECOVERY",
    title: "Choose a new password",
    intro: `We received a password reset request for ${EMAIL}.`,
    ...link("Choose a new password"),
    note: "Open the link in the same browser you used to ask for it. It expires in 60 minutes.",
    closing: "Didn't ask for this? Ignore this email — your password stays the same.",
  },
  email_change: {
    subject: "Confirm your Freeborn email change",
    preheader: "Confirm your new email address.",
    eyebrow: "EMAIL CHANGE",
    title: "Confirm your new email",
    intro: `Confirm changing your account email from ${EMAIL} to <span style="color:#fbf7f2;font-weight:700;">{{ .NewEmail }}</span>.`,
    ...link("Confirm email change"),
    note: "The link expires in 60 minutes.",
    closing: "Didn't request this? Do not use the link, and contact support.",
  },
  reauthentication: {
    subject: "Your Freeborn security code",
    preheader: "Your security code is inside.",
    eyebrow: "CONFIRM IT'S YOU",
    title: "Your security code",
    intro: "Enter this code to authorize the account action you requested.",
    block: codeBlock,
    note: "The code expires in 60 minutes.",
    closing: "Didn't request this? Change your password.",
  },
  password_changed_notification: notice("Your Freeborn password changed", "Your password was changed", `The password for ${EMAIL} was changed.`),
  email_changed_notification: notice("Your Freeborn email changed", "Your email was changed", `Your account email changed from {{ .OldEmail }} to ${EMAIL}.`),
  identity_linked_notification: notice("A sign-in method was linked to Freeborn", "New sign-in method added", `{{ .Provider }} sign-in was linked to ${EMAIL}.`),
  identity_unlinked_notification: notice("A sign-in method was removed from Freeborn", "Sign-in method removed", `{{ .Provider }} sign-in was removed from ${EMAIL}.`),
};

const dir = new URL("../../supabase/email-templates/", import.meta.url);
const config = {};
const files = {};
for (const [name, { subject, ...parts }] of Object.entries(templates)) {
  const html = layout(parts);
  files[`${name}.html`] = html;
  config[`mailer_subjects_${name}`] = subject;
  config[`mailer_templates_${name}_content`] = html;
}
for (const flag of ["password_changed", "email_changed", "identity_linked", "identity_unlinked"]) {
  config[`mailer_notifications_${flag}_enabled`] = true;
}
files["reviewed-auth-config.json"] = JSON.stringify(config, null, 2) + "\n";

const check = process.argv.includes("--check");
const stale = [];
for (const [file, content] of Object.entries(files)) {
  if (!check) writeFileSync(new URL(file, dir), content);
  else if (readFileSync(new URL(file, dir), "utf8") !== content) stale.push(file);
}
if (stale.length) {
  console.error("Stale templates:", stale.join(", "));
  process.exit(1);
}
console.log(check ? "Templates match the generator." : `Wrote ${Object.keys(files).length} files.`);
