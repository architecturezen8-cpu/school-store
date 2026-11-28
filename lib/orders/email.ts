import nodemailer, { type Transporter } from "nodemailer";
import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { errorMessage } from "../errors";
import { recordMailAttempt } from "../tickets/mail-log";
import { getOrderSettings, hasBankDetails, whatsappDigits } from "../order-settings";
import { getSettings } from "../settings";
import {
  getOrder,
  imagesForProducts,
  STATUS_LABEL,
  paidViaPhrase,
  type Order,
  type OrderStatus,
} from "../orders";
import { orderUrl } from "./sign";
import { invoiceForOrder } from "./invoice-service";

/**
 * The shop's own email: "we have your order", and then "it is on its way".
 *
 * This used to be a plain receipt — a table of lines, a total, a grey button. It
 * was accurate and it looked like a bank statement, which is the wrong thing to
 * send a parent who has just bought their son a cap. The ticket mail next door
 * had already worked out how the school says things in an inbox: the crest on
 * navy, a gold tile with the one fact that matters, a photograph of the thing
 * itself. That is the design now, for orders too — because an order is an
 * occasion, and the receipt is a separate document (the PDF attached to it).
 *
 * The invoice is attached, not inline. A bill is a keeper: it gets printed, filed
 * and produced at a counter. HTML is none of those things, so the numbers live in
 * both places — the mail says what happened, the PDF proves it.
 *
 * What they share: the delivery machinery. Same transport, same timeouts, same
 * one retry, same `email_log` table — because "the school's mail is not arriving"
 * has to be answerable in one place.
 */

export type OrderMailResult =
  | { sent: true; provider: "resend" | "smtp"; id: string }
  | { sent: false; reason: "not-configured" | "failed"; error?: string };

export type OrderMailKind = "placed" | OrderStatus;

const lkr = (n: number) => `LKR ${n.toLocaleString("en-LK")}`;

const SUBJECT: Record<OrderMailKind, (ref: string) => string> = {
  placed: (ref) => `Order ${ref} confirmed · The Thomian Store`,
  pending: (ref) => `Order ${ref} confirmed · The Thomian Store`,
  paid: (ref) => `Payment received — ${ref}`,
  packed: (ref) => `Order ${ref} is packed`,
  ready: (ref) => `Order ${ref} is ready to collect`,
  shipped: (ref) => `Order ${ref} is on the way`,
  delivered: (ref) => `Order ${ref} is delivered`,
  collected: (ref) => `Order ${ref} is collected — thank you`,
  cancelled: (ref) => `Order ${ref} has been cancelled`,
};

/** One line under the heading: what just happened, in the buyer's terms. */
function statusLine(order: Order, kind: OrderMailKind): string {
  if (kind === "cancelled") {
    return "This order has been cancelled and the items are back on the shelf. If that is a surprise, reply to this email and we will sort it out.";
  }
  if (kind === "paid") {
    return order.payment === "transfer"
      ? "We have your bank transfer. Thank you — your order is now being put together."
      : "We have your payment. Thank you — your order is now being put together.";
  }
  if (kind === "packed") {
    return order.fulfilment === "pickup"
      ? "Everything is packed and waiting at the school shop."
      : "Everything is packed and will leave the school with the next courier.";
  }
  if (kind === "ready") {
    return "It is behind the counter at the school shop. Bring the order reference with you.";
  }
  if (kind === "shipped") return "It has left the school and is on its way to you.";
  if (kind === "delivered") return "Delivered. Thank you for supporting the college.";
  if (kind === "collected") return "Collected at the school shop. Thank you for supporting the college.";

  // placed / pending
  if (order.payment === "transfer") {
    return "Thanks — we have your order, and your invoice is attached. Send the bank transfer and upload the slip, and we will pack it as soon as it clears.";
  }
  if (order.fulfilment === "pickup") {
    return "Thanks — we have your order, and your invoice is attached. Pay at the counter when you collect it.";
  }
  return "Thanks — we have your order, and your invoice is attached. Pay the courier when it arrives.";
}

