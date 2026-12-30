/* Real-Chromium walkthrough on an ISOLATED PREVIEW deployment. Synthetic accounts only.
 * Env: APP_BASE_URL, PREVIEW_PROJECT_REF, PREVIEW_PUBLISHABLE_KEY, QA_OPERATOR, SHOTS_DIR */
const { chromium } = require("playwright");
const fs = require("node:fs");
const sharp = require("sharp");
const { randomUUID, randomBytes } = require("node:crypto");
const { APP_BASE_URL: app, PREVIEW_PROJECT_REF: ref, PREVIEW_PUBLISHABLE_KEY: anon, QA_OPERATOR, SHOTS_DIR = "qa-shots" } = process.env;
if (!app || !ref || ref === "ihwtpwlszegrjgakqsxx" || /freeborndating\.com|freeborn-umber/.test(app)) throw new Error("Preview only");
const sb = `https://${ref}.supabase.co`;
const results = [], users = [];
const check = (name, pass, detail) => { results.push({ name, pass: !!pass, detail }); console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass ? "" : " :: " + JSON.stringify(detail)}`); };
const call = async (url, token, body, method = body ? "POST" : "GET") => {
  const r = await fetch(url, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), apikey: anon, ...(body ? { "content-type": "application/json" } : {}) }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const password = `Qa!${randomBytes(12).toString("base64url")}9a`;
async function signup(email) {
  const r = await call(`${sb}/auth/v1/signup`, null, { email, password });
  if (!r.body?.access_token) throw new Error(`signup ${r.status}`);
  const u = { email, id: r.body.user.id, token: r.body.access_token };
  users.push(u);
  return u;
}
async function onboard(u, gender, show, color) {
  const jpg = await sharp({ create: { width: 640, height: 800, channels: 3, background: color } }).jpeg().toBuffer();
  for (const [step, patch] of [
    ["identity", { display_name: `Qa ${gender}`, birth_date: "1996-04-12", gender }],
    ["location", { city: "Qa Harbour", region: "Testshire", location_source: "manual" }],
    ["relationship_intent", { relationship_goals: ["long_term"], values: ["Family values"] }],
    ["bio", { bio: "Synthetic acceptance account." }],
    ["interests", { lifestyle_preferences: ["Creative"], interests: ["Cooking", "Hiking", "Reading"] }],
    ["photos", { photos: [{ id: randomUUID(), src: `data:image/jpeg;base64,${jpg.toString("base64")}`, isCover: true }], show_genders: show, age_min: 21, age_max: 45, distance_km: 500 }],
  ]) {
    const r = await call(`${app}/api/onboarding`, u.token, { step, patch });
    if (r.status !== 200) throw new Error(`${step} ${r.status}`);
  }
  await call(`${app}/api/onboarding/complete`, u.token, {});
  const skip = await call(`${app}/api/settings`, u.token, { discovery: { filterValues: { onboarding_gate: ["skipped"] } } });
  check("non-negotiables stay skippable (skip is stored)", skip.status === 200, skip);
}
async function signIn(browser, user) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
  // This runner is a datacenter address; mark the UI's security check as done so
  // that the walkthrough tests an operator decision rather than the automatic one.
  await context.addInitScript((id) => sessionStorage.setItem("fb-security-checked", JSON.stringify({ memberId: id, checkedAt: Date.now() })), user.id);
  const page = await context.newPage();
  await page.goto(`${app}/auth?mode=sign-in`, { waitUntil: "domcontentloaded" });
  await page.locator('input[type="email"]').fill(user.email);
  await page.locator('input[name="password"]').fill(password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((u) => !u.pathname.startsWith("/auth"), { timeout: 45000 });
  await page.waitForTimeout(3000);
  return page;
}
const images = (page) => page.evaluate(() => [...document.images].filter((i) => i.src.includes("profile-photos")).map((i) => ({ signed: i.src.includes("/object/sign/"), loaded: i.complete && i.naturalWidth > 0 })));

(async () => {
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  try {
    const operator = await signup(QA_OPERATOR);
    const subject = await signup(`qa-browser-subject-${Date.now().toString(36)}@example.com`);
    const viewer = await signup(`qa-browser-viewer-${Date.now().toString(36)}@example.com`);
    await onboard(subject, "man", ["woman"], { r: 150, g: 70, b: 50 });
    await onboard(viewer, "woman", ["man"], { r: 40, g: 90, b: 150 });

    const s = await signIn(browser, subject);
    await s.goto(`${app}/app`, { waitUntil: "domcontentloaded" });
    await s.waitForTimeout(5000);
    check("normal member reaches the app", new URL(s.url()).pathname.startsWith("/app"), s.url());
    await s.screenshot({ path: `${SHOTS_DIR}/1-member-app.png` });
    const me = await call(`${app}/api/profile/me`, subject.token);
    const url = JSON.stringify(me.body).match(/https:[^"]+profile-photos\/[^"]+/)?.[0];
    await s.goto(`${app}/app/profile`, { waitUntil: "domcontentloaded" });
    await s.waitForFunction(() => { const i = [...document.images].filter((x) => x.src.includes("profile-photos")); return i.length > 0 && i.every((x) => x.complete && x.naturalWidth > 0); }, null, { timeout: 30000 }).catch(() => {});
    const own = await images(s);
    check("signed profile photos render in the browser (CSP and private bucket)", own.length > 0 && own.every((i) => i.signed && i.loaded), own);
    await s.screenshot({ path: `${SHOTS_DIR}/2-member-profile-photo.png` });

    const imposed = await call(`${app}/api/admin/suspensions`, operator.token, { action: "impose", accountId: subject.id, reason: "Synthetic browser QA" });
    check("operator suspends the synthetic subject", imposed.status === 200, imposed);
    await s.goto(`${app}/app`, { waitUntil: "domcontentloaded" });
    await s.waitForURL((u) => u.pathname === "/suspended", { timeout: 30000 }).catch(() => {});
    check("suspended member lands on the restricted screen, still signed in", new URL(s.url()).pathname === "/suspended", s.url());
    await s.getByRole("heading", { name: /access is restricted/i }).waitFor();
    await s.screenshot({ path: `${SHOTS_DIR}/3-restricted.png`, fullPage: true });
    await s.goto(`${app}/onboarding`, { waitUntil: "domcontentloaded" });
    await s.waitForURL((u) => u.pathname === "/suspended", { timeout: 30000 }).catch(() => {});
    check("onboarding also redirects to the restricted screen", new URL(s.url()).pathname === "/suspended", s.url());
    const download = s.waitForEvent("download", { timeout: 45000 }).catch(() => null);
    await s.getByRole("button", { name: "Download my data" }).click();
    const file = await download;
    check("data export downloads from the restricted screen", !!file, file?.suggestedFilename());
    await s.getByRole("link", { name: /appeal/i }).click();
    await s.locator("textarea").waitFor({ timeout: 30000 });
    await s.screenshot({ path: `${SHOTS_DIR}/4-appeal-form.png`, fullPage: true });
    await s.locator("textarea").fill("Synthetic browser appeal: please review this test account.");
    const filed = s.waitForResponse((r) => r.url().endsWith("/api/appeals") && r.request().method() === "POST" && r.status() < 300, { timeout: 60000 });
    await s.locator("textarea").locator("xpath=ancestor::*[.//button][1]").getByRole("button").last().click();
    check("appeal submitted through the UI", !!(await filed));
    await s.waitForTimeout(2000);
    await s.screenshot({ path: `${SHOTS_DIR}/5-appeal-filed.png`, fullPage: true });

    const queue = await call(`${app}/api/admin/suspensions`, operator.token);
    const appeal = queue.body?.appeals?.find((a) => a.account_id === subject.id);
    const cleared = await call(`${app}/api/admin/suspensions`, operator.token, { action: "resolve_appeal", appealId: appeal?.id, verdict: "cleared", reason: "Synthetic QA cleared." });
    check("operator clears the appeal", cleared.status === 200, cleared);
    await s.goto(`${app}/suspended`, { waitUntil: "domcontentloaded" });
    await s.waitForURL((u) => u.pathname.startsWith("/app"), { timeout: 30000 }).catch(() => {});
    check("access is restored in the same browser session", new URL(s.url()).pathname.startsWith("/app"), s.url());
    await s.waitForTimeout(2000);
    await s.screenshot({ path: `${SHOTS_DIR}/6-restored.png` });
  } catch (e) {
    check("walkthrough completed", false, e.message.slice(0, 400));
  } finally {
    await browser.close();
    for (const u of users) {
      const r = await call(`${app}/api/account`, u.token, { action: "delete" });
      check("synthetic account deleted", r.status < 300, r.status);
    }
    const failed = results.filter((r) => !r.pass).length;
    fs.writeFileSync(`${SHOTS_DIR}/results.json`, JSON.stringify({ app, projectRef: ref, passed: results.length - failed, failed, results }, null, 2));
    console.log(JSON.stringify({ passed: results.length - failed, failed }));
    process.exit(failed ? 1 : 0);
  }
})();
