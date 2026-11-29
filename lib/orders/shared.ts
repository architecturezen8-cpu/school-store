/**
 * The parts of an order that a browser is allowed to know.
 *
 * This file has no database import and never will: the checkout is a client
 * component, and the moment it tries to import `lib/orders.ts` the bundler drags
 * `pg` — and `util/types`, and pg's whole ESM dance — into the browser bundle and
 * the build fails. So the vocabulary lives here (statuses, labels, districts,
 * the delivery arithmetic, the settings shape) and the queries live next door in
 * `lib/orders.ts`. One import either way: `lib/orders.ts` re-exports all of this.
 */

import { z } from "zod";

export type OrderSettings = {
  bankName: string;
  bankBranch: string;
  bankAccountName: string;
  bankAccountNumber: string;
  /** Digits only, international form: 9477… The checkout builds a wa.me link. */
  whatsapp: string;
  /** Where and when to collect, in the school's words. */
  pickupNote: string;
  deliveryFee: number;
  freeOver: number;
  /** Hours an unpaid transfer keeps its stock. 0 = never expires. */
  holdHours: number;
  /**
   * The facts printed in the invoice's footer band: how to reach the shop and
   * where to find it online. Separated from the bank account because a school
   * changes its Facebook page in a term and its bank account in a decade.
   */
  contactPhone: string;
  contactEmail: string;
  contactSite: string;
  contactFacebook: string;
  contactInstagram: string;
};

/**
 * What a shop that has never been configured may assume.
 *
 * The money shape is a real default — a delivery fee has to be some number, and
 * 400/5,000 is what the office agreed. The *account* is deliberately empty.
 *
 * A demo account number here would be shown to parents on a live site as the
 * place to send money, and somebody would transfer two thousand rupees into it.
 * "No account yet" is the only safe value: the checkout then offers cash only
 * and the admin card says what to do about it.
 */
export const DEFAULT_ORDER_SETTINGS: OrderSettings = {
  bankName: "",
  bankBranch: "",
  bankAccountName: "",
  bankAccountNumber: "",
  whatsapp: "",
  pickupNote:
    "Collect from the school shop, weekdays 8.00 a.m. – 3.00 p.m. Bring the order reference.",
  deliveryFee: 400,
  freeOver: 5000,
  holdHours: 48,
  // The college's own switchboard and page — public facts, not shop data. The
  // Instagram line is blank because there is no verified account to print; an
  // invented handle on a school's invoice is worse than one line fewer.
  contactPhone: "+94 66 222 2523",
  contactEmail: "stcmatale1873@gmail.com",
  contactSite: "stcmatale.lk",
  contactFacebook: "facebook.com/St.ThomasMatale",
  contactInstagram: "",
};

/** Digits only, so a number typed with spaces or a plus still makes a wa.me link. */
export function whatsappDigits(raw: string): string {
  return (raw ?? "").replace(/[^\d]/g, "");
}

/** Is there an account worth showing a buyer? A blank form is not an account. */
export function hasBankDetails(s: OrderSettings): boolean {
  return Boolean(s.bankAccountNumber.trim() && s.bankName.trim());
}

export const FULFILMENTS = ["delivery", "pickup"] as const;
export const PAYMENT_METHODS = ["cod", "transfer"] as const;
export type Fulfilment = (typeof FULFILMENTS)[number];
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/**
 * The statuses an order can be in, in the order they happen.
 *
 * `ready` and `collected` exist because a school-shop order is usually walked
 * out of the building rather than couriered: "shipped" on a cap that is waiting
 * in a drawer behind the counter is a lie the parent has to decode.
 */
export const ORDER_STATUSES = [
  "pending",
  "paid",
  "packed",
  "ready",
  "shipped",
  "delivered",
  "collected",
  "cancelled",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** What the buyer is told it means. */
export const STATUS_LABEL: Record<OrderStatus, string> = {
  pending: "Waiting for payment",
  paid: "Payment received",
  packed: "Packed",
  ready: "Ready to collect",
  shipped: "On the way",
  delivered: "Delivered",
  collected: "Collected",
  cancelled: "Cancelled",
};

export const PAYMENT_LABEL: Record<PaymentMethod, string> = {
  cod: "Cash on delivery",
  transfer: "Bank transfer",
};

/** Sri Lankan districts, for the courier's sake. Sorted, because a dropdown is. */
export const DISTRICTS = [
  "Ampara",
  "Anuradhapura",
  "Badulla",
  "Batticaloa",
  "Colombo",
  "Galle",
  "Gampaha",
  "Hambantota",
  "Jaffna",
  "Kalutara",
  "Kandy",
  "Kegalle",
  "Kilinochchi",
  "Kurunegala",
  "Mannar",
  "Matale",
  "Matara",
  "Monaragala",
  "Mullaitivu",
  "Nuwara Eliya",
  "Polonnaruwa",
  "Puttalam",
  "Ratnapura",
  "Trincomalee",
  "Vavuniya",
] as const;

export const cartLineSchema = z.object({
  slug: z.string().min(1).max(120),
  qty: z.number().int().min(1).max(99),
  variant: z.string().max(80).optional().default(""),
  /** Which shelf cell this line came from — the pair stock is counted by. */
  colour: z.string().max(60).optional().default(""),
  size: z.string().max(60).optional().default(""),
});

export const createOrderSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(200),
  phone: z.string().trim().min(7).max(40),
  note: z.string().trim().max(500).optional().default(""),
  fulfilment: z.enum(FULFILMENTS).default("delivery"),
  payment: z.enum(PAYMENT_METHODS).default("cod"),
  addressLine: z.string().trim().max(200).optional().default(""),
  city: z.string().trim().max(80).optional().default(""),
  district: z.string().trim().max(60).optional().default(""),
  postal: z.string().trim().max(20).optional().default(""),
  items: z.array(cartLineSchema).min(1).max(40),
});