/** "Paid · office" is a database value, not a sentence a parent should read. */
function paidSentence(order: Order): string {
  // The office confirms a slip by hand, which records `paid_via = "office"` even
  // though the money arrived in the bank. Say which it was, not who ticked it.
  if (order.payment === "transfer") return "Paid by bank transfer.";
  const how = paidViaPhrase(order.paidVia);
  if (!how) return "Paid.";
  if (order.fulfilment === "pickup" && /office|counter/.test(how)) {
    return "Paid at the school counter.";
  }
  return `Paid ${how}.`;
}

function escapeHtml(s: string): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!
  );
}

const money = (n: number) => `LKR ${n.toLocaleString("en-US")}`;

function longDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

/** A file under public/, or null. Nothing remote is fetched during a send. */
type LocalImage = { content: Buffer; filename: string; contentType: string };

async function localImage(url: string, kind: "logo" | "item"): Promise<LocalImage | null> {
  if (!url || !url.startsWith("/") || url.startsWith("//")) return null;
  try {
    const bytes = await readFile(path.join(process.cwd(), "public", url.replace(/^\//, "")));
    /**
     * Normalised, not passed through.
     *
     * A crest uploaded as WebP is fine in a browser and invisible in Outlook; a
     * 1.2 MB phone photograph is fine on a laptop and a slow 3G download in
     * Matale. Both are fixed here, once: the logo becomes a transparent PNG, the
     * product shots become 240 px JPEGs.
     */
    const pipeline = sharp(bytes).rotate();
    const out =
      kind === "logo"
        ? await pipeline.resize({ width: 320, height: 320, fit: "inside", withoutEnlargement: true }).png().toBuffer()
        : await pipeline
            .resize({ width: 240, height: 240, fit: "inside", withoutEnlargement: true })
            .jpeg({ quality: 82, mozjpeg: true })
            .toBuffer();
    const base = path.basename(url).replace(/\.[^.]+$/, "");
    return {
      content: out,
      filename: `${base}.${kind === "logo" ? "png" : "jpg"}`,
      contentType: kind === "logo" ? "image/png" : "image/jpeg",
    };
  } catch {
    return null;
  }
}

type Assets = {
  logo: LocalImage | null;
  /** slug → inline part (cid in `items`) */
  items: Map<string, { image: LocalImage; cid: string }>;
};

async function loadAssets(order: Order): Promise<Assets> {
  const [site, images] = await Promise.all([
    getSettings().catch(() => ({ logo: "", logoScale: 0.86, favicon: "" })),
    imagesForProducts([...new Set(order.items.map((i) => i.slug))]).catch(
      () => new Map<string, string>()
    ),
  ]);

  /**
   * The uploaded crest when there is one, and the built-in crest when there is
   * not. The store ships with the school's own shield so a fresh install — and
   * a development database — never sends a parent a letter with three letters in
   * a circle where the crest should be.
   */
  const logo = await localImage(site.logo || "/brand/crest.png", "logo");
  const items = new Map<string, { image: LocalImage; cid: string }>();
  let n = 0;
  for (const slug of new Set(order.items.map((i) => i.slug))) {
    const file = images.get(slug) ?? "";
    if (!file) continue;
    const image = await localImage(file, "item");
    if (!image) continue;
    n += 1;
    items.set(slug, { image, cid: `item-${n}` });
  }
  return { logo, items };
}

/** The five or so steps this order walks, per way of getting it. */
function stepsFor(order: Order): { key: OrderStatus; label: string }[] {
  const tail: { key: OrderStatus; label: string }[] =
    order.fulfilment === "pickup"
      ? [
          { key: "ready", label: "Ready" },
          { key: "collected", label: "Collected" },
        ]
      : [
          { key: "shipped", label: "On the way" },
          { key: "delivered", label: "Delivered" },
        ];
  return [
    { key: "pending", label: "Placed" },
    { key: "paid", label: "Paid" },
    { key: "packed", label: "Packed" },
    ...tail,
  ];
}

type BuiltMail = { subject: string; html: string; text: string };

function buildMail(
  order: Order,
  kind: OrderMailKind,
  settings: Awaited<ReturnType<typeof getOrderSettings>>,
  assets: Assets
): BuiltMail {
  const url = orderUrl(order.reference);
  const base = (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const accountUrl = `${base}/account?tab=orders`;
  const subject = SUBJECT[kind](order.reference);
  const line = statusLine(order, kind);
  const pickup = order.fulfilment === "pickup";
  const wantsTransfer = order.payment === "transfer" && order.status === "pending";
  const bank = hasBankDetails(settings);
  const wa = whatsappDigits(settings.whatsapp);
  const paid = ["paid", "packed", "ready", "shipped", "delivered", "collected"].includes(order.status);

  const kindStatus = kind === "placed" ? "pending" : kind;
  const heading = STATUS_LABEL[kindStatus as OrderStatus] ?? STATUS_LABEL.pending;

  /* ---------- the lines, with their photographs ---------- */
  const itemRows = order.items
    .map((i) => {
      const asset = assets.items.get(i.slug);
      const variant = i.variant || [i.colour, i.size].filter(Boolean).join(" / ");
      const image = asset
        ? `<img src="cid:${asset.cid}" alt="${escapeHtml(i.name)}" width="64" height="64"
             style="display:block;width:64px;height:64px;object-fit:cover;border:0;outline:none;text-decoration:none;border-radius:10px">`
        : `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr>
             <td width="64" height="64" align="center" valign="middle" bgcolor="#1b2540"
                 style="width:64px;height:64px;background:#1b2540;border-radius:10px;color:#ffd444;font-family:Georgia,'Times New Roman',serif;font-size:20px">STC</td>
           </tr></table>`;
      return `
      <tr>
        <td width="64" valign="top" style="padding:14px 0 14px 0">${image}</td>
        <td valign="top" style="padding:14px 12px 14px 14px">
          <div style="color:#ffffff;font-size:14px;line-height:1.35;font-weight:bold">${escapeHtml(i.name)}</div>
          ${
            variant
              ? `<div style="color:#8b9ab5;font-size:11.5px;line-height:1.5;padding-top:4px">${escapeHtml(
                  variant
                )}</div>`
              : ""
          }
          <div style="color:#6f7e9c;font-size:11px;line-height:1.5;padding-top:3px">${i.qty} × ${money(
            i.price
          )}</div>
        </td>
        <td valign="top" align="right" style="padding:14px 0;color:#ffffff;font-size:14px;font-weight:bold;white-space:nowrap">
          ${money(i.price * i.qty)}
        </td>
      </tr>`;
    })
    .join(`<tr><td colspan="3" style="height:1px;background:#1d2740;font-size:0;line-height:0">&nbsp;</td></tr>`);

  /* ---------- three facts across, the way the ticket mail does it ---------- */
  const items = order.items.reduce((n, i) => n + i.qty, 0);
  const cell = (label: string, value: string, note: string, first = false) => `
    <td width="33%" valign="top" align="center" style="padding:18px 6px;${
      first ? "" : "border-left:1px solid #2a3450;"
    }">
      <div style="color:#9fb0cc;font-size:9px;letter-spacing:2px;text-transform:uppercase">${escapeHtml(
        label
      )}</div>
      <div style="color:#ffffff;font-size:17px;line-height:1.3;padding-top:7px;font-family:Georgia,'Times New Roman',serif">${escapeHtml(
        value
      )}</div>
      <div style="color:#8b9ab5;font-size:10.5px;line-height:1.4;padding-top:5px">${escapeHtml(note)}</div>
    </td>`;

  /* ---------- the journey ---------- */
  const steps = stepsFor(order);
  const at = steps.findIndex((s) => s.key === order.status);
  const progressCells = steps
    .map((s, i) => {
      const done = at !== -1 && i <= at;
      return `<td width="${Math.round(100 / steps.length)}%" align="center" valign="top" style="padding:0 2px">
        <div style="height:3px;background:${done ? "#ffd444" : "#26314d"};font-size:0;line-height:0">&nbsp;</div>
        <div style="color:${done ? "#dfe6f4" : "#68758f"};font-size:8.5px;letter-spacing:1.2px;text-transform:uppercase;padding-top:7px">${escapeHtml(
          s.label
        )}</div>
      </td>`;
    })
    .join("");

  /* ---------- bank / cash ---------- */
  const bankBlock = wantsTransfer
    ? `
    <tr><td style="padding:0 24px 0">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background:#121a30;border:1px solid #2a3450">
        <tr>
          <td width="3" bgcolor="#ffd444" style="width:3px;background:#ffd444;font-size:0;line-height:0">&nbsp;</td>
          <td style="padding:16px 18px">
            <div style="color:#ffd444;font-size:9px;letter-spacing:2.6px;text-transform:uppercase">Pay by bank transfer</div>
            ${
              bank
                ? `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;padding-top:10px;font-size:12.5px;color:#dfe6f4">
                     <tr><td style="padding:4px 16px 4px 0;color:#8b9ab5">Bank</td><td style="padding:4px 0">${escapeHtml(
                       [settings.bankName, settings.bankBranch].filter(Boolean).join(" · ")
                     )}</td></tr>
                     <tr><td style="padding:4px 16px 4px 0;color:#8b9ab5">Account name</td><td style="padding:4px 0">${escapeHtml(
                       settings.bankAccountName
                     )}</td></tr>
                     <tr><td style="padding:4px 16px 4px 0;color:#8b9ab5">Account number</td><td style="padding:4px 0;color:#ffffff;font-weight:bold">${escapeHtml(
                       settings.bankAccountNumber
                     )}</td></tr>
                     <tr><td style="padding:4px 16px 4px 0;color:#8b9ab5">Amount</td><td style="padding:4px 0;color:#ffffff;font-weight:bold">${money(
                       order.total
                     )}</td></tr>
                     <tr><td style="padding:4px 16px 4px 0;color:#8b9ab5">Reference</td><td style="padding:4px 0;color:#ffd444;font-weight:bold">${escapeHtml(
                       order.reference
                     )}</td></tr>
                   </table>
                   <div style="color:#8b9ab5;font-size:11.5px;line-height:1.6;padding-top:10px">
                     Upload the slip from your order page${
                       wa ? `, or WhatsApp it to <a href="https://wa.me/${wa}" style="color:#ffd444;text-decoration:none">+${wa}</a>` : ""
                     }. We pack it the moment it clears.
                   </div>`
                : `<div style="color:#c3cde0;font-size:12.5px;line-height:1.65;padding-top:8px">
                     The school has not published a bank account yet. The office will call you to arrange payment — nothing is owed until then.
                   </div>`
            }
          </td>
        </tr>
      </table>
    </td></tr>`
    : "";

  const paidNote = paid
    ? `<tr><td style="padding:0 24px">
         <div style="color:#9fe3bd;font-size:12px;line-height:1.6;padding:10px 0">
           ${escapeHtml(paidSentence(order))} Keep the attached invoice for your records.
         </div>
       </td></tr>`
    : "";

  const addressBlock = pickup
    ? `<div style="color:#e4eaf5;font-size:12.5px;line-height:1.7">
         <span style="color:#8b9ab5">Collect from</span><br>
         <strong>The school shop</strong> · St. Thomas&rsquo; College, Matale<br>
         <span style="color:#8b9ab5">${escapeHtml(settings.pickupNote)}</span>
       </div>`
    : `<div style="color:#e4eaf5;font-size:12.5px;line-height:1.7">
         <span style="color:#8b9ab5">Deliver to</span><br>
         <strong>${escapeHtml(order.name)}</strong><br>
         ${escapeHtml(order.addressLine)}<br>
         ${escapeHtml([order.city, order.district, order.postal].filter(Boolean).join(", "))}<br>
         ${escapeHtml(order.phone)}
       </div>`;

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#04060d;font-family:Arial,Helvetica,sans-serif">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">Order ${escapeHtml(
    order.reference
  )} · ${escapeHtml(heading)} · ${money(order.total)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#04060d;padding:28px 12px">
 <tr><td align="center">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#0a1224;border-collapse:collapse">

   <!-- masthead: the crest, the school, on navy -->
   <tr><td bgcolor="#0a1224" align="center" style="padding:34px 30px 24px">
     <table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 auto">
       <tr><td width="88" height="88" align="center" valign="middle" bgcolor="#ffffff"
               style="width:88px;height:88px;background:#ffffff;border-radius:44px">
         ${
           assets.logo
             ? `<img src="cid:brand-logo" alt="St. Thomas' College crest" width="72" height="72"
                  style="display:block;margin:0 auto;width:72px;height:72px;object-fit:contain;border:0;outline:none">`
             : `<div style="width:88px;height:88px;line-height:88px;color:#0a1224;font-family:Georgia,'Times New Roman',serif;font-size:22px;letter-spacing:2px">STC</div>`
         }
       </td></tr>
     </table>
     <div style="color:#ffffff;font-size:21px;letter-spacing:4px;text-transform:uppercase;font-family:Georgia,'Times New Roman',serif;padding-top:16px;line-height:1.3">St. Thomas&rsquo; College</div>
     <div style="color:#ffd444;font-size:9px;letter-spacing:6px;text-transform:uppercase;padding-top:8px">The Thomian Store &middot; Matale</div>
   </td></tr>

   <!-- the gold tile: what happened, to which order -->
   <tr><td style="background:#0a1224;padding:0 16px">
     <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background:#ffd444">
       <tr><td style="padding:20px 24px 18px">
         <div style="color:#5c4a00;font-size:9px;letter-spacing:3px;text-transform:uppercase">${escapeHtml(
           longDate(order.createdAt)
         )}</div>
         <div style="color:#0a1224;font-size:26px;line-height:1.2;font-family:Georgia,'Times New Roman',serif;padding-top:7px">${escapeHtml(
           heading
         )}</div>
         <div style="color:#0a1224;font-size:11px;letter-spacing:2.4px;text-transform:uppercase;padding-top:9px">
           Order ${escapeHtml(order.reference)}
         </div>
       </td></tr>
     </table>
   </td></tr>

   <!-- the message -->
   <tr><td style="background:#0a1224;padding:12px 16px 0">
     <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background:#121a30">
       <tr><td style="padding:20px 24px;color:#e4eaf5;font-size:13.5px;line-height:1.75">
         Hello ${escapeHtml(order.name.split(" ")[0] || "there")},<br>
         <span style="color:#c3cde0">${escapeHtml(line)}</span>
       </td></tr>
     </table>
   </td></tr>

   <!-- what was bought -->
   <tr><td style="background:#0a1224;padding:22px 24px 0">
     <div style="color:#9fb0cc;font-size:9px;letter-spacing:3px;text-transform:uppercase;padding-bottom:4px">
       ${items} item${items === 1 ? "" : "s"} in this order
     </div>
     <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
       ${itemRows}
     </table>
   </td></tr>

   <!-- totals, three across -->
   <tr><td style="background:#0a1224;padding:20px 24px 0">
     <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#060a16;border-top:1px solid #2a3450;border-bottom:1px solid #2a3450;border-collapse:collapse">
       <tr>
         ${cell("Items", String(items), "in the bag", true)}
         ${cell(pickup ? "Collection" : "Delivery", order.delivery === 0 ? "Free" : money(order.delivery), pickup ? "at the school" : "to your door")}
         ${cell("Total", money(order.total), order.payment === "transfer" ? "bank transfer" : "cash")}
       </tr>
     </table>
   </td></tr>

   <!-- the journey -->
   <tr><td style="background:#0a1224;padding:22px 24px 0">
     <div style="color:#9fb0cc;font-size:9px;letter-spacing:3px;text-transform:uppercase;padding-bottom:12px">Where it is</div>
     <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
       <tr>${progressCells}</tr>
     </table>
   </td></tr>

   <!-- where it goes -->
   <tr><td style="background:#0a1224;padding:22px 24px 0">
     <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background:#121a30">
       <tr><td style="padding:16px 18px">${addressBlock}</td></tr>
     </table>
   </td></tr>

   ${paidNote}
   ${bankBlock}

   <!-- the invoice, attached -->
   <tr><td style="padding:18px 24px 0">
     <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background:#0a1224;border:1px dashed #3a4766">
       <tr><td style="padding:14px 18px;color:#c3cde0;font-size:12px;line-height:1.65">
         <span style="color:#ffd444;font-size:9px;letter-spacing:2.4px;text-transform:uppercase">Attached</span><br>
         Your invoice is attached as a PDF &mdash; <span style="color:#ffffff">invoice-${escapeHtml(
           order.reference
         )}.pdf</span>. It carries the crest, every item with its photograph, the totals and a QR code back to the order.
       </td></tr>
     </table>
   </td></tr>

   <!-- one wide, solid button -->
   <tr><td style="background:#0a1224;padding:24px 0 0">
     <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
       <tr><td align="center" bgcolor="#ffd444" style="background:#ffd444">
         <a href="${escapeHtml(
           url
         )}" style="display:block;padding:20px 24px;color:#04060d;font-size:11px;font-weight:bold;letter-spacing:3.5px;text-transform:uppercase;text-decoration:none">View your order</a>
       </td></tr>
     </table>
   </td></tr>

   <tr><td style="background:#0a1224;padding:16px 24px 0;text-align:center">
     <a href="${escapeHtml(
       accountUrl
     )}" style="color:#9fb0cc;font-size:11px;letter-spacing:1.6px;text-transform:uppercase;text-decoration:none">All my orders &rarr;</a>
   </td></tr>

   <!-- footer -->
   <tr><td style="background:#04060d;border-top:1px solid #1d2740;padding:24px;color:#8b9ab5;font-size:11.5px;line-height:1.75;text-align:center">
     The Thomian Store &middot; St. Thomas&rsquo; College, Matale &middot; Animo et Fide<br>
     You are receiving this because an order was placed with ${escapeHtml(
       order.email
     )}.<br>
     Questions? Reply to this email and the school office will see it.
   </td></tr>
  </table>

  <div style="max-width:600px;color:#8593ad;font-size:11px;padding-top:16px;text-align:center;line-height:1.6">
    Payment: ${order.payment === "transfer" ? "bank transfer" : "cash"} &middot; ${
      pickup ? "collect at the school shop" : "delivered across Sri Lanka"
    }
  </div>
 </td></tr>
