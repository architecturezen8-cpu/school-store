/**
 * The letterhead contract, checked on a rasterised page.
 *
 * Both PDFs — the shop's invoice and the ticket receipt — are printed on the
 * same paper: navy corner block, gold rule under the title, a navy bar over the
 * table, a QR where a signature would go, a navy band at the very foot with
 * "Automated receipt." in black just above it. This module asks those questions
 * of the pixels so either document can be checked without trusting the code that
 * drew it.
 *
 * A QA helper, not part of the app. Needs `sharp` and `jsqr` in QA_MODULES.
 */
import { createRequire } from "node:module";

const MODULES = process.env.QA_MODULES ?? "/tmp/qaenv/node_modules";
const require_ = createRequire(MODULES + "/");
const sharp = require_("sharp");
const jsQR = require_("jsqr");

export async function checkLetterhead({ page: png, title, qrIncludes }) {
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

  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  const W = info.width;
  const H = info.height;
  const at = (x, y) => {
    const i = (Math.round(y) * W + Math.round(x)) * info.channels;
    return { r: data[i], g: data[i + 1], b: data[i + 2] };
  };
  const dark = (p, limit = 90) => p.r < limit && p.g < limit && p.b < limit;
  const white = (p) => p.r > 244 && p.g > 244 && p.b > 244;
  const gold = (p) => p.r > 200 && p.g > 160 && p.b < 140;
  const pxPerPt = H / 841.89;
  const fromTop = (pt) => Math.round(pt * pxPerPt);
  const fromLeft = (pt) => Math.round(pt * pxPerPt);

  check(Math.abs(W / H - 595.28 / 841.89) < 0.01, `A4 portrait — ${W}×${H}`);

  /* the dark corner, and the title on paper */
  check(dark(at(W - 40, 40)), "the navy corner block sits at the top right");
  check(white(at(60, 40)), "the top left is paper, so the title can breathe");
  const shapeLeft = fromLeft(333);
  check(
    dark(at(shapeLeft + 80, 30)) && white(at(shapeLeft - 80, 30)),
    "the block starts where the title ends"
  );

  let inkInTitle = 0;
  for (let x = fromLeft(44); x < fromLeft(300); x += 2) {
    for (let y = fromTop(55); y < fromTop(100); y += 2) if (dark(at(x, y), 120)) inkInTitle += 1;
  }
  check(inkInTitle > 400, `${title} is set large — ${inkInTitle} ink samples`);

  let goldSamples = 0;
  for (let x = fromLeft(44); x < fromLeft(84); x += 1) {
    for (let y = fromTop(108); y < fromTop(116); y += 1) if (gold(at(x, y))) goldSamples += 1;
  }
  check(goldSamples > 40, `the gold rule under the title is printed — ${goldSamples} px`);

  /* the table bar, found rather than assumed — its height moves with the address */
  let barY = null;
  for (let y = fromTop(170); y < fromTop(460); y += 2) {
    let run = 0;
    for (let x = fromLeft(60); x < fromLeft(535); x += 6) if (dark(at(x, y))) run += 1;
    if (run > 74) {
      barY = y;
      break;
    }
  }
  check(
    barY !== null,
    `the navy table bar spans the page — ${barY === null ? "missing" : Math.round(barY / pxPerPt) + "pt"}`
  );

  /* the QR, where a signature used to be */
  const qrBox = {
    left: Math.round(W * 0.6),
    top: Math.round(H * 0.62),
    width: Math.round(W * 0.4),
    height: Math.round(H * 0.26),
  };
  const qrCrop = await sharp(png).extract(qrBox).raw().toBuffer({ resolveWithObject: true });
  const decoded = jsQR(new Uint8ClampedArray(qrCrop.data), qrCrop.info.width, qrCrop.info.height);
  check(Boolean(decoded), "a QR decodes from the bottom right of the page");
  if (decoded) {
    check(
      decoded.data.includes(qrIncludes),
      `the code points at this document — ${decoded.data.replace(/^https?:\/\//, "").slice(0, 60)}`
    );
  }

  /* the band at the foot, and nothing under it */
  const bandPx = fromTop(64);
  let bandRun = 0;
  for (let x = 2; x < W - 2; x += 4) if (dark(at(x, H - 4))) bandRun += 1;
  check(
    bandRun > (W / 4) * 0.95,
    `the footer band runs edge to edge — ${bandRun}/${Math.floor((W - 4) / 4)}`
  );
  check(dark(at(W / 2, H - bandPx + 6)), "the band is deep enough to hold the contact line");

  let noteInk = 0;
  for (let x = Math.round(W / 2 - 70 * pxPerPt); x < Math.round(W / 2 + 70 * pxPerPt); x += 1) {
    for (let y = H - Math.round(78 * pxPerPt); y < H - bandPx - 2; y += 1) {
      if (dark(at(x, y), 120)) noteInk += 1;
    }
  }
  check(noteInk > 40, `the note above the band is black type — ${noteInk} px`);
  check(white(at(fromLeft(30), H - bandPx - 8)), "the paper either side of it stays clean");

  check(
    dark(at(W - 4, H - 2)) && dark(at(4, H - 2)),
    "the band reaches both bottom corners — nothing is printed below it"
  );

  let contactInk = 0;
  for (let x = fromLeft(44); x < fromLeft(551); x += 1) {
    for (let y = H - bandPx; y < H - 4; y += 1) {
      const p = at(x, y);
      if (p.r > 190 && p.g > 190 && p.b > 190) contactInk += 1;
    }
  }
  check(contactInk > 500, `the contact line is printed in white — ${contactInk} px`);

  return { passed, failed };
}

/** Rasterises every page of a PDF. Needs `pdf-to-img` in QA_MODULES. */
export async function pagesOf(bytes, { scale = 2, max = 3 } = {}) {
  const { pdf } = await import(`${MODULES}/pdf-to-img/dist/index.js`);
  const doc = await pdf(bytes, { scale });
  const pages = [];
  for await (const page of doc) {
    pages.push(page);
    if (pages.length >= max) break;
  }
  return pages;
}
