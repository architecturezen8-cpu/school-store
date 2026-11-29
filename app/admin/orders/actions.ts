"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { isAdmin } from "@/lib/admin/auth";
import {
  ORDER_STATUSES,
  STATUS_LABEL,
  expireUnpaidOrders,
  setOrderStatus,
  type OrderStatus,
} from "@/lib/orders";
import { sendOrderEmail, type OrderMailKind } from "@/lib/orders/email";
import { saveOrderSettings } from "@/lib/order-settings";

/**
 * The orders screen's writes.
 *
 * Every one of them ends in a redirect back with a word at the top, the same way
 * the rest of the admin reports: no silent success, no toast that has to be
 * trusted. Moving an order is the one action that also sends mail, so it waits
 * for the send — the office is looking at the screen and wants to know whether
 * the parent was told.
 */

async function requireAdmin() {
  if (!(await isAdmin())) redirect("/admin?error=session");
}

function backWith(where: string, ok: string | null, error: string | null = null): never {
  revalidatePath("/admin/orders");
  revalidatePath("/admin");
  const base = where || "/admin/orders";
  return error
    ? redirect(`${base}?error=${encodeURIComponent(error)}`)
    : redirect(`${base}?ok=${encodeURIComponent(ok ?? "Saved.")}`);
}

function isStatus(value: string): value is OrderStatus {
  return (ORDER_STATUSES as readonly string[]).includes(value);
}

/** "Payment received", "Packed", "Collected" — one button, one move. */
export async function moveOrderAction(formData: FormData) {
  await requireAdmin();
  const reference = String(formData.get("reference") ?? "").trim();
  const to = String(formData.get("to") ?? "").trim();
  const back = String(formData.get("back") ?? `/admin/orders/${encodeURIComponent(reference)}`);

  if (!reference || !isStatus(to)) backWith(back, null, "That is not a step an order can take.");

  const result = await setOrderStatus(reference, to, {
    paidVia: to === "paid" ? "office" : undefined,
  });
  if (!result.ok) backWith(back, null, result.error);

  // The smoke is out of the room before the post is sent: a mail server that is
  // slow today must not leave the office staring at a spinner. Whatever happened
  // to the email is on the email log, which the order page links to.
  after(() => sendOrderEmail(reference, to as OrderMailKind).catch(() => null));
  backWith(back, `${reference} is now “${STATUS_LABEL[to]}” — the buyer is being emailed.`);
}

/** Cancelling asks for a reason, because "cancelled" on its own answers nothing. */
export async function cancelOrderAction(formData: FormData) {
  await requireAdmin();
  const reference = String(formData.get("reference") ?? "").trim();
  const reason = String(formData.get("reason") ?? "").trim().slice(0, 300);
  const back = String(formData.get("back") ?? `/admin/orders/${encodeURIComponent(reference)}`);

  const result = await setOrderStatus(reference, "cancelled", {
    message: reason ? `Cancelled by the office — ${reason}` : "Cancelled by the office",
  });
  if (!result.ok) backWith(back, null, result.error);
  after(() => sendOrderEmail(reference, "cancelled").catch(() => null));
  backWith(
    back,
    `${reference} cancelled — the stock is back on the shelf and the buyer is being emailed.`
  );
}

/** Send the confirmation again, e.g. when a parent says nothing arrived. */
export async function resendOrderEmailAction(formData: FormData) {
  await requireAdmin();
  const reference = String(formData.get("reference") ?? "").trim();
  const back = String(formData.get("back") ?? `/admin/orders/${encodeURIComponent(reference)}`);
  if (!reference) backWith(back, null, "There was no order to email.");
  after(() => sendOrderEmail(reference, "placed").catch(() => null));
  backWith(
    back,
    `Confirmation for ${reference} is on its way — the email log will say if the mail server refused it.`
  );
}

/**
 * The shop's own facts — the account a transfer goes to, the pickup note, the
 * delivery fee. One form, because they are read together on every order.
 */
export async function saveOrderSettingsAction(formData: FormData) {
  await requireAdmin();
  const form: Record<string, string> = {};
  for (const key of [
    "bankName",
    "bankBranch",
    "bankAccountName",
    "bankAccountNumber",
    "whatsapp",
    "pickupNote",
    "deliveryFee",
    "freeOver",
    "holdHours",
    "contactPhone",
    "contactEmail",
    "contactSite",
    "contactFacebook",
    "contactInstagram",
  ]) {
    form[key] = String(formData.get(key) ?? "");
  }
  const result = await saveOrderSettings(form);
  revalidatePath("/admin/settings");
  revalidatePath("/checkout");
  return result.ok
    ? redirect(
        `/admin/settings?ok=${encodeURIComponent("Order settings saved — the checkout is showing them now.")}`
      )
    : redirect(`/admin/settings?error=${encodeURIComponent(result.error)}`);
}

/** Sweep the expired holds by hand, for the impatient. */
export async function expireOrdersAction() {
  await requireAdmin();
  const cancelled = await expireUnpaidOrders();
  revalidatePath("/admin/orders");
  return cancelled.length
    ? redirect(
        `/admin/orders?ok=${encodeURIComponent(
          `${cancelled.length} unpaid order${cancelled.length === 1 ? "" : "s"} cancelled and the stock returned.`
        )}`
      )
    : redirect(`/admin/orders?ok=${encodeURIComponent("No unpaid order has run out of time.")}`);
}