</table>
</body></html>`;

  const text = [
    `THE THOMIAN STORE — ST. THOMAS' COLLEGE, MATALE`,
    `${heading} · Order ${order.reference} · ${longDate(order.createdAt)}`,
    "",
    `Hello ${order.name.split(" ")[0] || "there"},`,
    line,
    "",
    ...order.items.map(
      (i) =>
        `· ${i.qty} × ${i.name}${i.variant ? ` (${i.variant})` : ""} — ${money(i.price * i.qty)}`
    ),
    "",
    `Items: ${money(order.subtotal)}`,
    `${pickup ? "Collection" : "Delivery"}: ${order.delivery === 0 ? "Free" : money(order.delivery)}`,
    `Total: ${money(order.total)}`,
    "",
    pickup
      ? `Collect from the school shop. ${settings.pickupNote}`
      : `Deliver to: ${order.name}, ${order.addressLine}, ${order.city}, ${order.district} ${order.postal}. ${order.phone}`,
    ...(wantsTransfer && bank
      ? [
          "",
          "Pay by bank transfer:",
          `${settings.bankName} — ${settings.bankBranch}`,
          settings.bankAccountName,
          `Account: ${settings.bankAccountNumber}`,
          `Amount: ${money(order.total)}`,
          `Reference: ${order.reference}`,
        ]
      : []),
    "",
    `Your invoice is attached: invoice-${order.reference}.pdf`,
    "",
    `Your order: ${url}`,
    `All your orders: ${accountUrl}`,
  ]
    .filter((l) => l !== "")
    .join("\n");

  return { subject, html, text };
}

