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
 * The invoice — a document a school can file, not a poster.
 *
 * This is the bill that travels with the confirmation email and sits behind the
 * "Invoice PDF" button in the buyer's account. It has to survive being printed on
 * the office laser, folded into a school bag, and handed to a bursar who wants to
 * know exactly what was bought, in which size, for how much, and whether it has
 * been paid.
 *
 * The ticket receipt next door is the reference point. Everything here that makes
 * it *more* than a receipt is content — the photographs, the delivery arithmetic,
 * the bank details, the QR, the history — never decoration. So the page is built
 * the way a stationer would build it:
 *
 *   · one typeface (Helvetica) at four weights of size, no serif, no script
 *   · one accent rule, one gold hairline, and colour used only for status
 *   · a header that states what the document is, who it is for and when
 *   · an item table with a picture, a description and the money on one band
 *   · totals right-aligned under the amounts they add up
 *   · how to pay, or that it is paid, in plain sentences
 *   · a QR back to the live order, so the counter can scan the paper
 *   · a closing panel that says what the document is good for
 *
 * Nothing here touches the database: the caller hands over the order, its
 * timeline, the logo, the photographs and the bank account as they stand today,
 * so the same bytes serve the buyer, the office and the email attachment.
 */

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const M = 52;

/* One palette, used sparingly: ink for text, grey for labels, navy for structure
 * and status colours that mean something. */
const NAVY = rgb(0.043, 0.075, 0.145);
const INK = rgb(0.067, 0.094, 0.153);
const MUTED = rgb(0.36, 0.41, 0.48);
const FAINT = rgb(0.56, 0.6, 0.66);
const LINE = rgb(0.86, 0.88, 0.9);
const SOFT = rgb(0.965, 0.969, 0.976);
const GOLD = rgb(0.83, 0.66, 0.2);
const GREEN = rgb(0.06, 0.47, 0.3);
const RED = rgb(0.66, 0.16, 0.16);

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

function clock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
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

