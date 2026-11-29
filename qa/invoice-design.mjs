/**
 * The invoice's design contract, checked on a real PDF.
 *
 * The bill is drawn code-first, so nothing stops a later tweak from nudging the
 * footer band up the page or letting a paragraph run under it. This script buys a
 * small order, downloads its invoice, rasterises page one and asks the pixels the
 * questions a bursar would ask by eye:
 *
 *   · is the dark corner where the school's name belongs, at the top right?
 *   · is the navy bar over the item table there, and does the row text clear it?
 *   · does the QR decode, and is it the buyer's order?
 *   · is the footer band at the very foot, edge to edge, with "Automated receipt."
 *     in black just above it?
 *   · is there nothing printed *below* the band?
 *
 *   QA_MODULES=/tmp/qaenv/node_modules QA_LIBS=/tmp/al/lib BASE=http://127.0.0.1:3000 \
 *     node qa/invoice-design.mjs
 *
 * Needs the QA-only modules in `QA_MODULES` (sharp, jsqr, pdf-to-img,
 * playwright-core); none of them are app dependencies.
 */
import { createRequire } from "node:module";
import { checkLetterhead, pagesOf } from "./letterhead-check.mjs";

const MODULES = process.env.QA_MODULES ?? "/tmp/qaenv/node_modules";
const BASE = process.env.BASE ?? "http://localhost:3000";
const require_ = createRequire(MODULES + "/");
const { chromium: pw } = require_("playwright-core");
const chromiumMod = require_("@sparticuz/chromium");
const chromium = chromiumMod.default ?? chromiumMod;

let passed = 0;
let failed = 0;
const ok = (message) => {
  passed += 1;
  console.log(`  ✓ ${message}`);
};
const bad = (message) => {
  failed += 1;
  console.log(`  ✗ ${message}`);
};
const check = (condition, message) => (condition ? ok(message) : bad(message));

/* ------------------------------------------------------------------ */

const exe = await chromium.executablePath();
const browser = await pw.launch({
  executablePath: exe,
  args: [...chromium.args, "--no-sandbox", "--disable-dev-shm-usage"],
  env: { ...process.env, LD_LIBRARY_PATH: process.env.QA_LIBS ?? "/tmp/al/lib" },
});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

const email = `bill.${Date.now()}@example.lk`;
await page.request.post(`${BASE}/api/account/sign-up`, {
  data: { name: "Sanduni Rathnayake", email, phone: "0771234000", password: "thomian-qa-2026" },
});
const order = await page.request.post(`${BASE}/api/orders`, {
  data: {
    name: "Sanduni Rathnayake",
    email,
    phone: "0771234000",
    fulfilment: "delivery",
    payment: "cod",
    addressLine: "221, Trincomalee Street",
    city: "Matale",
    district: "Matale",
    postal: "21000",
    items: [
      { slug: "college-tie", qty: 1, colour: "Navy", size: "" },
      { slug: "prefect-badge", qty: 2, colour: "", size: "" },
    ],
  },
});
const body = await order.json();
if (!body?.order?.reference) {
  console.error("could not place the order:", order.status(), body);
  await browser.close();
  process.exit(1);
}
const reference = body.order.reference;

const res = await page.request.get(`${BASE}/order/${reference}/invoice?t=${body.token}`);
const bytes = await res.body();
await browser.close();

check(res.status() === 200, `the invoice downloads — ${res.status()}, ${bytes.length} bytes`);
check(bytes.subarray(0, 5).toString() === "%PDF-", "it is a real PDF");

/* ---------- rasterise page one, and let the shared checker ask its questions ---------- */

const pages = await pagesOf(bytes);
check(pages.length >= 1, `page one renders — ${pages.length} page(s)`);
const sheet = await checkLetterhead({
  page: pages[0],
  title: "The word INVOICE",
  qrIncludes: reference,
});
passed += sheet.passed;
failed += sheet.failed;

/* ---------- report ---------- */

if (failed === 0) {
  console.log(`\n${passed}/${passed} checks passed`);
} else {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = 1;
}