const RESEND_TIMEOUT_MS = 15_000;
const RETRY_DELAY_MS = 700;

/**
 * The whole send, bounded.
 *
 * Nodemailer's own timeouts bound each phase of a conversation, not the DNS lookup
 * in front of it: a mail host whose name does not resolve can hold a socket for
 * minutes, and a server action that waits for it holds the page with it. Twelve
 * seconds is longer than a healthy send and shorter than anybody's patience; past
 * it the attempt is written to the mail log as failed and the office moves on.
 */
const SEND_DEADLINE_MS = 12_000;

function withDeadline<T>(work: Promise<T>, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), SEND_DEADLINE_MS);
    work
      .then((value) => resolve(value))
      .catch(() => resolve(fallback))
      .finally(() => clearTimeout(timer));
  });
}

function worthRetrying(error: string): boolean {
  return /ETIMEDOUT|ECONNRESET|ECONNREFUSED|EPIPE|EAI_AGAIN|ENOTFOUND|socket|timed? ?out|hang ?up|429|rate limit|\b50[0234]\b/i.test(
    error
  );
}

function fromAddress(): string {
  const raw = (process.env.MAIL_FROM ?? "").trim();
  if (!raw) return "The Thomian Store <store@stcmatale.lk>";
  return /</.test(raw) ? raw : `The Thomian Store <${raw}>`;
}

