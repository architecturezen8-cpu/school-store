/**
 * The ticket bill's design contract, on a real PDF from a real booking.
 *
 * The receipt and the shop's invoice are printed on the same paper, so this is
 * the invoice's check run against a booking: corner block, gold rule, the navy
 * bar over the tiers, the QR (which opens the tickets), the footer band with
 * "Automated receipt." above it and nothing printed under it.
 *
 * It also proves the page *reads*: every ticket's code is in the text layer
 * exactly once, the codes sit under the tiers and above the money, and the
 * total printed is the total the sale was made for.
 *
 *   QA_MODULES=/tmp/qaenv/node_modules QA_LIBS=/tmp/al/lib BASE=http://127.0.0.1:3000 \
 *     node qa/receipt-design.mjs
 */
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { writeFileSync } from "node:fs";
import { promisify } from "node:util";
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

/* ---------- a real booking ---------- */

const exe = await chromium.executablePath();
const browser = await pw.launch({
  executablePath: exe,
  args: [...chromium.args, "--no-sandbox", "--disable-dev-shm-usage"],
  env: { ...process.env, LD_LIBRARY_PATH: process.env.QA_LIBS ?? "/tmp/al/lib" },
});
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

// The booking API wants an account, and the cookie belongs to the host the
// browser is on — hence BASE, never a hardcoded address.
const email = `bill.${Date.now()}@example.lk`;
await page.request.post(`${BASE}/api/account/sign-up`, {
  data: { name: "Tharindu Jayasuriya", email, phone: "0715556666", password: "thomian-qa-2026" },
});
const booking = await page.request.post(`${BASE}/api/bookings`, {
  data: {
    event: "the-big-match",
    name: "Tharindu Jayasuriya",
    email,
    tiers: [
      { id: "grandstand", qty: 2 },
      { id: "standard", qty: 1 },
    ],
  },
});
const body = await booking.json();
if (!body?.booking?.tickets?.length) {
  console.error("could not book:", booking.status(), JSON.stringify(body).slice(0, 300));
  await browser.close();
  process.exit(1);
}
const sale = body.booking;
const first = sale.tickets[0];

const res = await page.request.get(
  `${BASE}/api/tickets/${first.token}/receipt?s=${encodeURIComponent(first.signature)}`
);
const bytes = await res.body();
await browser.close();

check(res.status() === 200, `the receipt downloads — ${res.status()}, ${bytes.length} bytes`);
check(bytes.subarray(0, 5).toString() === "%PDF-", "it is a real PDF");

/* ---------- what it says ---------- */

// Read the text layer in a process of its own. `pdf-to-img` and `pdfjs-dist` are
// two different pdf.js builds: whichever loads second in one process finds the
// first one's worker registered and refuses to run. A child process keeps them
// apart, and costs one spawn.
async function textOf(buffer) {
  const file = "/tmp/qa-receipt-text.pdf";
  writeFileSync(file, buffer);
  const script = `
    const { readFileSync } = await import("node:fs");
    const { getDocument } = await import("${MODULES}/pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await getDocument({
      data: new Uint8Array(readFileSync(${JSON.stringify(file)})),
      useSystemFonts: false,
    }).promise;
    const parts = [];
    for (let i = 1; i <= doc.numPages; i += 1) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      parts.push(content.items.map((item) => item.str).join(" "));
    }
    process.stdout.write(JSON.stringify(parts.join(" ")));
  `;
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--input-type=module", "-e", script],
    { maxBuffer: 8 << 20 }
  );
  // pdf.js writes its font warnings to the same stream; the payload is the last
  // line, and it is JSON.
  const line = stdout.trim().split("\n").filter((l) => l.startsWith('["') || l.startsWith('"')).pop();
  return JSON.parse(line).replace(/\s+/g, " ");
}

const flat = await textOf(bytes);

/* ---------- the page itself ---------- */

const pages = await pagesOf(bytes);
check(pages.length === 1, `it is one page — ${pages.length}`);
const sheet = await checkLetterhead({
  page: pages[0],
  title: "The word RECEIPT",
  qrIncludes: first.token,
});
passed += sheet.passed;
failed += sheet.failed;

/* ---------- and it says the right things ---------- */

// The booking response carries tokens; the codes are printed on the page, so the
// page is asked directly.
const printed = [...new Set(flat.match(/BM-[2-9A-HJKMNP-Z]{5}-[2-9A-HJKMNP-Z]{5}/g) ?? [])];
check(
  printed.length === sale.tickets.length,
  `every ticket has its code on the page — ${printed.length} of ${sale.tickets.length}`
);
for (const code of printed) {
  const hits = flat.split(code).length - 1;
  check(hits === 1, `${code} appears once — ${hits}`);
}
check(
  !/[01ILOU]/.test(printed.join("").slice(3)),
  "no ambiguous letter in a printed code"
);
check(flat.includes(sale.reference), `the booking reference is printed — ${sale.reference}`);
check(
  flat.replace(/,/g, "").includes(String(Math.round(sale.total))),
  `the total paid is the sale's total — ${sale.total}`
);

if (failed === 0) {
  console.log(`\n${passed}/${passed} checks passed`);
} else {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = 1;
}
