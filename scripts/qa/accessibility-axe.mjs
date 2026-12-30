/**
 * Accessibility regression scan (axe-core) for the public landing + auth pages.
 *
 * Method: Playwright Chromium with a bypassCSP *test context* — the app's
 * nonce-based Content-Security-Policy otherwise refuses script injection.
 * bypassCSP relaxes CSP only inside this test browser; the deployed app's
 * headers are unchanged and are verified separately.
 *
 * Usage:
 *   FREEBORN_BASE_URL=https://freeborn-pqptcc8f7-...vercel.app npm run test:a11y
 *   FREEBORN_BASE_URL=http://localhost:3000 npm run test:a11y
 *
 * Exit code: 1 if any violation with impact "critical" or "serious" is found
 * on any scanned page; 0 otherwise. All violations are printed either way.
 */
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const BASE = (process.env.FREEBORN_BASE_URL || "https://freeborn-pqptcc8f7-spencerbby8-5225s-projects.vercel.app").replace(/\/$/, "");
const PAGES = [
  ["landing", "/"],
  ["auth", "/auth"],
];
const FAIL_IMPACTS = new Set(["critical", "serious"]);

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const axeSrc = readFileSync(join(root, "node_modules/axe-core/axe.min.js"), "utf8");

const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage();
page.setDefaultTimeout(60000);

let failures = 0;
for (const [name, path] of PAGES) {
  await page.goto(BASE + path, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);
  await page.addScriptTag({ content: axeSrc });
  const res = await page.evaluate(async () => await axe.run(document, { resultTypes: ["violations", "passes"] }));
  const bad = res.violations.filter((v) => FAIL_IMPACTS.has(v.impact));
  console.log(`${name}: passes=${res.passes.length} violations=${res.violations.length} failing=${bad.length}`);
  for (const v of res.violations) {
    console.log(`  ${v.impact} ${v.id} nodes=${v.nodes.length} targets=${JSON.stringify(v.nodes.slice(0, 3).map((n) => n.target))}`);
  }
  if (bad.length) failures += bad.length;
}
await browser.close();

if (failures > 0) {
  console.error(`FAIL: ${failures} critical/serious accessibility violation group(s)`);
  process.exit(1);
}
console.log("PASS: no critical/serious accessibility violations");