type Attachment = {
  filename: string;
  content: Buffer;
  contentType: string;
  /** Present only for inline parts — the `cid:` the HTML refers to. */
  cid?: string;
};

/**
 * Sends one order email, and writes what happened into the shared mail log.
 *
 * Never throws: an order that could not be emailed is still an order, and the
 * caller is usually a background task where a throw would only be logged.
 */
export async function sendOrderEmail(
  reference: string,
  kind: OrderMailKind
): Promise<OrderMailResult> {
  const order = await getOrder(reference);
  if (!order) return { sent: false, reason: "failed", error: "No order with that reference." };

  const [settings, assets] = await Promise.all([getOrderSettings(), loadAssets(order)]);
  const built = buildMail(order, kind, settings, assets);

  /** The bill travels with the sale, and with the receipt. Not with every update. */
  const wantsInvoice = kind === "placed" || kind === "pending" || kind === "paid";
  let invoice: { bytes: Uint8Array; filename: string } | null = null;
  if (wantsInvoice) {
    invoice = await invoiceForOrder(order).catch((err) => {
      console.error("[orders] invoice could not be drawn:", errorMessage(err));
      return null;
    });
  }

  const attachments: Attachment[] = [];
  if (assets.logo) {
    attachments.push({
      filename: "brand-logo.png",
      content: assets.logo.content,
      contentType: "image/png",
      cid: "brand-logo",
    });
  }
  for (const [, asset] of assets.items) {
    attachments.push({
      filename: asset.image.filename,
      content: asset.image.content,
      contentType: asset.image.contentType,
      cid: asset.cid,
    });
  }
  if (invoice) {
    attachments.push({
      filename: invoice.filename,
      content: Buffer.from(invoice.bytes),
      contentType: "application/pdf",
    });
  }

  const record = async (result: OrderMailResult): Promise<OrderMailResult> => {
    await recordMailAttempt({
      reference: order.reference,
      codes: "",
      to: order.email,
      subject: built.subject,
      kind: "order",
      status: result.sent ? "sent" : result.reason === "not-configured" ? "skipped" : "failed",
      provider: result.sent ? result.provider : "",
      messageId: result.sent ? result.id : "",
      error: result.sent
        ? ""
        : result.reason === "not-configured"
          ? "No mail transport configured (RESEND_API_KEY or SMTP_HOST)."
          : (result.error ?? "Send failed."),
    });
    return result;
  };

  const attempt = async (): Promise<OrderMailResult> => {
    const resendKey = process.env.RESEND_API_KEY;
    if (resendKey) {
      try {
        const res = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            authorization: `Bearer ${resendKey}`,
            "content-type": "application/json",
          },
          signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
          body: JSON.stringify({
            from: fromAddress(),
            to: [order.email],
            subject: built.subject,
            html: built.html,
            text: built.text,
            attachments: attachments.map((a) => ({
              filename: a.filename,
              content: a.content.toString("base64"),
              content_type: a.contentType,
              ...(a.cid ? { content_id: a.cid } : {}),
            })),
          }),
        });
        if (!res.ok) {
          const detail = await res.text();
          return { sent: false, reason: "failed", error: `Resend ${res.status}: ${detail.slice(0, 300)}` };
        }
        const json = (await res.json()) as { id?: string };
        return { sent: true, provider: "resend", id: json.id ?? "" };
      } catch (err) {
        return { sent: false, reason: "failed", error: errorMessage(err) };
      }
    }

    if (process.env.SMTP_HOST) {
      const transport: Transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT ?? 587),
        secure: process.env.SMTP_SECURE === "1",
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 20_000,
        auth:
          process.env.SMTP_USER && process.env.SMTP_PASS
            ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
            : undefined,
      });
      try {
        const info = await transport.sendMail({
          from: fromAddress(),
          to: order.email,
          subject: built.subject,
          text: built.text,
          html: built.html,
          attachments: attachments.map((a) => ({
            filename: a.filename,
            content: a.content,
            contentType: a.contentType,
            ...(a.cid ? { cid: a.cid } : {}),
          })),
        });
        return { sent: true, provider: "smtp", id: info.messageId ?? "" };
      } catch (err) {
        return { sent: false, reason: "failed", error: errorMessage(err) };
      } finally {
        transport.close();
      }
    }

    console.log(
      `[orders] email not configured — would have sent ${kind} for ${order.reference} to ${order.email}, with ${attachments.length} attachment(s)`
    );
    return { sent: false, reason: "not-configured" };
  };

  const timedOut: OrderMailResult = {
    sent: false,
    reason: "failed",
    error: `The mail server did not answer within ${Math.round(SEND_DEADLINE_MS / 1000)} seconds.`,
  };

  const first = await withDeadline(attempt(), timedOut);
  if (first.sent || first.reason === "not-configured") return record(first);
  // A timeout is not worth a second twelve seconds; a refused connection is.
  if (first === timedOut) return record(first);
  if (!worthRetrying(first.error ?? "")) return record(first);

  await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
  const second = await withDeadline(attempt(), timedOut);
  if (second.sent) return record(second);
  return record({
    sent: false,
    reason: "failed",
    error: `${first.error ?? "Send failed."} (tried twice)`,
  });
}

