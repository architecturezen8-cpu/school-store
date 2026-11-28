import { readFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import QRCode from "qrcode";
import sharp from "sharp";
import { PAYMENT_LABEL, STATUS_LABEL, paidViaPhrase, type Order, type OrderEvent } from "./shared";
import { orderUrl } from "./sign";

/**
 * The invoice — a real document, not a screenshot of a receipt.
 *
 * The ticket receipt next door is one page and one table: proof that a seat was
 * paid for. This is a different document for a different reader. A parent claims
 * a uniform against a school fund, the bursar files it, and somebody at the
 * counter needs to know *which* navy shirt, in which size, at what price, and
 * whether it has been paid — at A4, in ink, without a browser.
 *
 * So it is drawn, not rendered:
 *
 *   · the crest and the school, on the navy band the storefront uses
 *   · who bought it, and where it goes (or where to collect it)
 *   · every line with its photograph, size, unit price and amount
 *   · the totals, the delivery arithmetic, and the amount still due
 *   · how to pay, in full, if it is a transfer
 *   · the journey so far, with real timestamps from `order_events`
 *   · a QR code back to the live order, which is what the counter scans
 *
 * The photographs matter more than they sound: "College Blazer · Navy / 34" is
 * ambiguous on paper, and a 30-pixel thumbnail next to it is not. They are
 * embedded, not linked — a PDF on a school printer has no network.
 *
 * Everything is optional. A missing logo, a product whose image is remote, a QR
 * that will not encode: each degrades to the words around it, because a
 * document that refuses to print is worse than one without a picture.
 */

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const M = 44;

const NAVY = rgb(0.039, 0.071, 0.141);
const NAVY_2 = rgb(0.071, 0.102, 0.188);
const GOLD = rgb(1, 0.831, 0.267);
const INK = rgb(0.07, 0.09, 0.14);
const MUTED = rgb(0.42, 0.47, 0.56);
const FAINT = rgb(0.62, 0.66, 0.72);
const LINE = rgb(0.87, 0.89, 0.92);
const SOFT = rgb(0.972, 0.976, 0.984);
const GREEN = rgb(0.06, 0.48, 0.3);
const RED = rgb(0.68, 0.16, 0.17);

const money = (n: number) => `LKR ${Math.round(n).toLocaleString("en-US")}`;

function longDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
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
async function loadImage(
  pdf: PDFDocument,
  file: string,
  maxWidth: number
): Promise<Loaded | null> {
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
  serif: PDFFont;
  serifBold: PDFFont;
  mono: PDFFont;
};

function text(
  ctx: Ctx,
  value: string,
  x: number,
  size: number,
  font: PDFFont,
  color = INK,
  y = ctx.y
) {
  ctx.page.drawText(String(value ?? ""), { x, y, size, font, color });
}

function right(
  ctx: Ctx,
  value: string,
  xRight: number,
  size: number,
  font: PDFFont,
  color = INK,
  y = ctx.y
) {
  const w = font.widthOfTextAtSize(String(value ?? ""), size);
  ctx.page.drawText(String(value ?? ""), { x: xRight - w, y, size, font, color });
}

function label(ctx: Ctx, value: string, x: number, y = ctx.y, color = MUTED) {
  text(ctx, value.toUpperCase(), x, 7.2, ctx.bold, color, y);
}

function rule(ctx: Ctx, y: number, color = LINE, x = M, width = PAGE_W - M * 2) {
  ctx.page.drawLine({ start: { x, y }, end: { x: x + width, y }, thickness: 0.7, color });
}

function statusChip(ctx: Ctx, status: string, xRight: number, y: number) {
  const paid = ["paid", "packed", "ready", "shipped", "delivered", "collected"].includes(status);
  const cancelled = status === "cancelled";
  const bg = cancelled ? RED : paid ? GREEN : GOLD;
  const fg = cancelled || paid ? rgb(1, 1, 1) : NAVY;
  const value = (STATUS_LABEL[status as keyof typeof STATUS_LABEL] ?? status).toUpperCase();
  const size = 7.2;
  const w = ctx.bold.widthOfTextAtSize(value, size) + 18;
  const h = 17;
  ctx.page.drawRectangle({ x: xRight - w, y: y - 4, width: w, height: h, color: bg });
  ctx.page.drawText(value, {
    x: xRight - w + 9,
    y: y + 1.5,
    size,
    font: ctx.bold,
    color: fg,
  });
}

/** The navy masthead, shared by the first page and every continuation. */
function masthead(ctx: Ctx, order: Order, logo: Loaded | null, first: boolean) {
  const h = first ? 118 : 54;
  ctx.page.drawRectangle({ x: 0, y: PAGE_H - h, width: PAGE_W, height: h, color: NAVY });
  ctx.page.drawRectangle({ x: 0, y: PAGE_H - h - 3, width: PAGE_W, height: 3, color: GOLD });

  const cy = PAGE_H - h / 2;

  if (first) {
    // crest in a white disc, exactly like the storefront and the emails
    const disc = 46;
    const cx = M + disc / 2;
    ctx.page.drawCircle({ x: cx, y: cy, size: disc / 2, color: rgb(1, 1, 1) });
    if (logo) {
      const scale = Math.min((disc - 10) / logo.width, (disc - 10) / logo.height);
      const w = logo.width * scale;
      const hh = logo.height * scale;
      ctx.page.drawImage(logo.image, {
        x: cx - w / 2,
        y: cy - hh / 2,
        width: w,
        height: hh,
      });
    } else {
      const word = "STC";
      ctx.page.drawText(word, {
        x: cx - ctx.serifBold.widthOfTextAtSize(word, 13) / 2,
        y: cy - 4.5,
        size: 13,
        font: ctx.serifBold,
        color: NAVY,
      });
    }
  }

  const left = first ? M + 58 : M;
  const nameY = first ? cy + 16 : cy + 5;
  ctx.page.drawText("ST. THOMAS' COLLEGE", {
    x: left,
    y: nameY,
    size: first ? 13 : 11,
    font: ctx.serifBold,
    color: rgb(1, 1, 1),
  });
  ctx.page.drawText(first ? "Matale · Sri Lanka · Est. 1873" : "The Thomian Store", {
    x: left,
    y: nameY - 12,
    size: first ? 7.6 : 7,
    font: ctx.regular,
    color: rgb(0.65, 0.7, 0.8),
  });
  if (first) {
    ctx.page.drawText("THE THOMIAN STORE", {
      x: left,
      y: nameY - 26,
      size: 6.6,
      font: ctx.bold,
      color: GOLD,
    });
  }

  // the document's own name, right-aligned
  const title = first ? "TAX INVOICE" : "INVOICE · CONTINUED";
  const titleSize = first ? 19 : 9;
  const tw = ctx.serifBold.widthOfTextAtSize(title, titleSize);
  ctx.page.drawText(title, {
    x: PAGE_W - M - tw,
    y: first ? cy + 18 : cy + 3,
    size: titleSize,
    font: ctx.serifBold,
    color: rgb(1, 1, 1),
  });

  if (first) {
    const ref = order.reference;
    ctx.page.drawText(ref, {
      x: PAGE_W - M - ctx.mono.widthOfTextAtSize(ref, 9.5),
      y: cy - 1,
      size: 9.5,
      font: ctx.mono,
      color: GOLD,
    });
    const issued = `Issued ${longDate(order.createdAt)}`;
    ctx.page.drawText(issued, {
      x: PAGE_W - M - ctx.regular.widthOfTextAtSize(issued, 7.4),
      y: cy - 14,
      size: 7.4,
      font: ctx.regular,
      color: rgb(0.66, 0.71, 0.8),
    });
  }

  ctx.y = PAGE_H - h - 24;
}

function footer(pdf: PDFDocument, order: Order, page: PDFPage, regular: PDFFont, bold: PDFFont, index: number, total: number) {
  page.drawLine({
    start: { x: M, y: 46 },
    end: { x: PAGE_W - M, y: 46 },
    thickness: 0.6,
    color: LINE,
  });
  const left = `Invoice ${order.reference} · The Thomian Store · St. Thomas' College, Matale`;
  page.drawText(left, { x: M, y: 34, size: 6.8, font: regular, color: FAINT });
  const rightText = `Computer generated · page ${index} of ${total}`;
  page.drawText(rightText, {
    x: PAGE_W - M - regular.widthOfTextAtSize(rightText, 6.8),
    y: 34,
    size: 6.8,
    font: regular,
    color: FAINT,
  });
  const motto = "Animo et Fide";
  page.drawText(motto, {
    x: PAGE_W / 2 - bold.widthOfTextAtSize(motto, 6.6),
    y: 22,
    size: 6.6,
    font: bold,
    color: GOLD,
  });
}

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

/**
 * Draws the invoice and returns the bytes.
 *
 * No database import at the call site beyond the order itself: the caller has
 * already read the order, its lines and its timeline. That keeps this module
 * testable and keeps the mail path from opening a second connection.
 */
export async function buildOrderInvoice(
  order: Order,
  options: InvoiceOptions = {}
): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const serif = await pdf.embedFont(StandardFonts.TimesRoman);
  const serifBold = await pdf.embedFont(StandardFonts.TimesRomanBold);
  const mono = await pdf.embedFont(StandardFonts.Courier);

  pdf.setTitle(`Invoice ${order.reference} — St. Thomas' College Matale`);
  pdf.setAuthor("The Thomian Store");
  pdf.setSubject(`Order ${order.reference}, ${money(order.total)}`);
  pdf.setCreator("The Thomian Store");

  const page = pdf.addPage([PAGE_W, PAGE_H]);
  const ctx: Ctx = { pdf, page, y: PAGE_H - M, regular, bold, serif, serifBold, mono };

  const logo = options.logoFile ? await loadImage(pdf, options.logoFile, 360) : null;
  const pickup = order.fulfilment === "pickup";
  const paid = ["paid", "packed", "ready", "shipped", "delivered", "collected"].includes(order.status);
  const cancelled = order.status === "cancelled";

  masthead(ctx, order, logo, true);

  /* ---------- who, where, and the facts ---------- */
  const colW = (PAGE_W - M * 2) / 3;

  label(ctx, "Billed to", M);
  let leftY = ctx.y - 15;
  text(ctx, order.name || "Customer", M, 10.5, serifBold, INK, leftY);
  leftY -= 13;
  for (const line of [order.email, order.phone].filter(Boolean)) {
    text(ctx, line, M, 8.2, regular, MUTED, leftY);
    leftY -= 10.5;
  }

  const midX = M + colW;
  label(ctx, pickup ? "Collect from" : "Deliver to", midX);
  let midY = ctx.y - 15;
  if (pickup) {
    text(ctx, "The school shop", midX, 10.5, serifBold, INK, midY);
    midY -= 13;
    for (const line of wrap("St. Thomas' College, Matale", regular, 8.2, colW - 14)) {
      text(ctx, line, midX, 8.2, regular, MUTED, midY);
      midY -= 10.5;
    }
    for (const line of wrap(
      order.name ? `${order.name} · ${order.phone}` : order.phone,
      regular,
      8.2,
      colW - 14
    )) {
      text(ctx, line, midX, 8.2, regular, MUTED, midY);
      midY -= 10.5;
    }
  } else {
    const lines = [
      order.name,
      order.addressLine,
      [order.city, order.district, order.postal].filter(Boolean).join(", "),
      order.phone,
    ].filter(Boolean);
    for (const raw of lines) {
      for (const line of wrap(raw, regular, 8.2, colW - 14)) {
        text(ctx, line, midX, 8.2, regular, midY === ctx.y - 15 ? INK : MUTED, midY);
        midY -= 10.5;
      }
    }
  }

  const rightX = PAGE_W - M;
  const factX = M + colW * 2;
  label(ctx, "Order", factX);
  text(ctx, shortDate(order.createdAt), factX, 8.2, regular, INK, ctx.y - 15);
  label(ctx, "Payment", factX, ctx.y - 34);
  text(ctx, PAYMENT_LABEL[order.payment], factX, 8.2, regular, INK, ctx.y - 47);
  label(ctx, "Fulfilment", factX, ctx.y - 66);
  text(
    ctx,
    pickup ? "Collect at the school shop" : "Delivery",
    factX,
    8.2,
    regular,
    INK,
    ctx.y - 79
  );
  statusChip(ctx, order.status, rightX, ctx.y - 79);

  ctx.y -= 104;
  rule(ctx, ctx.y, NAVY);
  ctx.y -= 22;

  /* ---------- the lines ---------- */
  const qtyRight = 392;
  const unitRight = 470;
  const amountRight = PAGE_W - M;
  const nameX = M + 38;
  const nameWidth = qtyRight - nameX - 58;

  const tableHead = () => {
    label(ctx, "Item", M);
    label(ctx, "Qty", qtyRight - ctx.bold.widthOfTextAtSize("QTY", 7.2));
    label(ctx, "Unit price", unitRight - ctx.bold.widthOfTextAtSize("UNIT PRICE", 7.2));
    label(ctx, "Amount", amountRight - ctx.bold.widthOfTextAtSize("AMOUNT", 7.2));
    ctx.y -= 7;
    rule(ctx, ctx.y);
    ctx.y -= 16;
  };

  tableHead();

  const thumbs = new Map<string, Loaded | null>();
  for (const item of order.items) {
    if (!thumbs.has(item.slug)) {
      const file = options.images?.get(item.slug) ?? "";
      thumbs.set(item.slug, file ? await loadImage(pdf, file, 96) : null);
    }
  }

  for (const item of order.items) {
    // A page break keeps the row whole: photo, name and money together.
    if (ctx.y < 130) {
      const next = pdf.addPage([PAGE_W, PAGE_H]);
      ctx.page = next;
      masthead(ctx, order, logo, false);
      tableHead();
    }

    const lineTotal = item.price * item.qty;
    const thumb = thumbs.get(item.slug) ?? null;
    // The rule sits at `rowTop`; content starts a few points below it so a name
    // never touches the line above it.
    const rowTop = ctx.y + 4;

    if (thumb) {
      const box = 30;
      const scale = Math.min(box / thumb.width, box / thumb.height);
      const w = thumb.width * scale;
      const h = thumb.height * scale;
      ctx.page.drawRectangle({
        x: M,
        y: rowTop - box - 3,
        width: box,
        height: box,
        color: SOFT,
        borderColor: LINE,
        borderWidth: 0.5,
      });
      ctx.page.drawImage(thumb.image, {
        x: M + (box - w) / 2,
        y: rowTop - box - 3 + (box - h) / 2,
        width: w,
        height: h,
      });
    }

    const nameLines = wrap(item.name, bold, 9.2, nameWidth).slice(0, 2);
    let ny = rowTop - 11;
    for (const line of nameLines) {
      text(ctx, line, nameX, 9.2, bold, INK, ny);
      ny -= 11;
    }
    const variant = item.variant || [item.colour, item.size].filter(Boolean).join(" / ");
    if (variant) {
      text(ctx, variant, nameX, 7.8, regular, MUTED, ny);
      ny -= 10;
    }
    if (item.qty > 1) {
      text(ctx, `${money(item.price)} each`, nameX, 7.4, regular, FAINT, ny);
    }

    text(ctx, String(item.qty), qtyRight - regular.widthOfTextAtSize(String(item.qty), 9.2), 9.2, regular, INK, rowTop - 7);
    right(ctx, money(item.price), unitRight, 9.2, regular, MUTED, rowTop - 7);
    right(ctx, money(lineTotal), amountRight, 9.2, bold, INK, rowTop - 7);

    /*
      A row is at least 38 points tall.

      `ctx.y` used to be wherever the last line of text ended, which is fine for
      a one-line item until the next row's 30-point thumbnail is drawn on top of
      it. The minimum keeps the photograph, the name and the money in one band
      however short the name is.
    */
    const contentBottom = Math.min(ny, rowTop - 34);
    ctx.y = Math.min(contentBottom - 12, rowTop - 48);
    rule(ctx, ctx.y + 8);
  }

  /* ---------- totals ---------- */
  if (ctx.y < 190) {
    const next = pdf.addPage([PAGE_W, PAGE_H]);
    ctx.page = next;
    masthead(ctx, order, logo, false);
    tableHead();
  }

  ctx.y -= 6;
  const totalsX = 330;
  const line = (labelText: string, value: string, strong = false) => {
    text(ctx, labelText, totalsX, strong ? 10.5 : 8.8, strong ? serifBold : regular, strong ? INK : MUTED);
    right(ctx, value, amountRight, strong ? 11.5 : 9, strong ? serifBold : regular, strong ? INK : INK);
    ctx.y -= strong ? 20 : 14;
  };

  const items = order.items.reduce((n, i) => n + i.qty, 0);
  line(`Items (${items})`, money(order.subtotal));
  line(pickup ? "Collection" : "Delivery", order.delivery === 0 ? "Free" : money(order.delivery));
  ctx.y -= 2;
  rule(ctx, ctx.y + 8, NAVY, totalsX, amountRight - totalsX);
  ctx.y -= 4;
  line("Total", money(order.total), true);

  // The amount still owed, in the school's gold — the one number a bursar looks for.
  const dueLabel = cancelled ? "AMOUNT DUE" : paid ? "PAID IN FULL" : "AMOUNT DUE";
  const dueValue = cancelled ? money(0) : paid ? money(order.total) : money(order.total);
  const dueW = valueBoxWidth(ctx, dueLabel, dueValue);
  const dueX = amountRight - dueW;
  const dueH = 40;
  const dueY = ctx.y - dueH + 12;
  ctx.page.drawRectangle({
    x: dueX,
    y: dueY,
    width: dueW,
    height: dueH,
    color: cancelled ? rgb(0.98, 0.94, 0.94) : paid ? rgb(0.94, 0.98, 0.95) : rgb(1, 0.98, 0.9),
    borderColor: cancelled ? RED : paid ? GREEN : GOLD,
    borderWidth: 0.9,
  });
  ctx.page.drawText(dueLabel, {
    x: dueX + 12,
    y: dueY + dueH - 15,
    size: 6.8,
    font: bold,
    color: cancelled ? RED : paid ? GREEN : rgb(0.45, 0.35, 0),
  });
  const dv = dueValue;
  ctx.page.drawText(dv, {
    x: dueX + 12,
    y: dueY + 9,
    size: 13,
    font: serifBold,
    color: cancelled ? RED : paid ? GREEN : INK,
  });
  if (order.paidAt) {
    const how =
      order.payment === "transfer" ? "by bank transfer" : paidViaPhrase(order.paidVia);
    const note = `Paid ${shortDate(order.paidAt)}${how ? ` ${how}` : ""}`;
    ctx.page.drawText(note, {
      x: dueX + 12,
      y: dueY - 11,
      size: 6.8,
      font: regular,
      color: MUTED,
    });
  }

  /* ---------- how to pay, and the QR ---------- */
  let contentY = dueY - 26;
  const payWidth = 300;
  const bank = options.bank;

  const paragraph = (value: string, x = M, width = payWidth) => {
    const out: string[] = [];
    for (const l of wrap(value, regular, 8.4, width)) {
      text(ctx, l, x, 8.4, regular, MUTED, contentY);
      contentY -= 11.5;
      out.push(l);
    }
    return out;
  };

  if (cancelled) {
    label(ctx, "Cancelled", M, contentY);
    contentY -= 16;
    paragraph("This order was cancelled and the stock returned to the shelf. Nothing is owed.");
  } else if (paid) {
    label(ctx, "Payment received", M, contentY);
    contentY -= 16;
    paragraph(
      order.payment === "transfer"
        ? "Paid by bank transfer. Thank you — keep this invoice for your records."
        : `Paid in cash${order.paidVia ? ` ${paidViaPhrase(order.paidVia)}` : ""}. Thank you.`
    );
  } else if (order.payment === "transfer") {
    label(ctx, "Pay by bank transfer", M, contentY);
    contentY -= 17;
    const lines: [string, string][] = bank && (bank.accountNumber.trim() || bank.name.trim())
      ? [
          ["Bank", [bank.name, bank.branch].filter(Boolean).join(" · ")],
          ["Account name", bank.accountName],
          ["Account number", bank.accountNumber],
          ["Amount", money(order.total)],
          ["Reference", order.reference],
        ]
      : [];
    if (lines.length) {
      for (const [key, value] of lines) {
        text(ctx, key, M, 8.4, regular, FAINT, contentY);
        const strong = key === "Account number" || key === "Reference" || key === "Amount";
        text(ctx, value || "—", M + 92, 8.6, strong ? bold : regular, strong ? INK : MUTED, contentY);
        contentY -= 12.5;
      }
      contentY -= 3;
      paragraph("Send the slip from your order page, or WhatsApp it to the office.", M, 330);
    } else {
      paragraph(
        "The school has not published a bank account yet, so this invoice cannot take a transfer. The order page and the confirmation email say what to do — the office will call you."
      );
    }
  } else {
    label(ctx, pickup ? "Pay when you collect" : "Pay on delivery", M, contentY);
    contentY -= 16;
    paragraph(
      pickup
        ? "Pay at the school shop counter when you collect. Bring this invoice, or the reference above."
        : "Hand the courier the amount due in cash. This invoice is your receipt."
    );
  }

  // QR to the live order, so the counter can scan the paper.
  let qrBottom = Number.POSITIVE_INFINITY;
  try {
    const qr = await QRCode.toBuffer(orderUrl(order.reference), {
      type: "png",
      margin: 1,
      width: 260,
      errorCorrectionLevel: "M",
    });
    const image = await pdf.embedPng(qr);
    const size = 62;
    const qx = PAGE_W - M - size;
    const qy = dueY - 26 - size + 6;
    ctx.page.drawRectangle({
      x: qx - 5,
      y: qy - 5,
      width: size + 10,
      height: size + 10,
      color: rgb(1, 1, 1),
      borderColor: LINE,
      borderWidth: 0.6,
    });
    ctx.page.drawImage(image, { x: qx, y: qy, width: size, height: size });
    const caption = "Scan to track";
    ctx.page.drawText(caption, {
      x: qx + size / 2 - bold.widthOfTextAtSize(caption, 6.4) / 2,
      y: qy - 14,
      size: 6.4,
      font: bold,
      color: MUTED,
    });
    qrBottom = qy - 20;
  } catch {
    /* no QR is not a reason to withhold an invoice */
  }

  /* ---------- what has happened ---------- */
  const events = (options.timeline ?? []).slice(-6).reverse();
  if (events.length) {
    // Below the payment words *and* below the QR: the two share a column, and a
    // timestamp printed over a QR code is a scan that fails at the counter.
    let ty = Math.min(contentY - 22, qrBottom - 14);
    if (ty > 150) {
      rule(ctx, ty + 14);
      label(ctx, "What has happened", M, ty);
      ty -= 15;
      for (const e of events) {
        if (ty < 96) break;
        ctx.page.drawCircle({ x: M + 2.5, y: ty + 2.5, size: 2.2, color: GOLD });
        const line = e.message || STATUS_LABEL[e.status as keyof typeof STATUS_LABEL] || e.status;
        const when = `${shortDate(e.created_at)} · ${clock(e.created_at)}`;
        const maxWidth = PAGE_W - M * 2 - 90;
        const shown = wrap(line, regular, 8, maxWidth)[0] ?? "";
        text(ctx, shown, M + 12, 8, regular, INK, ty);
        right(ctx, when, PAGE_W - M, 7.2, regular, FAINT, ty);
        ty -= 12;
      }
    }
  }

  /* ---------- notes ---------- */
  if (order.note) {
    let ny = 152;
    label(ctx, "Note from the buyer", M, ny);
    ny -= 14;
    for (const l of wrap(order.note, regular, 8, PAGE_W - M * 2).slice(0, 3)) {
      text(ctx, l, M, 8, regular, MUTED, ny);
      ny -= 10;
    }
  }

  if (cancelled) {
    // A cancelled invoice must not be mistaken for a payable one on a desk.
    const word = "CANCELLED";
    const size = 74;
    const w = serifBold.widthOfTextAtSize(word, size);
    ctx.page.drawText(word, {
      x: PAGE_W / 2 - w / 2,
      y: PAGE_H / 2 - 26,
      size,
      font: serifBold,
      color: rgb(0.93, 0.9, 0.9),
    });
  }

  /* ---------- the line that closes the page ---------- */
  ctx.page.drawRectangle({
    x: M,
    y: 64,
    width: PAGE_W - M * 2,
    height: 40,
    color: SOFT,
    borderColor: LINE,
    borderWidth: 0.5,
  });
  ctx.page.drawText("Keep this invoice for exchanges and claims.", {
    x: M + 14,
    y: 88,
    size: 8.4,
    font: bold,
    color: INK,
  });
  ctx.page.drawText(
    "Unworn goods can be exchanged at the school shop with this document. Goods are not refunded for a change of mind.",
    { x: M + 14, y: 75, size: 7.2, font: regular, color: MUTED }
  );
  const tagline = "Thank you for supporting the college.";
  ctx.page.drawText(tagline, {
    x: PAGE_W - M - 14 - regular.widthOfTextAtSize(tagline, 7.4),
    y: 88,
    size: 7.4,
    font: regular,
    color: FAINT,
  });

  const pages = pdf.getPages();
  pages.forEach((p, i) => footer(pdf, order, p, regular, bold, i + 1, pages.length));

  return pdf.save();
}

/** Width of the amount-due box: the wider of the label and the number. */
function valueBoxWidth(ctx: Ctx, labelText: string, value: string): number {
  const a = ctx.bold.widthOfTextAtSize(labelText, 6.8);
  const b = ctx.serifBold.widthOfTextAtSize(value, 13);
  return Math.max(a, b) + 24;
}

/** `invoice-STC-01042.pdf` — safe in every download folder. */
export function invoiceFilename(reference: string): string {
  return `invoice-${reference.replace(/[^A-Za-z0-9-]/g, "")}.pdf`;
}

/** Kept exported for the tests that assert the document's own name. */
export const INVOICE_TITLE = "TAX INVOICE";

/** Used by the preview route: an invoice cannot be smaller than its own header. */
export const MIN_INVOICE_BYTES = 2_000;

export type { OrderEvent };
