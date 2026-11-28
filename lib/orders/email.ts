import nodemailer, { type Transporter } from "nodemailer";
import { errorMessage } from "../errors";
import { recordMailAttempt } from "../tickets/mail-log";
import { getOrderSettings, hasBankDetails, whatsappDigits } from "../order-settings";
import { getOrder, STATUS_LABEL, type Order, type OrderStatus } from "../orders";
import { orderUrl } from "./sign";

/**
 * The shop's own email: "we have your order", and then "it is on its way".
 *
 * Deliberately a separate file from the ticket mail. A ticket is a designed
 * object with a QR pasted into it; an order is a list of things and a total, and
 * pretending they are the same template produces a receipt that looks like a
 * boarding pass. What they *do* share is the delivery machinery — the same
 * transport, the same timeouts, the same one retry, the same `email_log` table —
 * because "the school's mail is not arriving" has to be answerable in one place.
 */

export type OrderMailResult =
  | { sent: true; provider: "resend" | "smtp"; id: string }
  | { sent: false; reason: "not-configured" | "failed"; error?: string };

export type OrderMailKind = "placed" | OrderStatus;

const lkr = (n: number) => `LKR ${n.toLocaleString("en-LK")}`;

const SUBJECT: Record<OrderMailKind, (ref: string) => string> = {
  placed: (ref) => `Order ${ref} received · The Thomian Store`,
  pending: (ref) => `Order ${ref} received · The Thomian Store`,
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
    return "Thanks — we have your order. Send the bank transfer and upload the slip, and we will pack it as soon as it clears.";
  }
  if (order.fulfilment === "pickup") {
    return "Thanks — we have your order. Pay at the counter when you collect it.";
  }
  return "Thanks — we have your order. Pay the courier when it arrives.";
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!
  );
}

type BuiltMail = { subject: string; html: string; text: string };

