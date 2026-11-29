import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  PDFDocument,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from "pdf-lib";
import QRCode from "qrcode";
import sharp from "sharp";
import { PAYMENT_LABEL, STATUS_LABEL, paidViaPhrase, type Order, type OrderEvent } from "./shared";
import { orderUrl } from "./sign";

/**
 * The invoice — a letterhead that happens to carry a bill.
 *
 * The page is built to one layout: a name in the corner, the buyer on the left,
 * the numbers on the right, a navy band over the item table, the money under the
 * last row, terms and payment on the left, a QR where a signature would go, and a
 * navy footer band carrying the shop's phone, email and pages. Nothing below that
 * band: a school prints this on A4 and hands it to a bursar, and anything that
 * falls under the band lands in a photocopier's dead margin.
 *
 * The palette is the site's own — navy `#0a1224`, gold `#ffd444`, white — and it
 * is used the way a printer would use it: one dark shape at the top, one dark bar
 * over the table, one dark band at the foot. Everything between is text on white.
 *
 * One typeface throughout: Helvetica regular, bold and oblique. No display face,
 * no script; a bill is read, not admired.
 */

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const M = 44;

/** The footer band, and the rounded tab that rises out of it. */
const BAND_H = 64;
const TAB_W = 318;
const TAB_H = 24;
const TAB_LIFT = 15;
/** Nothing is drawn under this line — the band owns the bottom of the paper. */
const FLOOR = BAND_H + TAB_LIFT + 8;

const NAVY = rgb(0.039, 0.071, 0.141); // #0a1224
const INK = rgb(0.09, 0.11, 0.16);
const MUTED = rgb(0.38, 0.43, 0.5);
const FAINT = rgb(0.55, 0.59, 0.65);
const LINE = rgb(0.87, 0.885, 0.905);
const HAIR = rgb(0.93, 0.938, 0.95);
const WHITE = rgb(1, 1, 1);
const ON_DARK = rgb(0.72, 0.77, 0.86);
const GOLD = rgb(1, 0.831, 0.267); // #ffd444
const GREEN = rgb(0.06, 0.47, 0.3);
const RED = rgb(0.66, 0.16, 0.16);
const AMBER = rgb(0.6, 0.44, 0.05);

const money = (n: number) => `LKR ${Math.round(n).toLocaleString("en-US")}`;

function longDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
}