/** A local image under public/, normalised to PNG and shrunk to what ink needs. */
async function loadImage(pdf: PDFDocument, file: string, maxWidth: number): Promise<Loaded | null> {
  if (!file || !file.startsWith("/")) return null;
  try {
    const bytes = await readFile(path.join(process.cwd(), "public", file.replace(/^\//, "")));
    const png = await sharp(bytes)
      .resize({ width: maxWidth, height: maxWidth, fit: "inside", withoutEnlargement: true })
      .png()
      .toBuffer();
    const image = await pdf.embedPng(png);
    return { image, width: image.width, height: image.height };
  } catch {
    return null;
  }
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
 *  Type — one family, four sizes, and a tracked small-caps label
 * ------------------------------------------------------------------ */

/**
 * Letter-spaced uppercase, the way a printed form labels a field.
 *
 * pdf-lib has no character-spacing option, so a label is drawn a character at a
 * time. Labels are six or seven characters long and there are a dozen of them on
 * the page: the cost is nothing next to the difference it makes.
 */
function label(
  ctx: Ctx,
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
    ctx.page.drawText(ch, { x: cx, y, size, font: ctx.bold, color });
    cx += ctx.bold.widthOfTextAtSize(ch, size) + spacing;
  }
}

function labelWidth(font: PDFFont, value: string, size = 6.6, spacing = 0.85): number {
  const text = String(value ?? "").toUpperCase();
  let w = 0;
  for (const ch of text) w += font.widthOfTextAtSize(ch, size) + spacing;
  return Math.max(0, w - spacing);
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

function rule(ctx: Ctx, y: number, color = LINE, thickness = 0.7, x = M, width = PAGE_W - M * 2): void {
  ctx.page.drawLine({ start: { x, y }, end: { x: x + width, y }, thickness, color });
}

/** A status word in an outline, not a block of colour: quiet, and it prints. */
function chip(
  ctx: Ctx,
  value: string,
  xRight: number,
  y: number,
  color: { text: ReturnType<typeof rgb>; border: ReturnType<typeof rgb> }
): void {
  const s = value.toUpperCase();
  const size = 6.4;
  const w = labelWidth(ctx.bold, s, size, 0.7) + 14;
  const h = 15;
  ctx.page.drawRectangle({
    x: xRight - w,
    y: y - 4.5,
    width: w,
    height: h,
    borderColor: color.border,
    borderWidth: 0.8,
  });
  label(ctx, s, xRight - w + 7, y, color.text, size, 0.7);
}

/* ------------------------------------------------------------------ *
 *  The frame — every page gets the same header and footer
 * ------------------------------------------------------------------ */

function header(ctx: Ctx, order: Order, logo: Loaded | null, first: boolean): void {
  if (first) {
    // A single navy rule along the top edge. It is the only heavy line on the page.
    ctx.page.drawRectangle({ x: 0, y: PAGE_H - 4, width: PAGE_W, height: 4, color: NAVY });

    const box = 34;
    const topY = PAGE_H - 40;
    if (logo) {
      const scale = Math.min(box / logo.width, (box + 6) / logo.height);
      const w = logo.width * scale;
      const h = logo.height * scale;
      ctx.page.drawImage(logo.image, {
        x: M + (box - w) / 2,
        y: topY - box + (box - h) / 2,
        width: w,
        height: h,
      });
    } else {
      // A crest that will not embed must not cost the page its identity.
      ctx.page.drawRectangle({ x: M, y: topY - box, width: box, height: box, borderColor: LINE, borderWidth: 0.8 });
      const word = "STC";
      ctx.page.drawText(word, {
        x: M + (box - ctx.bold.widthOfTextAtSize(word, 10)) / 2,
        y: topY - box / 2 - 3.5,
        size: 10,
        font: ctx.bold,
        color: NAVY,
      });
    }

    const textX = M + box + 14;
    text(ctx, "ST. THOMAS' COLLEGE", textX, topY - 13, 12.5, ctx.bold, NAVY);
    text(ctx, "The Thomian Store · Matale · Sri Lanka", textX, topY - 24, 7.6, ctx.regular, MUTED);
    text(ctx, "Animo et Fide · Est. 1873", textX, topY - 33.5, 7.6, ctx.regular, FAINT);

    label(ctx, "Invoice", PAGE_W - M - labelWidth(ctx.bold, "Invoice", 9, 2.2), topY - 12, NAVY, 9, 2.2);
    right(ctx, order.reference, PAGE_W - M, topY - 25, 9.5, ctx.bold, INK);
    right(ctx, `Issued ${longDate(order.createdAt)}`, PAGE_W - M, topY - 35, 7.4, ctx.regular, MUTED);

    rule(ctx, PAGE_H - 84, LINE, 0.8);
    // The gold hairline sits under the rule, at the crest's width: a maker's mark.
    rule(ctx, PAGE_H - 87, GOLD, 1.4, M, 34);
    ctx.y = PAGE_H - 110;
    return;
  }

  // Continuation pages show the same hand, in one line.
  rule(ctx, PAGE_H - 46, LINE, 0.8);
  label(ctx, "Invoice", M, PAGE_H - 64, NAVY, 7.4, 1.6);
  text(ctx, order.reference, M + 52, PAGE_H - 64, 7.6, ctx.bold, INK);
  right(ctx, "St. Thomas' College, Matale", PAGE_W - M, PAGE_H - 64, 7.4, ctx.regular, MUTED);
  ctx.y = PAGE_H - 92;
}

function footer(order: Order, page: PDFPage, fonts: { regular: PDFFont; bold: PDFFont }, index: number, total: number): void {
  page.drawLine({ start: { x: M, y: 46 }, end: { x: PAGE_W - M, y: 46 }, thickness: 0.6, color: LINE });
  const left = `Invoice ${order.reference} · The Thomian Store · St. Thomas' College, Matale`;
  page.drawText(left, { x: M, y: 33, size: 6.6, font: fonts.regular, color: FAINT });
  const rightText = `Page ${index} of ${total}`;
  page.drawText(rightText, {
    x: PAGE_W - M - fonts.regular.widthOfTextAtSize(rightText, 6.6),
    y: 33,
    size: 6.6,
    font: fonts.regular,
    color: FAINT,
  });
  const ref = "Computer generated — no signature required";
  page.drawText(ref, {
    x: PAGE_W / 2 - fonts.regular.widthOfTextAtSize(ref, 6.2) / 2,
    y: 20,
    size: 6.2,
    font: fonts.regular,
    color: rgb(0.72, 0.75, 0.79),
  });
}

/* ------------------------------------------------------------------ *
 *  The document
 * ------------------------------------------------------------------ */

export type InvoiceOptions = {
  /** Path under public/, e.g. "/uploads/logo-1699.png". */
  logoFile?: string;
  /** Product slug → image path, so each line can carry its photograph. */
  images?: Map<string, string>;
  /** Real events from `order_events`, oldest first. */
  timeline?: OrderEvent[];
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
  const amountRight = PAGE_W - M;

  header(ctx, order, logo, true);

  /* ---------- who, where, and how it is being paid ---------- */

  const colX = [M, M + 168, M + 344];
  const colW = 150;

  const block = (x: number, heading: string, lines: { value: string; strong?: boolean }[]) => {
    label(ctx, heading, x, ctx.y);
    let y = ctx.y - 14;
    for (const line of lines) {
      for (const wrapped of wrap(line.value, line.strong ? bold : regular, line.strong ? 9.6 : 8.4, colW)) {
        text(ctx, wrapped, x, y, line.strong ? 9.6 : 8.4, line.strong ? bold : regular, line.strong ? INK : MUTED);
        y -= line.strong ? 12 : 11;
      }
    }
    return y;
  };

  const billedTo = block(colX[0], "Billed to", [
    { value: order.name || "Customer", strong: true },
    ...(order.email ? [{ value: order.email }] : []),
    ...(order.phone ? [{ value: order.phone }] : []),
  ]);

  const deliverLines = pickup
    ? [
        { value: "The school shop", strong: true },
        { value: "St. Thomas' College, Matale" },
        { value: [order.name, order.phone].filter(Boolean).join(" · ") },
      ]
    : [
        { value: order.name, strong: true },
        { value: order.addressLine },
        { value: [order.city, order.district, order.postal].filter(Boolean).join(", ") },
        { value: order.phone },
      ];
  const deliverTo = block(
    colX[1],
    pickup ? "Collect from" : "Deliver to",
    deliverLines.filter((l) => l.value) as { value: string; strong?: boolean }[]
  );

  const chipTone = cancelled
    ? { text: RED, border: rgb(0.85, 0.72, 0.72) }
    : paid
      ? { text: GREEN, border: rgb(0.66, 0.82, 0.73) }
      : { text: rgb(0.5, 0.4, 0.08), border: rgb(0.9, 0.82, 0.6) };

  label(ctx, "Payment", colX[2], ctx.y);
  chip(ctx, STATUS_LABEL[order.status] ?? order.status, amountRight, ctx.y, chipTone);
  text(ctx, PAYMENT_LABEL[order.payment], colX[2], ctx.y - 14, 8.4, regular, INK);
  label(ctx, "Fulfilment", colX[2], ctx.y - 34);
  text(ctx, pickup ? "Collect at the school shop" : "Delivery", colX[2], ctx.y - 48, 8.4, regular, INK);

  ctx.y = Math.min(billedTo, deliverTo, ctx.y - 62);
  ctx.y -= 16;
  rule(ctx, ctx.y, NAVY, 0.9);
  ctx.y -= 20;

  /* ---------- the lines ---------- */

  const nameX = M + 44;
  const qtyRight = 372;
  const unitRight = 452;
  const nameWidth = qtyRight - nameX - 54;

  const tableHead = () => {
    label(ctx, "Item", M, ctx.y);
    label(ctx, "Qty", qtyRight - labelWidth(bold, "Qty"), ctx.y);
    label(ctx, "Unit price", unitRight - labelWidth(bold, "Unit price"), ctx.y);
    label(ctx, "Amount", amountRight - labelWidth(bold, "Amount"), ctx.y);
    ctx.y -= 8;
    rule(ctx, ctx.y, LINE, 0.7);
    ctx.y -= 18;
  };
  tableHead();

  const thumbs = new Map<string, Loaded | null>();
  for (const item of order.items) {
    if (!thumbs.has(item.slug)) {
      const file = options.images?.get(item.slug) ?? "";
      thumbs.set(item.slug, file ? await loadImage(pdf, file, 96) : null);
    }
  }

  /**
   * A continuation page. `moreRows` says whether the item table carries on —
   * when it does not, drawing the column headings over an empty table looks like
   * a page that lost its contents.
   */
  const newPage = (moreRows: boolean) => {
    ctx.page = pdf.addPage([PAGE_W, PAGE_H]);
    header(ctx, order, logo, false);
    if (moreRows) tableHead();
  };

  const lastRow = order.items.length - 1;

  for (const [index, item] of order.items.entries()) {
    // The final row never goes alone at the foot of a page with its totals on the
    // next one: room is reserved for the totals block before it is drawn.
    if (ctx.y < (index === lastRow ? 280 : 150)) newPage(true);

    const rowTop = ctx.y;
    const thumb = thumbs.get(item.slug) ?? null;
    const box = 32;

    if (thumb) {
      const scale = Math.min(box / thumb.width, box / thumb.height);
      const w = thumb.width * scale;
      const h = thumb.height * scale;
      ctx.page.drawRectangle({
        x: M,
        y: rowTop - box + 6,
        width: box,
        height: box,
        color: SOFT,
        borderColor: LINE,
        borderWidth: 0.5,
      });
      ctx.page.drawImage(thumb.image, {
        x: M + (box - w) / 2,
        y: rowTop - box + 6 + (box - h) / 2,
        width: w,
        height: h,
      });
    }

    let ny = rowTop - 2;
    for (const line of wrap(item.name, bold, 9.2, nameWidth).slice(0, 2)) {
      text(ctx, line, nameX, ny, 9.2, bold, INK);
      ny -= 11;
    }
    const variant = item.variant || [item.colour, item.size].filter(Boolean).join(" / ");
    if (variant) {
      text(ctx, variant, nameX, ny + 1, 7.6, regular, MUTED);
      ny -= 9;
    }

    right(ctx, String(item.qty), qtyRight, rowTop - 2, 8.6, regular, INK);
    right(ctx, money(item.price), unitRight, rowTop - 2, 8.6, regular, MUTED);
    right(ctx, money(item.price * item.qty), amountRight, rowTop - 2, 8.6, bold, INK);

    // One band per item: the photograph, the words and the money never touch the
    // line below them, however short the name is.
    ctx.y = Math.min(ny - 4, rowTop - 38);
    rule(ctx, ctx.y + 9, LINE, 0.5);
  }

  /* ---------- totals ---------- */

  if (ctx.y < 260) newPage(false);

  const totalX = 330;
  ctx.y -= 10;

  const totalRow = (labelText: string, value: string, strong = false) => {
    if (strong) {
      // The rule goes in the gap above the total, not through the row before it.
      ctx.y -= 7;
      rule(ctx, ctx.y, NAVY, 0.9, totalX, amountRight - totalX);
      ctx.y -= 19;
      text(ctx, labelText, totalX, ctx.y, 10, bold, INK);
      right(ctx, value, amountRight, ctx.y, 10, bold, INK);
      ctx.y -= 22;
    } else {
      text(ctx, labelText, totalX, ctx.y, 8.4, regular, MUTED);
      right(ctx, value, amountRight, ctx.y, 8.4, regular, INK);
      ctx.y -= 14;
    }
  };

  const itemCount = order.items.reduce((n, i) => n + i.qty, 0);
  totalRow(`Items (${itemCount})`, money(order.subtotal));
  totalRow(pickup ? "Collection" : "Delivery", order.delivery === 0 ? "Free" : money(order.delivery));
  totalRow("Total", money(order.total), true);

  // The one number a bursar looks for, in the status's own colour.
  const dueColour = cancelled ? RED : paid ? GREEN : INK;
  const dueLabel = cancelled ? "Amount due" : paid ? "Paid in full" : "Amount due";
  const dueValue = cancelled ? money(0) : money(order.total);
  label(ctx, dueLabel, totalX, ctx.y + 2, dueColour, 6.8, 0.9);
  right(ctx, dueValue, amountRight, ctx.y - 6, 13, bold, dueColour);
  if (order.paidAt) {
    const how = order.payment === "transfer" ? "by bank transfer" : paidViaPhrase(order.paidVia);
    right(ctx, `Paid ${shortDate(order.paidAt)}${how ? ` ${how}` : ""}`, amountRight, ctx.y - 18, 7, regular, MUTED);
  }
  ctx.y -= 40;

  /* ---------- how to pay, and the QR ---------- */

  const payWidth = 300;
  const paragraph = (value: string, size = 8.4, color = MUTED): void => {
    for (const line of wrap(value, regular, size, payWidth)) {
      text(ctx, line, M, ctx.y, size, regular, color);
      ctx.y -= 11.5;
    }
  };

  const qrSize = 56;
  const qrTop = ctx.y + 8;
  let qrBottom = Number.POSITIVE_INFINITY;
  try {
    const qr = await QRCode.toBuffer(orderUrl(order.reference), {
      type: "png",
      margin: 1,
      width: 280,
      errorCorrectionLevel: "M",
    });
    const image = await pdf.embedPng(qr);
    const qx = amountRight - qrSize;
    const qy = qrTop - qrSize;
    ctx.page.drawImage(image, { x: qx, y: qy, width: qrSize, height: qrSize });
    ctx.page.drawRectangle({
      x: qx - 4,
      y: qy - 4,
      width: qrSize + 8,
      height: qrSize + 8,
      borderColor: LINE,
      borderWidth: 0.6,
    });
    label(ctx, "Scan to track", qx + qrSize / 2 - labelWidth(bold, "Scan to track") / 2, qy - 14, MUTED, 6, 0.6);
    qrBottom = qy - 20;
  } catch {
    /* no QR is not a reason to withhold an invoice */
  }

  if (cancelled) {
    label(ctx, "Cancelled", M, ctx.y, RED);
    ctx.y -= 14;
    paragraph("This order was cancelled and the stock went back on the shelf. Nothing is owed.", 8.4, MUTED);
  } else if (paid) {
    label(ctx, "Payment received", M, ctx.y, GREEN);
    ctx.y -= 14;
    paragraph(
      order.payment === "transfer"
        ? "Paid by bank transfer. Thank you — keep this invoice for your records."
        : `Paid in cash${order.paidVia ? ` ${paidViaPhrase(order.paidVia)}` : ""}. Thank you — keep this invoice for your records.`
    );
  } else if (order.payment === "transfer") {
    label(ctx, "Pay by bank transfer", M, ctx.y, NAVY);
    ctx.y -= 16;
    const bank = options.bank;
    const rows: [string, string][] =
      bank && (bank.accountNumber.trim() || bank.name.trim())
        ? [
            ["Bank", [bank.name, bank.branch].filter(Boolean).join(" · ")],
            ["Account name", bank.accountName],
            ["Account number", bank.accountNumber],
            ["Amount", money(order.total)],
            ["Reference", order.reference],
          ]
        : [];
    if (rows.length) {
      for (const [key, value] of rows) {
        text(ctx, key, M, ctx.y, 7.6, regular, FAINT);
        const strong = key === "Account number" || key === "Reference" || key === "Amount";
        text(ctx, value || "—", M + 92, ctx.y, 8.6, strong ? bold : regular, strong ? INK : MUTED);
        ctx.y -= 12.5;
      }
      ctx.y -= 4;
      paragraph("Send the slip from your order page, or WhatsApp it to the office.", 8, MUTED);
    } else {
      paragraph(
        "The school has not published a bank account yet, so this invoice cannot take a transfer. The order page and the confirmation email say what to do — the office will call you."
      );
    }
  } else {
    label(ctx, pickup ? "Pay when you collect" : "Pay on delivery", M, ctx.y, NAVY);
    ctx.y -= 16;
    paragraph(
      pickup
        ? "Pay at the school shop counter when you collect. Bring this invoice, or the reference above."
        : "Hand the courier the amount due in cash. This invoice is your receipt."
    );
  }

  /* ---------- what has happened ---------- */

  // The QR owns the right-hand column down to its caption, so the timeline stops
  // short of it instead of waiting for the whole page to clear: a timestamp over
  // a QR code is a scan that fails at the counter.
  const events = (options.timeline ?? []).slice(-5).reverse();
  const eventsTop = ctx.y - 18;
  const eventsRight = qrBottom < Number.POSITIVE_INFINITY ? amountRight - 78 : amountRight;
  if (events.length && eventsTop > 210) {
    // The rule stops short of the QR column, or it reads as an underline on the
    // "scan to track" caption sitting there.
    rule(ctx, eventsTop + 14, LINE, 0.5, M, eventsRight - M);
    label(ctx, "What has happened", M, eventsTop, MUTED);
    let ty = eventsTop - 15;
    for (const e of events) {
      if (ty < 160) break;
      ctx.page.drawCircle({ x: M + 2, y: ty + 2.4, size: 1.8, color: GOLD });
      const line = e.message || STATUS_LABEL[e.status as keyof typeof STATUS_LABEL] || e.status;
      const when = `${shortDate(e.created_at)} · ${clock(e.created_at)}`;
      const shown = wrap(line, regular, 8, eventsRight - M - 130)[0] ?? "";
      text(ctx, shown, M + 11, ty, 8, regular, INK);
      right(ctx, when, eventsRight, ty, 7.2, regular, FAINT);
      ty -= 12.5;
    }
    // The panels that follow are placed from where the timeline stopped.
    ctx.y = ty + 2;
  }

  /* ---------- the close of the page ---------- */

  // The panels follow the last thing written rather than sitting at the foot of
  // the paper, so a one-item invoice does not end in half a page of white. The
  // floor keeps them clear of the footer rule at 46.
  let tail = Math.min(ctx.y - 20, 690);

  if (order.note) {
    const lines = wrap(order.note, italic, 8, PAGE_W - M * 2 - 28).slice(0, 2);
    const height = 26 + lines.length * 10.5;
    const top = Math.max(196, tail);
    ctx.page.drawRectangle({
      x: M,
      y: top - height,
      width: PAGE_W - M * 2,
      height,
      color: SOFT,
      borderColor: LINE,
      borderWidth: 0.5,
    });
    label(ctx, "Note from the buyer", M + 12, top - 12, FAINT);
    lines.forEach((line, i) => {
      text(ctx, line, M + 12, top - 25 - i * 10.5, 8, italic, MUTED);
    });
    tail = top - height;
  }

  const closeTop = Math.max(112, tail - 12);
  ctx.page.drawRectangle({
    x: M,
    y: closeTop - 40,
    width: PAGE_W - M * 2,
    height: 40,
    color: SOFT,
    borderColor: LINE,
    borderWidth: 0.5,
  });
  // A gold edge turns a grey box into a printed panel.
  ctx.page.drawRectangle({ x: M, y: closeTop - 40, width: 2.4, height: 40, color: GOLD });
  text(ctx, "Keep this invoice for exchanges and claims.", M + 14, closeTop - 16, 8.4, bold, INK);
  text(
    ctx,
    "Unworn goods can be exchanged at the school shop with this document. Goods are not refunded for a change of mind.",
    M + 14,
    closeTop - 28,
    7.2,
    regular,
    MUTED
  );
  right(ctx, "Thank you for supporting the college.", amountRight - 12, closeTop - 16, 7.4, regular, FAINT);

  const pages = pdf.getPages();
  pages.forEach((p, i) => footer(order, p, { regular, bold }, i + 1, pages.length));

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
