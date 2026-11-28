import { createHmac, timingSafeEqual } from "node:crypto";
import { ticketSecret } from "../tickets/sign";

/**
 * A link to one order, that only the buyer's email could have produced.
 *
 * The order page shows a name, an address and what somebody paid. A reference is
 * short and guessable on purpose — STC-01042 — so the reference alone must never
 * open it. The confirmation email carries the reference *and* this signature, and
 * the page checks both. It is the same idea as a ticket QR: an HMAC over the
 * thing being protected, keyed with the server's secret.
 *
 * The namespace is separate from tickets so a ticket signature can never open an
 * order, even though both use the same key.
 */

const SIGNATURE_LENGTH = 16;

export function signOrder(reference: string): string {
  return createHmac("sha256", ticketSecret())
    .update(`order:${reference.trim().toUpperCase()}`)
    .digest("base64url")
    .slice(0, SIGNATURE_LENGTH);
}

export function verifyOrderSignature(reference: string, signature: string): boolean {
  if (!signature) return false;
  const expected = signOrder(reference);
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Absolute URL for the email and the confirmation screen. */
export function orderUrl(reference: string): string {
  const base = (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");
  return `${base}/order/${encodeURIComponent(reference)}?t=${encodeURIComponent(signOrder(reference))}`;
}