function buildMail(
  order: Order,
  kind: OrderMailKind,
  settings: Awaited<ReturnType<typeof getOrderSettings>>
): BuiltMail {
  const url = orderUrl(order.reference);
  const subject = SUBJECT[kind](order.reference);
  const line = statusLine(order, kind);
  const pickup = order.fulfilment === "pickup";
  const wantsTransfer = order.payment === "transfer" && order.status === "pending";
  const bank = hasBankDetails(settings);
  const wa = whatsappDigits(settings.whatsapp);

  const itemRows = order.items
    .map(
      (i) => `
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #e7e9ee;font-size:14px;color:#111827">
          ${escapeHtml(i.name)}
          ${i.variant ? `<span style="color:#6b7280"> · ${escapeHtml(i.variant)}</span>` : ""}
        </td>
        <td style="padding:10px 0;border-bottom:1px solid #e7e9ee;font-size:14px;color:#6b7280;text-align:center;width:48px">
          ${i.qty}
        </td>
        <td style="padding:10px 0;border-bottom:1px solid #e7e9ee;font-size:14px;color:#111827;text-align:right;white-space:nowrap">
          ${lkr(i.price * i.qty)}
        </td>
      </tr>`
    )
    .join("");

  const rowsHtml = `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
      ${itemRows}
      <tr>
        <td colspan="2" style="padding:12px 0 4px;font-size:13px;color:#6b7280">Subtotal</td>
        <td style="padding:12px 0 4px;font-size:13px;color:#111827;text-align:right">${lkr(order.subtotal)}</td>
      </tr>
      <tr>
        <td colspan="2" style="padding:4px 0;font-size:13px;color:#6b7280">${pickup ? "Collect at the school shop" : "Delivery"}</td>
        <td style="padding:4px 0;font-size:13px;color:#111827;text-align:right">${order.delivery === 0 ? "Free" : lkr(order.delivery)}</td>
      </tr>
      <tr>
        <td colspan="2" style="padding:12px 0;border-top:2px solid #111827;font-size:15px;font-weight:700;color:#111827">Total</td>
        <td style="padding:12px 0;border-top:2px solid #111827;font-size:15px;font-weight:700;color:#111827;text-align:right">${lkr(order.total)}</td>
      </tr>
    </table>`;

  const addressBlock = pickup
    ? `<p style="margin:0 0 6px;font-size:13px;color:#111827"><strong>Collect from:</strong> the school shop</p>
       <p style="margin:0;font-size:13px;color:#5b6472">${escapeHtml(settings.pickupNote)}</p>`
    : `<p style="margin:0 0 6px;font-size:13px;color:#111827"><strong>Deliver to:</strong></p>
       <p style="margin:0;font-size:13px;color:#5b6472">
         ${escapeHtml(order.name)}<br>
         ${escapeHtml(order.addressLine)}<br>
         ${escapeHtml([order.city, order.district, order.postal].filter(Boolean).join(", "))}<br>
         ${escapeHtml(order.phone)}
       </p>`;

  const bankBlock = wantsTransfer
    ? `
    <div style="margin:22px 0 0;border:1px solid #e7e9ee;border-radius:14px;padding:18px 20px;background:#fafbfc">
      <p style="margin:0 0 10px;font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:#6b7280">
        Pay by bank transfer
      </p>
      ${
        bank
          ? `<table role="presentation" cellpadding="0" cellspacing="0" style="font-size:13px;color:#111827">
               <tr><td style="padding:2px 12px 2px 0;color:#6b7280">Bank</td><td>${escapeHtml(settings.bankName)}</td></tr>
               <tr><td style="padding:2px 12px 2px 0;color:#6b7280">Branch</td><td>${escapeHtml(settings.bankBranch)}</td></tr>
               <tr><td style="padding:2px 12px 2px 0;color:#6b7280">Account name</td><td>${escapeHtml(settings.bankAccountName)}</td></tr>
               <tr><td style="padding:2px 12px 2px 0;color:#6b7280">Account no.</td><td><strong>${escapeHtml(settings.bankAccountNumber)}</strong></td></tr>
               <tr><td style="padding:2px 12px 2px 0;color:#6b7280">Amount</td><td><strong>${lkr(order.total)}</strong></td></tr>
               <tr><td style="padding:2px 12px 2px 0;color:#6b7280">Reference</td><td><strong>${order.reference}</strong></td></tr>
             </table>`
          : `<p style="margin:0;font-size:13px;color:#5b6472">The office will send the account details.</p>`
      }
      <p style="margin:14px 0 0;font-size:13px;color:#5b6472">
        Please put <strong>${order.reference}</strong> in the transfer reference, then upload the slip on your order page${
          wa ? ` — or send it to us on WhatsApp` : ""
        }.
      </p>
    </div>`
    : "";

  const waBlock =
    wa && wantsTransfer
      ? `<p style="margin:14px 0 0;font-size:13px;color:#5b6472">
           WhatsApp the slip to <a href="https://wa.me/${wa}" style="color:#0b57d0">+${wa}</a>.
         </p>`
      : "";

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#f2f3f5;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2f3f5;padding:28px 12px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:18px;overflow:hidden">
        <tr>
          <td style="background:#0a1224;padding:26px 28px 22px">
            <p style="margin:0 0 8px;font-size:10px;letter-spacing:.26em;text-transform:uppercase;color:#ffd444">
              The Thomian Store
            </p>
            <p style="margin:0;font-size:13px;color:rgba(255,255,255,.62)">St. Thomas' College · Matale</p>
            <p style="margin:16px 0 0;font-size:20px;font-weight:700;color:#ffffff;letter-spacing:-.01em">
              ${escapeHtml(STATUS_LABEL[kind === "placed" ? "pending" : kind])}
            </p>
            <p style="margin:6px 0 0;font-size:13px;color:rgba(255,255,255,.72)">Order ${order.reference}</p>
          </td>
        </tr>
        <tr><td style="height:4px;background:#ffd444"></td></tr>
        <tr>
          <td style="padding:26px 28px 8px">
            <p style="margin:0 0 6px;font-size:16px;color:#111827">Hello ${escapeHtml(order.name.split(" ")[0] || order.name)},</p>
            <p style="margin:0;font-size:14px;line-height:1.6;color:#3f4650">${escapeHtml(line)}</p>
          </td>
        </tr>
        <tr><td style="padding:18px 28px 0">${rowsHtml}</td></tr>
        <tr><td style="padding:20px 28px 0">${addressBlock}</td></tr>
        <tr><td style="padding:0 28px">${bankBlock}${waBlock}</td></tr>
        <tr>
          <td style="padding:24px 28px 30px">
            <a href="${url}" style="display:inline-block;background:#ffd444;color:#111827;text-decoration:none;font-weight:700;font-size:13px;letter-spacing:.04em;padding:14px 22px;border-radius:999px">
              View this order
            </a>
            <p style="margin:18px 0 0;font-size:12px;line-height:1.6;color:#8a919c">
              Keep this email — the button is the only way back to the order's own page.
              Questions? Reply here and the school office will see it.
            </p>
          </td>
        </tr>
      </table>
      <p style="margin:16px 0 0;font-size:11px;color:#98a0ab">
        The Thomian Store · St. Thomas' College, Matale · This message was sent because an order was placed with ${escapeHtml(order.email)}.
      </p>
    </td></tr>
  </table>
</body></html>`;

  const text = [
    `The Thomian Store — order ${order.reference}`,
    STATUS_LABEL[kind === "placed" ? "pending" : kind],
    "",
    line,
    "",
    ...order.items.map((i) => `· ${i.qty} × ${i.name}${i.variant ? ` (${i.variant})` : ""} — ${lkr(i.price * i.qty)}`),
    "",
    `Subtotal: ${lkr(order.subtotal)}`,
    `${pickup ? "Collection" : "Delivery"}: ${order.delivery === 0 ? "Free" : lkr(order.delivery)}`,
    `Total: ${lkr(order.total)}`,
    "",
    pickup ? `Collect from the school shop. ${settings.pickupNote}` : `Deliver to: ${order.addressLine}, ${order.city}, ${order.district} ${order.postal}. ${order.phone}`,
    wantsTransfer && bank
      ? [
          "",
          "Pay by bank transfer:",
          `${settings.bankName} — ${settings.bankBranch}`,
          `${settings.bankAccountName}`,
          `Account: ${settings.bankAccountNumber}`,
          `Amount: ${lkr(order.total)}`,
          `Reference: ${order.reference}`,
        ].join("\n")
      : "",
    "",
    `Your order: ${url}`,
  ]
    .filter((line) => line !== "")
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

  const settings = await getOrderSettings();
  const built = buildMail(order, kind, settings);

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
        });
        return { sent: true, provider: "smtp", id: info.messageId ?? "" };
      } catch (err) {
        return { sent: false, reason: "failed", error: errorMessage(err) };
      } finally {
        transport.close();
      }
    }

    console.log(
      `[orders] email not configured — would have sent ${kind} for ${order.reference} to ${order.email}`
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
