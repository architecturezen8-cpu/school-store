import { PDFDocument, StandardFonts } from "pdf-lib";
import QRCode from "qrcode";
import type { Ticket } from "../bookings";
import { ticketUrl, signTicket } from "./sign";
import {
  AMBER,
  FLOOR,
  GOLD,
  GREEN,
  HAIR,
  INK,
  LINE,
  M,
  MUTED,
  NAVY,
  PAGE_H,
  PAGE_W,
  SOFT,
  WHITE,
  type Contact,
  type Pen,
  continuationStrip,
  footerBand,
  hairline,
  label,
  letterhead,
  loadImage,
  qrBlock,
  right,
  roundRect,
  text,
  tracked,
  trackedWidth,
  wrap,
} from "../pdf/sheet";

/**
 * The ticket bill — the same paper as the shop's invoice, for a booking.
 *
 * A ticket is a bearer document: it gets scanned, creased and thrown away. This
 * is the proof of payment that survives that, and the page that says *which code
 * is whose* before the sheets are torn apart.
 *
 * The letterhead — navy corner block, gold rule, table bar, footer band, the
 * "Automated receipt." line — lives in `lib/pdf/sheet.ts` and is shared with
 * `lib/orders/invoice.ts`, so a parent who buys a blazer and two tickets gets two
 * documents that look like they came from the same school.
 *
 * What is particular to a booking and therefore lives here: the event, the tiers
 * the seats were sold from, and one line per code. No list of *seats* — a code
 * per head is the only name the gate accepts, and sixteen status rows would push
 * the total onto a second page.
 */

/** "LKR 3,000" — same formatting as the site, so the two agree to the rupee. */
function lkr(n: number): string {
  return `LKR ${n.toLocaleString("en-LK")}`;
}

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

export type ReceiptOptions = {
  /** Paths under public/, tried in order — e.g. the upload, then the crest. */
  logoFile?: string | string[];
  /** Phone, email, site and pages printed in the footer band. */
  contact?: Contact;
};