/**
 * The confirmation as the buyer receives it, for the office to look at.
 *
 * "What did they actually get?" is a support question with no good answer when
 * the answer is a screenshot from somebody's phone. This rebuilds the exact mail
 * — same HTML, same inline parts, same attached invoice — behind the admin
 * cookie, so the office can read what the parent is reading and print it if the
 * parent rings.
 */
export async function previewOrderEmail(
  reference: string,
  /** `null` = whatever the order's own status is now, which is the mail that matters. */
  kind?: OrderMailKind | null
): Promise<{ subject: string; html: string; attachments: { filename: string; contentType: string; bytes: number }[] } | null> {
  const order = await getOrder(reference);
  if (!order) return null;

  // Defaulting to "placed" printed "Waiting for payment" over an order the office
  // had already marked paid — a preview that argues with its own progress strip.
  const mailKind: OrderMailKind = kind ?? (order.status === "pending" ? "placed" : order.status);

  const [settings, assets] = await Promise.all([getOrderSettings(), loadAssets(order)]);
  const built = buildMail(order, mailKind, settings, assets);

  // A browser cannot resolve `cid:` — the preview would show every photograph as
  // its alt text, which is exactly what the office would then think the buyer
  // got. The same bytes are pasted in as data URIs instead, so what the office
  // sees here is the message as Gmail and Outlook draw it. The send path is
  // untouched: it still travels as real inline parts, because data URIs are
  // stripped by Outlook and bloated in Gmail.
  const html = inlineAsDataUris(built.html, assets);

  const attachments: { filename: string; contentType: string; bytes: number }[] = [];
  if (assets.logo) {
    attachments.push({ filename: "brand-logo.png", contentType: "image/png", bytes: assets.logo.content.length });
  }
  for (const [, asset] of assets.items) {
    attachments.push({
      filename: asset.image.filename,
      contentType: asset.image.contentType,
      bytes: asset.image.content.length,
    });
  }
  if (mailKind === "placed" || mailKind === "pending" || mailKind === "paid") {
    const invoice = await invoiceForOrder(order).catch(() => null);
    if (invoice) {
      attachments.push({
        filename: invoice.filename,
        contentType: "application/pdf",
        bytes: invoice.bytes.length,
      });
    }
  }

  return { subject: built.subject, html, attachments };
}

/** `cid:item-1` → `data:image/jpeg;base64,…`, for the preview only. */
function inlineAsDataUris(html: string, assets: Assets): string {
  const parts = new Map<string, LocalImage>();
  if (assets.logo) parts.set("brand-logo", assets.logo);
  for (const [, asset] of assets.items) parts.set(asset.cid, asset.image);

  return html.replace(/cid:([a-z0-9-]+)/gi, (whole, id: string) => {
    const image = parts.get(id);
    if (!image) return whole;
    return `data:${image.contentType};base64,${image.content.toString("base64")}`;
  });
}
