/**
 * A ticket design whose white square is on a slant.
 *
 * The office noticed it themselves: their artwork puts the code block at a few
 * degrees, and the app used to paste an upright QR into it — white wedges at two
 * corners, ink over the artwork at the other two. The rule now is that the code
 * is turned to match the square.
 *
 * This uploads a genuinely tilted design through the admin form, buys a ticket
 * and reads the QR back off the rendered artwork:
 *
 *   1. the design is accepted, and the admin list reports the angle it found
 *   2. a real ticket comes back and the QR still decodes
 *   3. the decoded code is turned by the same angle as the square
 *   4. the code sits in the middle of the square
 *   5. no black module is painted outside the tilted square
 *
 *   QA_MODULES=/tmp/qaenv/node_modules QA_LIBS=/tmp/al/lib node qa/ticket-tilt.mjs
 */
import fs from "node:fs";
import sharp from "sharp";
// @ts-ignore — jsqr lives in the QA harness, not in the app's package.json
import jsQR from "jsqr";
import { open, signUpCustomer } from "./browser.mjs";

const BASE = process.env.BASE ?? "http://127.0.0.1:3000";
const OUT = "/tmp/qa-tilt";
fs.mkdirSync(OUT, { recursive: true });

const DESIGN = { width: 1440, height: 900 };
const SIDE = 330;
const CX = 1040;
const CY = 430;
const TILT = 8; // degrees, clockwise on screen

const results = [];
const check = (label, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}`);
};

/** Artwork with the square turned by `TILT`, and nothing else white in it. */
async function tiltedDesign(name) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${DESIGN.width}" height="${DESIGN.height}">
    <rect width="${DESIGN.width}" height="${DESIGN.height}" fill="#0b1b33"/>
    <rect x="0" y="0" width="${DESIGN.width}" height="10" fill="#d4af37"/>
    <text x="80" y="200" font-family="serif" font-size="92" fill="#d4af37">THE BIG MATCH</text>
    <text x="80" y="268" font-family="sans-serif" font-size="34" fill="#c9d4e6">St. Thomas' College · Matale</text>
    <text x="80" y="720" font-family="sans-serif" font-size="26" fill="#8fa3c0">Saturday, 9 January 2027 · 3.30 p.m.</text>
    <g transform="translate(${CX} ${CY}) rotate(${TILT})">
      <rect x="${-SIDE / 2}" y="${-SIDE / 2}" width="${SIDE}" height="${SIDE}" fill="#ffffff"/>
    </g>
  </svg>`;
  const file = `${OUT}/${name}.png`;
  await sharp(Buffer.from(svg)).png().toFile(file);
  return file;
}

async function decode(buffer) {
  const raw = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const found = jsQR(new Uint8ClampedArray(raw.data), raw.info.width, raw.info.height);
  if (!found) return null;
  const loc = found.location;
  return {
    data: found.data,
    corners: [
      loc.topLeftCorner,
      loc.topRightCorner,
      loc.bottomRightCorner,
      loc.bottomLeftCorner,
    ],
  };
}

const file = await tiltedDesign("tilted-square");
const stamp = Date.now() % 1000000;
const slug = `qa-tilt-${stamp}`;

const { browser, page, errors } = await open({ width: 1440, height: 1200 });
await signUpCustomer(page, "ticket-tilt");

await page.goto(`${BASE}/admin`, { waitUntil: "domcontentloaded" });
await page.fill('input[type="password"]', "thomian2026");
await page.locator('form:has(input[type="password"]) button[type="submit"]').click();
await page.waitForTimeout(2500);

/* ---------- 1. the upload is accepted, and says which angle it measured ---------- */
await page.goto(`${BASE}/admin/templates`, { waitUntil: "networkidle" });
await page.fill('input[name="name"]', `QA tilted ${TILT}°`);
await page.fill('input[name="slug"]', slug);
await page.selectOption('select[name="event"]', "the-big-match").catch(() => {});
await page.locator('input[type="file"]').setInputFiles(file);
await page.locator('form:has(input[name="design"]) button[type="submit"]').click();
await page.waitForTimeout(4000);
const afterUpload = page.url().replace(BASE, "");
check("a tilted square is accepted", afterUpload.includes("ok="), decodeURIComponent(afterUpload));

