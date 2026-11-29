import { readFile } from "node:fs/promises";
import path from "node:path";
import { rgb, type PDFDocument, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import sharp from "sharp";

/**
 * The sheet both documents are printed on.
 *
 * The invoice and the ticket receipt are different paperwork, but a parent puts
 * them in the same envelope: the same corner block, the same navy table bar, the
 * same footer band, the same type. So the letterhead lives here once, and each
 * document brings only its own contents.
 *
 * The palette is the site's own — navy `#0a1224`, gold `#ffd444`, white — used
 * three times on a page at most: the corner, the bar over a table, the band at
 * the foot. One typeface throughout: Helvetica regular, bold and oblique. A bill
 * is read, not admired.
 */

export const PAGE_W = 595.28;
export const PAGE_H = 841.89;
export const M = 44;

/** The footer band across the foot of every page. */
export const BAND_H = 64;
/** Nothing is drawn under this line — the band owns the bottom of the paper. */
export const FLOOR = BAND_H + 18;

export const NAVY = rgb(0.039, 0.071, 0.141); // #0a1224
export const INK = rgb(0.09, 0.11, 0.16);
export const MUTED = rgb(0.38, 0.43, 0.5);
export const FAINT = rgb(0.55, 0.59, 0.65);
export const LINE = rgb(0.87, 0.885, 0.905);
export const HAIR = rgb(0.93, 0.938, 0.95);
export const SOFT = rgb(0.965, 0.969, 0.976);
export const WHITE = rgb(1, 1, 1);
export const ON_DARK = rgb(0.72, 0.77, 0.86);
export const GOLD = rgb(1, 0.831, 0.267); // #ffd444
export const GREEN = rgb(0.06, 0.47, 0.3);
export const RED = rgb(0.66, 0.16, 0.16);
export const AMBER = rgb(0.6, 0.44, 0.05);

export type Contact = {
  phone?: string;
  email?: string;
  site?: string;
  facebook?: string;
  instagram?: string;
};

export type Loaded = { image: PDFImage; width: number; height: number };

export type Pen = {
  pdf: PDFDocument;
  page: PDFPage;
  y: number;
  regular: PDFFont;
  bold: PDFFont;
  italic: PDFFont;
};

/** Greedy wrap. pdf-lib has no layout engine and this is all the layout needs. */
export function wrap(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const words = String(text ?? "").replace(/\s+/g, " ").trim().split(" ");
  if (!words[0]) return [];
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      line = candidate;
    } else {
      if (line) lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * A local image under public/, normalised to PNG and shrunk to what ink needs.
 *
 * Takes a list and tries each in turn: an admin's uploaded logo whose file has
 * since gone missing must not leave a document with a typed "STC" where the
 * school's crest belongs.
 */
export async function loadImage(
  pdf: PDFDocument,
  files: string | string[],
  maxWidth: number
): Promise<Loaded | null> {
  for (const file of [files].flat()) {
    if (!file || !file.startsWith("/")) continue;
    try {
      const bytes = await readFile(path.join(process.cwd(), "public", file.replace(/^\//, "")));
      const png = await sharp(bytes)
        .resize({ width: maxWidth, height: maxWidth, fit: "inside", withoutEnlargement: true })
        .png()
        .toBuffer();
      const image = await pdf.embedPng(png);
      return { image, width: image.width, height: image.height };
    } catch {
      continue;
    }
  }
  return null;
}

/* ------------------------------------------------------------------ *
 *  Shape
 * ------------------------------------------------------------------ */

/**
 * pdf-lib can fill an SVG path, so the dark corner block and the table bar are
 * drawn rather than assembled out of overlapping rectangles that show their
 * seams on a laser print.
 *
 * `drawSvgPath` flips the y axis, so paths are written in "page coordinates with
 * y counted down from the top edge" and this one place translates back.
 */
export function svgPath(
  page: PDFPage,
  d: string,
  options: {
    color?: ReturnType<typeof rgb>;
    borderColor?: ReturnType<typeof rgb>;
    borderWidth?: number;
  } = {}
): void {
  page.drawSvgPath(d, { x: 0, y: PAGE_H, ...options });
}

/** A rectangle with all four corners rounded, positioned from its bottom edge. */
export function roundRect(
  page: PDFPage,
  box: { x: number; y: number; w: number; h: number; r: number },
  options: {
    color?: ReturnType<typeof rgb>;
    borderColor?: ReturnType<typeof rgb>;
    borderWidth?: number;
  } = {}
): void {
  const { x, w, h, r } = box;
  const top = PAGE_H - box.y - h;
  const d = [
    `M ${x + r} ${top}`,
    `H ${x + w - r}`,
    `A ${r} ${r} 0 0 1 ${x + w} ${top + r}`,
    `V ${top + h - r}`,
    `A ${r} ${r} 0 0 1 ${x + w - r} ${top + h}`,
    `H ${x + r}`,
    `A ${r} ${r} 0 0 1 ${x} ${top + h - r}`,
    `V ${top + r}`,
    `A ${r} ${r} 0 0 1 ${x + r} ${top}`,
    "Z",
  ].join(" ");
  svgPath(page, d, options);
}

/** A hairline between two x positions — the only line work inside the body. */
export function hairline(
  page: PDFPage,
  y: number,
  x: number,
  width: number,
  color: ReturnType<typeof rgb> = LINE,
  thickness = 0.7
): void {
  page.drawLine({ start: { x, y }, end: { x: x + width, y }, thickness, color });
}

/* ------------------------------------------------------------------ *
 *  Type
 * ------------------------------------------------------------------ */

/**
 * Letter-spaced uppercase, the way a printed form labels a field.
 *
 * pdf-lib has no character-spacing option, so a label is drawn a character at a
 * time. Labels are short and there are a dozen on a page: the cost is nothing
 * next to the difference it makes.
 */
export function tracked(
  page: PDFPage,
  font: PDFFont,
  value: string,
  x: number,
  y: number,
  color = MUTED,
  size = 6.6,
  spacing = 0.85
): void {
  const text = String(value ?? "").toUpperCase();
  let cx = x;
  for (const ch of text) {
    page.drawText(ch, { x: cx, y, size, font, color });
    cx += font.widthOfTextAtSize(ch, size) + spacing;
  }
}

export function trackedWidth(font: PDFFont, value: string, size = 6.6, spacing = 0.85): number {
  const text = String(value ?? "").toUpperCase();
  let w = 0;
  for (const ch of text) w += font.widthOfTextAtSize(ch, size) + spacing;
  return Math.max(0, w - spacing);
}

export function label(
  pen: Pen,
  value: string,
  x: number,
  y: number,
  color = MUTED,
  size = 6.6,
  spacing = 0.85
): void {
  tracked(pen.page, pen.bold, value, x, y, color, size, spacing);
}

export function labelWidth(font: PDFFont, value: string, size = 6.6, spacing = 0.85): number {
  return trackedWidth(font, value, size, spacing);
}

export function text(
  pen: Pen,
  value: string,
  x: number,
  y: number,
  size: number,
  font: PDFFont = pen.regular,
  color = INK
): void {
  pen.page.drawText(String(value ?? ""), { x, y, size, font, color });
}

export function right(
  pen: Pen,
  value: string,
  xRight: number,
  y: number,
  size: number,
  font: PDFFont = pen.regular,
  color = INK
): void {
  const s = String(value ?? "");
  pen.page.drawText(s, { x: xRight - font.widthOfTextAtSize(s, size), y, size, font, color });
}

/* ------------------------------------------------------------------ *
 *  The frame
 * ------------------------------------------------------------------ */

/** The dark corner: square at the page's edge, rounded where it meets the page. */
function cornerBlock(page: PDFPage, width: number, height: number): number {
  const x0 = PAGE_W - width;
  const d = [
    `M ${x0} 0`,
    `H ${PAGE_W}`,
    `V ${height}`,
    `H ${x0 + 34}`,
    `A 34 34 0 0 1 ${x0} ${height - 34}`,
    "Z",
  ].join(" ");
  svgPath(page, d, { color: NAVY });
  // A gold hairline along the shape's own bottom edge: the accent, once.
  svgPath(page, `M ${x0 + 34} ${height} H ${PAGE_W}`, { borderColor: GOLD, borderWidth: 1.4 });
  return x0;
}

/** The crest, the shop's name, the college and the motto, on the navy block. */
function cornerContent(pen: Pen, logo: Loaded | null): void {
  const x0 = PAGE_W - 262;
  const discCx = x0 + 36;
  const discCy = PAGE_H - 52;
  const discR = 25;

  pen.page.drawCircle({ x: discCx, y: discCy, size: discR, color: WHITE });
  if (logo) {
    const box = 45;
    const scale = Math.min(box / logo.width, box / logo.height);
    const w = logo.width * scale;
    const h = logo.height * scale;
    pen.page.drawImage(logo.image, {
      x: discCx - w / 2,
      y: discCy - h / 2,
      width: w,
      height: h,
    });
  } else {
    // A crest that will not embed must not cost the page its identity.
    const word = "STC";
    pen.page.drawText(word, {
      x: discCx - pen.bold.widthOfTextAtSize(word, 9) / 2,
      y: discCy - 3.2,
      size: 9,
      font: pen.bold,
      color: NAVY,
    });
  }

  const tx = x0 + 74;
  text(pen, "THE THOMIAN STORE", tx, PAGE_H - 44, 11.5, pen.bold, WHITE);
  text(pen, "St. Thomas' College, Matale", tx, PAGE_H - 57, 7.6, pen.regular, GOLD);
  text(pen, "Animo et Fide · Est. 1873", tx, PAGE_H - 69, 6.8, pen.regular, ON_DARK);
}

/**
 * The first page's head: the corner block, the document's name set large in
 * navy, and a short gold rule under it.
 */
export function letterhead(pen: Pen, options: { title: string; logo: Loaded | null }): void {
  cornerBlock(pen.page, 262, 104);
  cornerContent(pen, options.logo);

  pen.page.drawText(options.title, {
    x: M,
    y: PAGE_H - 96,
    size: 40,
    font: pen.bold,
    color: NAVY,
  });
  pen.page.drawRectangle({ x: M, y: PAGE_H - 112, width: 34, height: 2.6, color: GOLD });

  pen.y = PAGE_H - 150;
}

/** A continuation page says only what it has to: this is still the same bill. */
export function continuationStrip(
  pen: Pen,
  options: { word: string; reference: string }
): void {
  pen.page.drawRectangle({ x: 0, y: PAGE_H - 30, width: PAGE_W, height: 30, color: NAVY });
  pen.page.drawRectangle({ x: 0, y: PAGE_H - 31.6, width: PAGE_W, height: 1.6, color: GOLD });
  label(pen, options.word, M, PAGE_H - 19, GOLD, 7.2, 1.7);
  text(pen, options.reference, M + 52, PAGE_H - 19, 8.2, pen.bold, WHITE);
  right(pen, "continued", PAGE_W - M, PAGE_H - 19, 7.4, pen.regular, ON_DARK);
  pen.y = PAGE_H - 63;
}

/**
 * The band at the foot of every page.
 *
 * It carries the contact line and the words "Automated receipt.", and it is the
 * last thing on the paper: the page number lives inside it rather than under it,
 * so nothing can be clipped by a printer's margin.
 */
export function footerBand(
  page: PDFPage,
  fonts: { regular: PDFFont; bold: PDFFont },
  options: { reference: string; index: number; total: number; contact: Contact }
): void {
  const { regular, bold } = fonts;
  page.drawRectangle({ x: 0, y: 0, width: PAGE_W, height: BAND_H, color: NAVY });
  page.drawRectangle({ x: 0, y: BAND_H - 1.6, width: PAGE_W, height: 1.6, color: GOLD });

  /**
   * One line of black type just above the band, and nothing else.
   *
   * It sits on the paper, not in the band, because the band is a solid block and
   * black type would disappear into it.
   */
  const note = "Automated receipt.";
  page.drawText(note, {
    x: PAGE_W / 2 - regular.widthOfTextAtSize(note, 7.6) / 2,
    y: BAND_H + 8,
    size: 7.6,
    font: regular,
    color: INK,
  });

  // The contact line: one row, centred, gold dots between the facts.
  const items = [
    options.contact.phone,
    options.contact.email,
    options.contact.site,
    options.contact.facebook,
    options.contact.instagram,
  ]
    .map((v) => (v ?? "").trim())
    .filter(Boolean);
  if (items.length) {
    const size = 7.2;
    const gap = 11;
    const dotGap = 4;
    const widths = items.map((v) => regular.widthOfTextAtSize(v, size));
    const totalWidth =
      widths.reduce((a, b) => a + b, 0) + gap * 2 * (items.length - 1) + 1.6 * (items.length - 1);
    let x = Math.max(M, (PAGE_W - totalWidth) / 2);
    items.forEach((value, i) => {
      page.drawText(value, { x, y: 35, size, font: regular, color: WHITE });
      x += widths[i];
      if (i < items.length - 1) {
        x += gap;
        page.drawCircle({ x: x + 0.8, y: 37.6, size: 1.6, color: GOLD });
        x += 1.6 + dotGap + gap - dotGap;
      }
    });
  }

  const foot = options.reference;
  page.drawText(foot, { x: M, y: 13, size: 6.4, font: bold, color: rgb(0.58, 0.64, 0.74) });
  const pages = `Page ${options.index} of ${options.total}`;
  page.drawText(pages, {
    x: PAGE_W - M - regular.widthOfTextAtSize(pages, 6.4),
    y: 13,
    size: 6.4,
    font: regular,
    color: rgb(0.58, 0.64, 0.74),
  });
}

/**
 * The gold rule that stands in for a signature: a short line above the QR.
 * Shared so both documents put their code in the same place on the page.
 */
export function qrBlock(
  page: PDFPage,
  bold: PDFFont,
  options: { image: PDFImage; caption: string; size?: number }
): { top: number; bottom: number; left: number } {
  const size = options.size ?? 84;
  const x = PAGE_W - M - size;
  const y = FLOOR + 34;
  page.drawImage(options.image, { x, y, width: size, height: size });
  page.drawRectangle({
    x: x - 3,
    y: y - 3,
    width: size + 6,
    height: size + 6,
    borderColor: LINE,
    borderWidth: 0.7,
  });
  const caption = options.caption.toUpperCase();
  let cx = x + size / 2 - trackedWidth(bold, caption, 6.4, 0.7) / 2;
  for (const ch of caption) {
    page.drawText(ch, { x: cx, y: y + size + 9, size: 6.4, font: bold, color: MUTED });
    cx += bold.widthOfTextAtSize(ch, 6.4) + 0.7;
  }
  page.drawRectangle({ x: x + 18, y: y + size + 22, width: size - 36, height: 1.2, color: GOLD });
  return { top: y + size, bottom: y, left: x };
}