/** Greedy wrap. pdf-lib has no layout engine and this is all the layout needs. */
function wrap(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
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

type Loaded = { image: PDFImage; width: number; height: number };

/**
 * A local image under public/, normalised to PNG and shrunk to what ink needs.
 *
 * Takes a list and tries each in turn: an admin's uploaded logo whose file has
 * since gone missing must not leave the invoice with a typed "STC" where the
 * school's crest belongs.
 */
async function loadImage(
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

type Ctx = {
  pdf: PDFDocument;
  page: PDFPage;
  y: number;
  regular: PDFFont;
  bold: PDFFont;
  italic: PDFFont;
};

/* ------------------------------------------------------------------ *
 *  Shape and type
 * ------------------------------------------------------------------ */

/** A hairline between two x positions — the only line work inside the body. */
function hairline(
  page: PDFPage,
  y: number,
  x: number,
  width: number,
  color: ReturnType<typeof rgb> = LINE,
  thickness = 0.7
): void {
  page.drawLine({ start: { x, y }, end: { x: x + width, y }, thickness, color });
}

/**
 * An SF Symbols-free set of primitives: pdf-lib can fill an SVG path, so the
 * dark header shape and the footer tab are drawn rather than assembled out of
 * overlapping rectangles that show their seams on a laser print.
 *
 * `drawSvgPath` flips the y axis, so paths are written in "page coordinates with
 * y counted down from the top edge" and this one place translates back.
 */
function svgPath(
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
function roundRect(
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

/**
 * Letter-spaced uppercase, the way a printed form labels a field.
 *
 * pdf-lib has no character-spacing option, so a label is drawn a character at a
 * time. Labels are short and there are a dozen on the page: the cost is nothing
 * next to the difference it makes.
 */
function tracked(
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

function trackedWidth(font: PDFFont, value: string, size = 6.6, spacing = 0.85): number {
  const text = String(value ?? "").toUpperCase();
  let w = 0;
  for (const ch of text) w += font.widthOfTextAtSize(ch, size) + spacing;
  return Math.max(0, w - spacing);
}

function label(
  ctx: Ctx,
  value: string,
  x: number,
  y: number,
  color = MUTED,
  size = 6.6,
  spacing = 0.85
): void {
  tracked(ctx.page, ctx.bold, value, x, y, color, size, spacing);
}

function labelWidth(font: PDFFont, value: string, size = 6.6, spacing = 0.85): number {
  return trackedWidth(font, value, size, spacing);
}

function text(
  ctx: Ctx,
  value: string,
  x: number,
  y: number,
  size: number,
  font: PDFFont = ctx.regular,
  color = INK
): void {
  ctx.page.drawText(String(value ?? ""), { x, y, size, font, color });
}

function right(
  ctx: Ctx,
  value: string,
  xRight: number,
  y: number,
  size: number,
  font: PDFFont = ctx.regular,
  color = INK
): void {
  const s = String(value ?? "");
  ctx.page.drawText(s, { x: xRight - font.widthOfTextAtSize(s, size), y, size, font, color });
}

/* ------------------------------------------------------------------ *
 *  The frame
 * ------------------------------------------------------------------ */

/** The dark corner: square at the page's edge, rounded where it meets the page. */
function headerShape(page: PDFPage, width: number, height: number): number {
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
  // A gold hairline along the shape's own rounded edge: the accent, once.
  svgPath(page, `M ${x0 + 34} ${height} H ${PAGE_W}`, { borderColor: GOLD, borderWidth: 1.4 });
  return x0;
}

function header(ctx: Ctx, order: Order, logo: Loaded | null, first: boolean): void {
  if (!first) {
    // A continuation page says only what it has to: this is still the same bill.
    ctx.page.drawRectangle({ x: 0, y: PAGE_H - 30, width: PAGE_W, height: 30, color: NAVY });
    ctx.page.drawRectangle({ x: 0, y: PAGE_H - 31.6, width: PAGE_W, height: 1.6, color: GOLD });
    label(ctx, "Invoice", M, PAGE_H - 19, GOLD, 7.2, 1.7);
    text(ctx, order.reference, M + 52, PAGE_H - 19, 8.2, ctx.bold, WHITE);
    right(ctx, "continued", PAGE_W - M, PAGE_H - 19, 7.4, ctx.regular, ON_DARK);
    ctx.y = PAGE_H - 63;
    return;
  }

  const x0 = headerShape(ctx.page, 262, 104);

  // The crest sits in a white disc so the mark reads on navy.
  const discCx = x0 + 36;
  const discCy = PAGE_H - 52;
  const discR = 25;
  ctx.page.drawCircle({ x: discCx, y: discCy, size: discR, color: WHITE });
  if (logo) {
    const box = 45;
    const scale = Math.min(box / logo.width, box / logo.height);
    const w = logo.width * scale;
    const h = logo.height * scale;
    ctx.page.drawImage(logo.image, {
      x: discCx - w / 2,
      y: discCy - h / 2,
      width: w,
      height: h,
    });
  } else {
    // A crest that will not embed must not cost the page its identity.
    const word = "STC";
    ctx.page.drawText(word, {
      x: discCx - ctx.bold.widthOfTextAtSize(word, 9) / 2,
      y: discCy - 3.2,
      size: 9,
      font: ctx.bold,
      color: NAVY,
    });
  }

  const tx = x0 + 74;
  text(ctx, "THE THOMIAN STORE", tx, PAGE_H - 44, 11.5, ctx.bold, WHITE);
  text(ctx, "St. Thomas' College, Matale", tx, PAGE_H - 57, 7.6, ctx.regular, GOLD);
  text(ctx, "Animo et Fide · Est. 1873", tx, PAGE_H - 69, 6.8, ctx.regular, ON_DARK);

  ctx.page.drawText("INVOICE", { x: M, y: PAGE_H - 96, size: 40, font: ctx.bold, color: NAVY });
  // A short gold rule under the title, the same width as the crest above it.
  ctx.page.drawRectangle({ x: M, y: PAGE_H - 112, width: 34, height: 2.6, color: GOLD });

  ctx.y = PAGE_H - 150;
}

type Contact = {
  phone?: string;
  email?: string;
  site?: string;
  facebook?: string;
  instagram?: string;
};

/**
 * The band at the foot of every page.
 *
 * It carries the contact line and the note that this is a machine-made document,
 * and it is the last thing on the paper: the page number lives inside it rather
 * than under it, so nothing can be clipped by a printer's margin.
 */
function footer(
  order: Order,
  page: PDFPage,
  fonts: { regular: PDFFont; bold: PDFFont },
  index: number,
  total: number,
  contact: Contact
): void {
  const { regular, bold } = fonts;
  page.drawRectangle({ x: 0, y: 0, width: PAGE_W, height: BAND_H, color: NAVY });
  page.drawRectangle({ x: 0, y: BAND_H - 1.6, width: PAGE_W, height: 1.6, color: GOLD });

  // The tab: a rounded gold edge with the navy fill, lifted out of the band.
  const tabX = (PAGE_W - TAB_W) / 2;
  const tabY = BAND_H - 1;
  roundRect(
    page,
    { x: tabX - 1, y: tabY, w: TAB_W + 2, h: TAB_H + TAB_LIFT + 1, r: 13 },
    { color: GOLD }
  );
  roundRect(
    page,
    { x: tabX, y: tabY, w: TAB_W, h: TAB_H + TAB_LIFT - 1, r: 12 },
    { color: NAVY }
  );
  const note = "COMPUTER GENERATED INVOICE — NO SIGNATURE REQUIRED";
  tracked(
    page,
    bold,
    note,
    PAGE_W / 2 - trackedWidth(bold, note, 6.4, 1.1) / 2,
    BAND_H + 5.5,
    GOLD,
    6.4,
    1.1
  );

  // The contact line: one row, centred, gold dots between the facts.
  const items = [contact.phone, contact.email, contact.site, contact.facebook, contact.instagram]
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

  const foot = `Invoice ${order.reference}`;
  page.drawText(foot, { x: M, y: 13, size: 6.4, font: bold, color: rgb(0.58, 0.64, 0.74) });
  const pages = `Page ${index} of ${total}`;
  page.drawText(pages, {
    x: PAGE_W - M - regular.widthOfTextAtSize(pages, 6.4),
    y: 13,
    size: 6.4,
    font: regular,
    color: rgb(0.58, 0.64, 0.74),
  });
}

/* ------------------------------------------------------------------ *
 *  The document
 * ------------------------------------------------------------------ */

export type InvoiceOptions = {
  /** Paths under public/, tried in order — e.g. the upload, then the crest. */
  logoFile?: string | string[];
  /**
   * The account the buyer was told to pay into, as it stood when the invoice was
   * drawn. Passed in rather than re-read here: an invoice for January must not
   * print the account the office opened in June.
   */
  bank?: {
    name: string;
    branch: string;
    accountName: string;
    accountNumber: string;
  };
  /** Phone, email, site and pages printed in the footer band. */
  contact?: Contact;
  /** Unused by the layout, kept for callers that already have it to hand. */
  timeline?: OrderEvent[];
};

export async function buildOrderInvoice(order: Order, options: InvoiceOptions = {}): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const italic = await pdf.embedFont(StandardFonts.HelveticaOblique);

  pdf.setTitle(`Invoice ${order.reference} — St. Thomas' College Matale`);
  pdf.setAuthor("The Thomian Store");
  pdf.setSubject(`Order ${order.reference}, ${money(order.total)}`);
  pdf.setCreator("The Thomian Store");

  const page = pdf.addPage([PAGE_W, PAGE_H]);
  const ctx: Ctx = { pdf, page, y: PAGE_H - M, regular, bold, italic };

  const logo = options.logoFile ? await loadImage(pdf, options.logoFile, 320) : null;
  const pickup = order.fulfilment === "pickup";
  const paid = ["paid", "packed", "ready", "shipped", "delivered", "collected"].includes(order.status);
  const cancelled = order.status === "cancelled";
  const left = M;
  const rightEdge = PAGE_W - M;

  header(ctx, order, logo, true);

  /* ---------- who it is for, and the four facts about it ---------- */

  label(ctx, "Invoice to", left, ctx.y, NAVY, 7, 1.1);
  let whoY = ctx.y - 17;
  text(ctx, order.name || "Customer", left, whoY, 10.5, bold, INK);
  whoY -= 13.5;
  for (const line of [
    order.email,
    order.phone,
    pickup ? "Collecting at the school shop" : order.addressLine,
    pickup ? "" : [order.city, order.district, order.postal].filter(Boolean).join(", "),
  ]) {
    if (!line) continue;
    for (const wrapped of wrap(line, regular, 8.4, 230)) {
      text(ctx, wrapped, left, whoY, 8.4, regular, MUTED);
      whoY -= 11.5;
    }
  }

  const statusColour = cancelled ? RED : paid ? GREEN : AMBER;
  const metaLabelX = PAGE_W - M - 178;
  let metaY = ctx.y;
  const metaRow = (key: string, value: string, colour = INK, strong = true) => {
    text(ctx, key, metaLabelX, metaY, 7.8, regular, MUTED);
    right(ctx, value, rightEdge, metaY, 8.8, strong ? bold : regular, colour);
    metaY -= 15.5;
  };
  metaRow("Invoice no.", order.reference);
  metaRow("Date", longDate(order.createdAt));
  metaRow("Payment", PAYMENT_LABEL[order.payment], INK, false);
  metaRow("Status", STATUS_LABEL[order.status] ?? order.status, statusColour);

  ctx.y = Math.min(whoY, metaY) - 20;

  /* ---------- the table ---------- */

  const barH = 26;
  const qtyX = left + 18;
  const descX = left + 62;
  const unitRight = rightEdge - 118;
  const totalRight = rightEdge - 18;
  const descW = unitRight - 64 - descX;

  const tableHead = () => {
    const barBottom = ctx.y - barH;
    roundRect(ctx.page, { x: left, y: barBottom, w: PAGE_W - M * 2, h: barH, r: 13 }, { color: NAVY });
    const headY = barBottom + 9;
    tracked(ctx.page, bold, "Qty", qtyX, headY, WHITE, 7, 0.9);
    tracked(ctx.page, bold, "Item description", descX, headY, WHITE, 7, 0.9);
    tracked(
      ctx.page,
      bold,
      "Unit price",
      unitRight - trackedWidth(bold, "Unit price", 7, 0.9),
      headY,
      WHITE,
      7,
      0.9
    );
    tracked(
      ctx.page,
      bold,
      "Total",
      totalRight - trackedWidth(bold, "Total", 7, 0.9),
      headY,
      WHITE,
      7,
      0.9
    );
    ctx.y = barBottom - 24;
  };
  tableHead();

  /**
   * A continuation page. `moreRows` says whether the item table carries on —
   * when it does not, drawing the column head over an empty table looks like a
   * page that lost its contents.
   */
  const newPage = (moreRows: boolean) => {
    ctx.page = pdf.addPage([PAGE_W, PAGE_H]);
    header(ctx, order, logo, false);
    if (moreRows) tableHead();
  };

  let freshPage = true;

  order.items.forEach((item, index) => {
    // The last row never sits alone at the foot of a page with the money on the
    // next one: room for the totals and the terms is reserved before it is drawn.
    if (ctx.y < (index === order.items.length - 1 ? 330 : 148)) {
      newPage(true);
      freshPage = true;
    }

    const rowTop = ctx.y;
    // The rule belongs to the row it opens, drawn nine points above the text, so
    // it can never slice through the digits of the row underneath.
    if (!freshPage) hairline(ctx.page, rowTop + 9, descX, totalRight - descX, HAIR, 0.6);
    freshPage = false;

    const nameLines = wrap(item.name, bold, 9.2, descW).slice(0, 2);
    let ny = rowTop;
    nameLines.forEach((line) => {
      text(ctx, line, descX, ny, 9.2, bold, INK);
      ny -= 11;
    });
    const variant = item.variant || [item.colour, item.size].filter(Boolean).join(" / ");
    if (variant) {
      text(ctx, variant, descX, ny + 1, 7.4, regular, MUTED);
      ny -= 9;
    }

    right(ctx, String(item.qty), qtyX + 16, rowTop, 8.6, regular, INK);
    right(ctx, money(item.price), unitRight, rowTop, 8.6, regular, MUTED);
    right(ctx, money(item.price * item.qty), totalRight, rowTop, 8.8, bold, INK);

    ctx.y = Math.min(ny - 8, rowTop - 32);
  });

  /* ---------- the money ---------- */

  if (ctx.y < 300) newPage(false);

  const totalLeft = PAGE_W - M - 214;
  const totalRightX = totalRight;
  ctx.y -= 6;

  const totalRow = (key: string, value: string) => {
    text(ctx, key, totalLeft, ctx.y, 8.4, regular, MUTED);
    right(ctx, value, totalRightX, ctx.y, 8.6, regular, INK);
    ctx.y -= 15;
  };

  const itemCount = order.items.reduce((n, i) => n + i.qty, 0);
  totalRow(`Items (${itemCount})`, money(order.subtotal));
  totalRow(pickup ? "Collection" : "Delivery", order.delivery === 0 ? "Free" : money(order.delivery));

  ctx.y -= 4;
  hairline(ctx.page, ctx.y + 10, totalLeft, totalRightX - totalLeft, LINE, 0.8);
  ctx.y -= 12;
  text(ctx, "Total", totalLeft, ctx.y, 11, bold, NAVY);
  right(ctx, money(order.total), totalRightX, ctx.y, 11.5, bold, NAVY);
  ctx.y -= 20;

  // The one number a bursar looks for, in the status's own colour.
  const dueColour = cancelled ? RED : paid ? GREEN : NAVY;
  const dueLabel = cancelled ? "Nothing due" : paid ? "Paid in full" : "Amount due";
  label(ctx, dueLabel, totalLeft, ctx.y, dueColour, 6.8, 0.9);
  right(ctx, cancelled ? money(0) : money(order.total), totalRightX, ctx.y - 9, 14, bold, dueColour);
  if (order.paidAt) {
    const how = order.payment === "transfer" ? "by bank transfer" : paidViaPhrase(order.paidVia);
    right(ctx, `Paid ${shortDate(order.paidAt)}${how ? ` ${how}` : ""}`, totalRightX, ctx.y - 22, 7, regular, MUTED);
  }
  ctx.y -= 46;

  /* ---------- terms and payment, on the left ---------- */

  const termsW = PAGE_W - M * 2 - 150;
  const para = (value: string, size = 7.6, colour = MUTED) => {
    for (const line of wrap(value, regular, size, termsW)) {
      if (ctx.y < FLOOR + 6) return;
      text(ctx, line, left, ctx.y, size, regular, colour);
      ctx.y -= size + 3.4;
    }
  };

  label(ctx, "Terms & conditions", left, ctx.y, NAVY, 7, 1);
  ctx.y -= 13;
  para(
    "Unworn goods can be exchanged at the school shop with this invoice. Goods are not refunded for a change of mind. An unpaid bank transfer holds the stock for a limited time."
  );
  ctx.y -= 14;

  if (cancelled) {
    label(ctx, "Payment info", left, ctx.y, NAVY, 7, 1);
    ctx.y -= 14;
    para("This order was cancelled and the stock went back on the shelf. Nothing is owed.", 7.8, MUTED);
  } else if (paid) {
    label(ctx, "Payment info", left, ctx.y, NAVY, 7, 1);
    ctx.y -= 14;
    para(
      order.payment === "transfer"
        ? "Paid by bank transfer. Keep this invoice for exchanges and claims."
        : `Paid in cash${order.paidVia ? ` ${paidViaPhrase(order.paidVia)}` : ""}. Keep this invoice for exchanges and claims.`,
      7.8,
      MUTED
    );
  } else if (order.payment === "transfer") {
    label(ctx, "Payment info", left, ctx.y, NAVY, 7, 1);
    ctx.y -= 15;
    const bank = options.bank;
    if (bank && (bank.accountNumber.trim() || bank.name.trim())) {
      const rows: [string, string][] = [
        ["Account no.", bank.accountNumber],
        ["A/C name", bank.accountName],
        ["Bank", [bank.name, bank.branch].filter(Boolean).join(" · ")],
        ["Reference", order.reference],
      ];
      for (const [key, value] of rows) {
        if (ctx.y < FLOOR + 6) break;
        text(ctx, key, left, ctx.y, 7.8, regular, FAINT);
        const strong = key === "Account no." || key === "Reference";
        text(ctx, value || "—", left + 74, ctx.y, 8.6, strong ? bold : regular, strong ? INK : MUTED);
        ctx.y -= 12.5;
      }
      ctx.y -= 3;
      para("Send the deposit slip from your order page — or on WhatsApp — and the shop packs it.", 7.4);
    } else {
      para(
        "The school has not published a bank account yet, so this invoice cannot take a transfer. The order page says what to do — the office will call you.",
        7.8
      );
    }
  } else {
    label(ctx, "Payment info", left, ctx.y, NAVY, 7, 1);
    ctx.y -= 14;
    para(
      pickup
        ? "Pay at the school shop counter when you collect. Bring this invoice, or the order reference."
        : "Hand the courier the amount due in cash. This invoice is your receipt.",
      7.8,
      MUTED
    );
  }

  if (order.note && ctx.y > FLOOR + 34) {
    ctx.y -= 10;
    label(ctx, "Note from the buyer", left, ctx.y, FAINT, 6.4);
    ctx.y -= 11;
    for (const line of wrap(order.note, italic, 7.6, termsW).slice(0, 2)) {
      if (ctx.y < FLOOR + 6) break;
      text(ctx, line, left, ctx.y, 7.6, italic, MUTED);
      ctx.y -= 10.5;
    }
  }

  /* ---------- the QR, where a signature would go ---------- */

  const qrSize = 84;
  const qrRight = rightEdge;
  const qrBottom = FLOOR + 34;
  try {
    const qr = await QRCode.toBuffer(orderUrl(order.reference), {
      type: "png",
      margin: 1,
      width: 420,
      errorCorrectionLevel: "M",
    });
    const image = await pdf.embedPng(qr);
    const qx = qrRight - qrSize;
    ctx.page.drawImage(image, { x: qx, y: qrBottom, width: qrSize, height: qrSize });
    ctx.page.drawRectangle({
      x: qx - 3,
      y: qrBottom - 3,
      width: qrSize + 6,
      height: qrSize + 6,
      borderColor: LINE,
      borderWidth: 0.7,
    });
    label(
      ctx,
      "Scan to track",
      qx + qrSize / 2 - labelWidth(bold, "Scan to track", 6.4, 0.7) / 2,
      qrBottom + qrSize + 9,
      MUTED,
      6.4,
      0.7
    );
    // A gold tick above the code reads as the signature line it replaced.
    ctx.page.drawRectangle({
      x: qx + 18,
      y: qrBottom + qrSize + 22,
      width: qrSize - 36,
      height: 1.2,
      color: GOLD,
    });
  } catch {
    /* no QR is not a reason to withhold an invoice */
  }

  const pages = pdf.getPages();
  pages.forEach((p, i) =>
    footer(order, p, { regular, bold }, i + 1, pages.length, options.contact ?? {})
  );

  return pdf.save();
}

/** `invoice-STC-01042.pdf` — safe in every download folder. */
export function invoiceFilename(reference: string): string {
  return `invoice-${reference.replace(/[^A-Za-z0-9-]/g, "")}.pdf`;
}

/** Kept exported for the tests that assert the document's own name. */
export const INVOICE_TITLE = "INVOICE";

/** Used by the preview route: an invoice cannot be smaller than its own header. */
export const MIN_INVOICE_BYTES = 2_000;

export type { OrderEvent };