export async function buildTicketReceipt(
  tickets: Ticket[],
  options: ReceiptOptions = {}
): Promise<Uint8Array> {
  if (!tickets.length) throw new Error("No tickets to receipt.");
  const first = tickets[0];

  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const italic = await pdf.embedFont(StandardFonts.HelveticaOblique);

  pdf.setTitle(`Receipt ${first.reference} — St. Thomas' College Matale`);
  pdf.setAuthor("The Thomian Store");
  pdf.setSubject(`${first.eventTitle} — ${longDate(first.eventDate)}`);
  pdf.setCreator("The Thomian Store");

  const page = pdf.addPage([PAGE_W, PAGE_H]);
  const pen: Pen = { pdf, page, y: PAGE_H - M, regular, bold, italic };

  const logo = options.logoFile ? await loadImage(pdf, options.logoFile, 320) : null;
  const left = M;
  const rightEdge = PAGE_W - M;

  letterhead(pen, { title: "RECEIPT", logo });

  /* ---------- who it is for, and the four facts about it ---------- */

  label(pen, "Receipt to", left, pen.y, NAVY, 7, 1.1);
  let whoY = pen.y - 17;
  text(pen, first.name || "Ticket holder", left, whoY, 10.5, bold, INK);
  whoY -= 13.5;
  for (const line of [first.email, tickets.length > 1 ? `${tickets.length} tickets, one code each` : "One ticket"]) {
    if (!line) continue;
    for (const wrapped of wrap(line, regular, 8.4, 230)) {
      text(pen, wrapped, left, whoY, 8.4, regular, MUTED);
      whoY -= 11.5;
    }
  }

  const totalQty = first.tiers.length
    ? first.tiers.reduce((n, t) => n + t.qty, 0)
    : tickets.length;

  const metaLabelX = PAGE_W - M - 178;
  let metaY = pen.y;
  const metaRow = (key: string, value: string, colour = INK, strong = true) => {
    text(pen, key, metaLabelX, metaY, 7.8, regular, MUTED);
    right(pen, value, rightEdge, metaY, 8.8, strong ? bold : regular, colour);
    metaY -= 15.5;
  };
  metaRow("Receipt no.", first.reference);
  metaRow("Date", shortDate(new Date().toISOString()));
  metaRow("Event date", longDate(first.eventDate));
  metaRow("Tickets", String(totalQty), INK, true);
  metaRow("Status", "Paid in full", GREEN);

  pen.y = Math.min(whoY, metaY) - 18;

  /* ---------- the event ---------- */

  // A tinted panel, because the event is the one thing on this page a buyer
  // reads at the door and a gate steward reads at the rope.
  const panelTop = pen.y;
  const eventLines = [
    `${longDate(first.eventDate)}${first.doors ? ` · ${first.doors}` : ""}`,
    [first.venue, first.city].filter(Boolean).join(", "),
  ].filter(Boolean);
  const panelH = 46 + eventLines.length * 11;
  page.drawRectangle({
    x: left,
    y: panelTop - panelH,
    width: PAGE_W - M * 2,
    height: panelH,
    color: SOFT,
  });
  page.drawRectangle({ x: left, y: panelTop - panelH, width: 2.4, height: panelH, color: GOLD });
  label(pen, "Event", left + 14, panelTop - 15, NAVY, 6.8, 1);
  text(pen, first.eventTitle, left + 14, panelTop - 33, 13, bold, NAVY);
  let eventY = panelTop - 33 - 13;
  for (const line of eventLines) {
    text(pen, line, left + 14, eventY, 8, regular, MUTED);
    eventY -= 11;
  }
  pen.y = panelTop - panelH;

  /* ---------- the tiers, on the navy bar ---------- */

  pen.y -= 24;
  const barH = 26;
  const qtyRight = rightEdge - 118;
  const amountRight = rightEdge - 18;
  const nameWidth = qtyRight - 64 - (left + 62);

  const tableHead = () => {
    const barBottom = pen.y - barH;
    roundRect(pen.page, { x: left, y: barBottom, w: PAGE_W - M * 2, h: barH, r: 13 }, { color: NAVY });
    const headY = barBottom + 9;
    tracked(pen.page, bold, "Ticket type", left + 18, headY, WHITE, 7, 0.9);
    tracked(
      pen.page,
      bold,
      "Qty",
      qtyRight - trackedWidth(bold, "Qty", 7, 0.9),
      headY,
      WHITE,
      7,
      0.9
    );
    tracked(
      pen.page,
      bold,
      "Amount",
      amountRight - trackedWidth(bold, "Amount", 7, 0.9),
      headY,
      WHITE,
      7,
      0.9
    );
    pen.y = barBottom - 24;
  };
  tableHead();

  // The items are the tiers the sale was made from. If a booking somehow carries
  // none — an event whose tiers were rebuilt after the sale — the bill still has
  // to show what was bought, so it falls back to one line for the whole sale
  // rather than a table with a header and no rows.
  const items = first.tiers.length
    ? first.tiers
    : [
        {
          id: "all",
          name: "Tickets",
          price: Math.round(first.total / Math.max(1, tickets.length)),
          qty: tickets.length,
        },
      ];

  items.forEach((tier, index) => {
    if (index > 0) hairline(page, pen.y + 9, left + 62, amountRight - (left + 62), HAIR, 0.6);
    const rowTop = pen.y;
    const nameLines = wrap(tier.name, bold, 9.2, nameWidth).slice(0, 2);
    let ny = rowTop;
    for (const line of nameLines) {
      text(pen, line, left + 62, ny, 9.2, bold, INK);
      ny -= 11;
    }
    text(pen, `${lkr(tier.price)} each`, left + 62, ny + 1, 7.4, regular, MUTED);
    ny -= 9;

    right(pen, String(tier.qty), qtyRight, rowTop, 8.6, regular, INK);
    right(pen, lkr(tier.price * tier.qty), amountRight, rowTop, 8.8, bold, INK);

    pen.y = Math.min(ny - 8, rowTop - 32);
  });

  /* ---------- one code per ticket ---------- */

  /**
   * A continuation page. A party of twelve carries twelve codes, and a code that
   * is missing from the bill is the one the office will be asked to look up by
   * name at the gate — so the list flows rather than closing up until it collides
   * with the money.
   */
  const newPage = () => {
    pen.page = pdf.addPage([PAGE_W, PAGE_H]);
    continuationStrip(pen, { word: "Receipt", reference: first.reference });
    pen.y -= 16;
  };

  const codes = tickets.map((t) => ({ code: t.code, blocked: t.blocked })).filter((c) => c.code);

  if (codes.length) {
    pen.y -= 26;
    // Drawn as one string, not tracked: the QA suites read the text layer, and a
    // label drawn a character at a time comes back as "T I C K E T".
    const heading = (value: string) => {
      text(pen, value, left, pen.y, 7.4, bold, NAVY);
      pen.y -= 9;
      hairline(pen.page, pen.y, left, rightEdge - left, LINE, 0.7);
      pen.y -= 16;
    };
    heading(codes.length > 1 ? "TICKET CODES — ONE EACH" : "TICKET CODE");

    const pitch = 14;
    codes.forEach((entry, i) => {
      // The money below needs a clear run, so the list breaks a page early
      // rather than ending a page with a code on top of a total.
      if (pen.y < FLOOR + 40) {
        newPage();
        heading("TICKET CODES — CONTINUED");
      }
      const y = pen.y;
      text(pen, String(i + 1).padStart(2, "0"), left, y, 7.5, regular, MUTED);
      text(pen, entry.code, left + 24, y, 9.5, bold, entry.blocked ? MUTED : INK);
      if (entry.blocked) {
        // Struck through, not coloured red: a receipt is printed, often on a
        // school photocopier, and red is the first thing a mono print loses.
        const w = bold.widthOfTextAtSize(entry.code, 9.5);
        pen.page.drawLine({
          start: { x: left + 24, y: y + 3 },
          end: { x: left + 24 + w, y: y + 3 },
          thickness: 0.7,
          color: MUTED,
        });
      }
      if (entry.blocked) right(pen, "stopped", rightEdge - 200, y, 7, regular, MUTED);
      pen.y -= pitch;
    });

    if (codes.some((c) => c.blocked)) {
      text(
        pen,
        "Struck through = stopped by the school; the gate will not admit it.",
        left,
        pen.y + 2,
        7.2,
        regular,
        MUTED
      );
      pen.y -= 10;
    }
  }

  // The last page carries the money and the small print; if the codes ended
  // close to the foot, that is a new page rather than an overlap.
  if (pen.y < FLOOR + 200) newPage();

  /* ---------- the money ---------- */

  const totalLeft = PAGE_W - M - 214;
  pen.y -= 10;
  text(pen, `Tickets (${totalQty})`, totalLeft, pen.y, 8.4, regular, MUTED);
  right(pen, lkr(first.total), amountRight, pen.y, 8.6, regular, INK);
  pen.y -= 15;

  pen.y -= 4;
  hairline(pen.page, pen.y + 10, totalLeft, amountRight - totalLeft, LINE, 0.8);
  pen.y -= 14;
  // One plain string so a machine reading the document finds the total where a
  // parent does, in the same place as on the shop's invoice.
  text(pen, "TOTAL PAID", totalLeft, pen.y, 8, bold, MUTED);
  right(pen, lkr(first.total), amountRight, pen.y - 6, 16, bold, GREEN);
  pen.y -= 42;

  /* ---------- terms, on the left ---------- */

  const termsW = PAGE_W - M * 2 - 150;
  const para = (value: string, size = 7.6, colour = MUTED) => {
    for (const line of wrap(value, regular, size, termsW)) {
      if (pen.y < FLOOR + 6) return;
      text(pen, line, left, pen.y, size, regular, colour);
      pen.y -= size + 3.4;
    }
  };

  label(pen, "Terms & conditions", left, pen.y, NAVY, 7, 1);
  pen.y -= 13;
  para(
    "Each code admits one person, once. A screenshot is fine; a code that has been shared is refused at the gate. Tickets are not refunded for a change of mind."
  );
  pen.y -= 12;

  label(pen, "Entry", left, pen.y, NAVY, 7, 1);
  pen.y -= 13;
  para(
    `${first.eventTitle} — ${first.venue}${first.city ? `, ${first.city}` : ""}. ${first.doors ? `${first.doors}. ` : ""}Show this receipt or the email at the gate.`
  );

  /* ---------- the QR, where a signature would go ---------- */

  if (first.token) {
    try {
      const link = ticketUrl(first.token, signTicket(first.token));
      const qr = await QRCode.toBuffer(link, {
        type: "png",
        margin: 1,
        width: 420,
        errorCorrectionLevel: "M",
      });
      qrBlock(pen.page, bold, { image: await pdf.embedPng(qr), caption: "Scan for tickets" });
    } catch {
      /* no QR is not a reason to withhold a receipt */
    }
  }

  /* ---------- the foot ---------- */

  const pages = pdf.getPages();
  pages.forEach((p, i) =>
    footerBand(p, { regular, bold }, {
      reference: `Receipt ${first.reference}`,
      index: i + 1,
      total: pages.length,
      contact: options.contact ?? {},
    })
  );

  return pdf.save();
}

/** The filename a browser will offer — "receipt-BM-ABC123.pdf". */
export function receiptFilename(reference: string): string {
  return `receipt-${reference.replace(/[^A-Za-z0-9-]/g, "")}.pdf`;
}
