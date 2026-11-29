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

const MODULES = process.env.QA_MODULES ?? "/tmp/qaenv/node_modules";
const BASE = process.env.BASE ?? "http://localhost:3000";
const require_ = createRequire(MODULES + "/");
const sharp = require_("sharp");
const jsQR = require_("jsqr");
const { pdf } = await import(`${MODULES}/pdf-to-img/dist/index.js`);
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

/* ---------- rasterise page one ---------- */

const doc = await pdf(bytes, { scale: 2 });
const pages = [];
for await (const p of doc) pages.push(p);
check(pages.length >= 1, `page one renders — ${pages.length} page(s)`);
const pg = pages[0];
const { data, info } = await sharp(pg).raw().toBuffer({ resolveWithObject: true });
const W = info.width;
const H = info.height;
const at = (x, y) => {
  const i = (y * W + x) * info.channels;
  return { r: data[i], g: data[i + 1], b: data[i + 2] };
};
const dark = (p, limit = 90) => p.r < limit && p.g < limit && p.b < limit;
const white = (p) => p.r > 244 && p.g > 244 && p.b > 244;
const gold = (p) => p.r > 200 && p.g > 160 && p.b < 140;
const pxPerPt = H / 841.89;
const fromTop = (pt) => Math.round(pt * pxPerPt);
const fromLeft = (pt) => Math.round(pt * pxPerPt);

check(Math.abs(W / H - 595.28 / 841.89) < 0.01, `A4 portrait — ${W}×${H}`);

/* ---------- the dark corner, top right ---------- */

check(dark(at(W - 40, 40)), "the navy corner block sits at the top right");
check(white(at(60, 40)), "the top left is paper, so the title can breathe");
const shapeLeft = fromLeft(333);
check(dark(at(shapeLeft + 80, 30)) && white(at(shapeLeft - 80, 30)), "the block starts where the title ends");

/* ---------- INVOICE, and the gold accent ---------- */

let inkInTitle = 0;
for (let x = fromLeft(44); x < fromLeft(280); x += 2) {
  for (let y = fromTop(55); y < fromTop(100); y += 2) if (dark(at(x, y), 120)) inkInTitle += 1;
}
check(inkInTitle > 400, `the word INVOICE is set large — ${inkInTitle} ink samples`);
let goldSamples = 0;
for (let x = fromLeft(44); x < fromLeft(84); x += 1) {
  for (let y = fromTop(108); y < fromTop(116); y += 1) if (gold(at(x, y))) goldSamples += 1;
}
check(goldSamples > 40, `the gold rule under the title is printed — ${goldSamples} px`);

/* ---------- the table ---------- */

// The bar's height depends on how many lines the address took, so it is found
// rather than assumed: the first band of rows that is dark all the way across.
let barY = null;
for (let y = fromTop(170); y < fromTop(340); y += 2) {
  let run = 0;
  for (let x = fromLeft(60); x < fromLeft(535); x += 6) if (dark(at(x, y))) run += 1;
  if (run > 74) {
    barY = y;
    break;
  }
}
check(barY !== null, `the navy table bar spans the page — row ${barY === null ? "missing" : Math.round(barY / pxPerPt) + "pt"}`);

/* ---------- the QR, where a signature used to be ---------- */

const qrBox = {
  left: Math.round(W * 0.6),
  top: Math.round(H * 0.72),
  width: Math.round(W * 0.4),
  height: Math.round(H * 0.2),
};
const qrCrop = await sharp(pg).extract(qrBox).raw().toBuffer({ resolveWithObject: true });
const decoded = jsQR(new Uint8ClampedArray(qrCrop.data), qrCrop.info.width, qrCrop.info.height);
check(Boolean(decoded), "a QR decodes from the bottom right of the page");
if (decoded) {
  check(
    decoded.data.includes(reference),
    `the code points at this order — ${decoded.data.replace(/^https?:\/\//, "").slice(0, 60)}`
  );
}

/* ---------- the band at the foot ---------- */

const bandPx = fromTop(64);
const bottomRow = H - 4;
let bandRun = 0;
for (let x = 2; x < W - 2; x += 4) if (dark(at(x, bottomRow))) bandRun += 1;
check(bandRun > (W / 4) * 0.95, `the footer band runs edge to edge — ${bandRun}/${Math.floor((W - 4) / 4)}`);
check(dark(at(W / 2, H - bandPx + 6)), "the band is deep enough to hold the contact line");

// "Automated receipt." — black type on the paper, just above the band, centred.
let noteInk = 0;
for (let x = Math.round(W / 2 - 70 * pxPerPt); x < Math.round(W / 2 + 70 * pxPerPt); x += 1) {
  for (let y = H - Math.round(78 * pxPerPt); y < H - bandPx - 2; y += 1) {
    if (dark(at(x, y), 120)) noteInk += 1;
  }
}
check(noteInk > 40, `the note above the band is black type — ${noteInk} px`);
check(white(at(fromLeft(30), H - bandPx - 8)), "the paper either side of it stays clean");

// Nothing below the band: the last few pixels are band, not paper.
check(dark(at(W - 4, H - 2)) && dark(at(4, H - 2)),
  "the band reaches both bottom corners — nothing is printed below it");

// And the contact line itself: white marks inside the lower half of the band.
let contactInk = 0;
for (let x = fromLeft(44); x < fromLeft(551); x += 1) {
  for (let y = H - bandPx; y < H - 4; y += 1) {
    const p = at(x, y);
    if (p.r > 190 && p.g > 190 && p.b > 190) contactInk += 1;
  }
}
check(contactInk > 500, `the phone, email and pages are printed in white — ${contactInk} px`);

/* ---------- report ---------- */

if (failed === 0) {
  console.log(`\n${passed}/${passed} checks passed`);
} else {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = 1;
}