await page.goto(`${BASE}/admin/templates`, { waitUntil: "networkidle" });
const listText = (await page.locator("body").innerText()).replace(/\s+/g, " ");
const reported = listText.match(/QR \d+px · (\d+)°/)?.[1];
check(
  "the admin list reports the angle it found",
  Boolean(reported) && Math.abs(Number(reported) - TILT) <= 1,
  reported ? `${reported}°` : "no angle in the list"
);

/* ---------- 2. a real ticket, and the code in it ---------- */
const booked = await page.request.post(`${BASE}/api/bookings`, {
  data: {
    event: "the-big-match",
    name: "Tilt Check",
    email: "tilt@example.com",
    tiers: [{ id: "pavilion", qty: 1 }],
  },
});
const booking = (await booked.json()).booking;
check("a ticket can be bought on the tilted design", Boolean(booking?.token), booking?.reference ?? "");

const image = await (await page.request.get(`${BASE}/api/tickets/${booking.token}/image?s=${booking.signature}`)).body();
fs.writeFileSync(`${OUT}/ticket.png`, image);

const read = await decode(image);
check("the QR still decodes on a tilted square", Boolean(read), read?.data ?? "no decode");

if (read) {
  const [tl, tr] = read.corners;
  const qrAngle = (Math.atan2(tr.y - tl.y, tr.x - tl.x) * 180) / Math.PI;
  check(
    "the code is turned by the square's angle",
    Math.abs(qrAngle - TILT) <= 1.5,
    `${qrAngle.toFixed(1)}° against a ${TILT}° square`
  );

  const cx = read.corners.reduce((n, p) => n + p.x, 0) / 4;
  const cy = read.corners.reduce((n, p) => n + p.y, 0) / 4;
  check(
    "the code sits in the middle of the square",
    Math.abs(cx - CX) <= 8 && Math.abs(cy - CY) <= 8,
    `centre ${cx.toFixed(1)},${cy.toFixed(1)} vs ${CX},${CY}`
  );

  /* ---------- 5. no ink outside the tilted square ---------- */
  const rad = (TILT * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const half = SIDE / 2;
  // Corners of the square as the design drew them.
  const corners = [
    [-half, -half],
    [half, -half],
    [half, half],
    [-half, half],
  ].map(([x, y]) => ({ x: CX + x * cos - y * sin, y: CY + x * sin + y * cos }));

  const { data, info } = await sharp(image).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const minX = Math.max(0, Math.floor(Math.min(...corners.map((p) => p.x))));
  const maxX = Math.min(info.width - 1, Math.ceil(Math.max(...corners.map((p) => p.x))));
  const minY = Math.max(0, Math.floor(Math.min(...corners.map((p) => p.y))));
  const maxY = Math.min(info.height - 1, Math.ceil(Math.max(...corners.map((p) => p.y))));

  /** Inside the square, in its own rotated frame, with a pixel of slack. */
  const inside = (x, y) => {
    const dx = x - CX;
    const dy = y - CY;
    const u = dx * cos + dy * sin;
    const v = -dx * sin + dy * cos;
    return Math.abs(u) <= half + 1 && Math.abs(v) <= half + 1;
  };

  let ink = 0;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (inside(x, y)) continue;
      const i = (y * info.width + x) * 3;
      if (data[i] < 40 && data[i + 1] < 40 && data[i + 2] < 40) ink++;
    }
  }
  check("no module is painted outside the tilted square", ink === 0, `${ink} px outside`);
}

await page.screenshot({ path: `${OUT}/templates.png`, fullPage: true, caret: "initial" });

/* ---------- put the shelf back: the tilted design must not govern later runs ---------- */
await page.goto(`${BASE}/admin/templates`, { waitUntil: "networkidle" });
const card = page.locator("li", { hasText: `QA tilted ${TILT}°` }).first();
if (await card.count()) {
  await card.locator('button:has-text("Delete")').click().catch(() => {});
  await page.waitForTimeout(1500);
}
const gone = !(await page.locator("body").innerText()).includes(`QA tilted ${TILT}°`);
check("the test design is removed again", gone);

console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
console.log("browser errors:", errors.length ? errors : "none");
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