export type CreateOrderInput = z.infer<typeof createOrderSchema>;

export type OrderItem = {
  slug: string;
  name: string;
  price: number;
  qty: number;
  variant: string;
  colour: string;
  size: string;
};

export type Order = {
  reference: string;
  email: string;
  name: string;
  phone: string;
  status: OrderStatus;
  subtotal: number;
  delivery: number;
  total: number;
  createdAt: string;
  items: OrderItem[];
  fulfilment: Fulfilment;
  payment: PaymentMethod;
  addressLine: string;
  city: string;
  district: string;
  postal: string;
  note: string;
  /** Path under public/ of the transfer slip, or "". */
  proof: string;
  paidAt: string | null;
  paidVia: string;
  holdUntil: string | null;
};

export type OrderEvent = { status: string; message: string; created_at: string };

/**
 * Free delivery over a threshold is a shop policy, and the numbers now live in
 * settings rather than in this file — see `lib/order-settings.ts`. Pickup is
 * always free, which is the whole point of walking to the school.
 */
export function deliveryFor(
  subtotal: number,
  fulfilment: Fulfilment,
  settings: Pick<OrderSettings, "deliveryFee" | "freeOver">
): number {
  if (fulfilment === "pickup" || subtotal <= 0) return 0;
  if (settings.freeOver > 0 && subtotal >= settings.freeOver) return 0;
  return settings.deliveryFee;
}

/** "STC-01042" — the same shape the sequence produces. */
export function looksLikeOrderReference(text: string): boolean {
  return /^STC-\d{5}$/i.test(text.trim());
}

/** Which statuses may follow this one. Nothing goes backwards except a cancel. */
const NEXT: Record<OrderStatus, OrderStatus[]> = {
  pending: ["paid", "cancelled"],
  paid: ["packed", "cancelled"],
  packed: ["ready", "shipped", "cancelled"],
  ready: ["collected", "cancelled"],
  shipped: ["delivered", "cancelled"],
  delivered: [],
  collected: [],
  cancelled: [],
};

export function canMove(from: OrderStatus, to: OrderStatus): boolean {
  return NEXT[from]?.includes(to) ?? false;
}

/** The buttons an order's status deserves, with the shop's own words on them. */
export function nextSteps(order: Pick<Order, "status" | "fulfilment">): {
  to: OrderStatus;
  label: string;
}[] {
  return (NEXT[order.status] ?? []).map((to) => {
    const pickup = order.fulfilment === "pickup";
    const label =
      to === "paid"
        ? "Payment received"
        : to === "packed"
          ? "Packed"
          : to === "ready"
            ? "Ready to collect"
            : to === "shipped"
              ? "Handed to the courier"
              : to === "delivered"
                ? "Delivered"
                : to === "collected"
                  ? "Collected at the school"
                  : "Cancel and return stock";
    // `shipped` only makes sense on a delivery, `ready`/`collected` only on a
    // pickup — the label list above is the whole matrix, this is the honesty.
    if (to === "shipped" && pickup) return null;
    if ((to === "ready" || to === "collected") && !pickup) return null;
    return { to, label };
  }).filter(Boolean) as { to: OrderStatus; label: string }[];
}

/**
 * Where the money went, in words.
 *
 * `paid_via` stores "office", "bank", "courier" — short values chosen for the
 * database, which read badly on a document a parent keeps ("Paid · office").
 */
export function paidViaPhrase(via: string): string {
  const how = (via ?? "").trim().toLowerCase();
  if (!how) return "";
  if (how === "office" || how === "counter" || how === "cash") return "at the school office";
  if (how === "bank" || how === "transfer" || how === "slip") return "by bank transfer";
  if (how === "courier") return "to the courier";
  return how;
}
