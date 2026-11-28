import type { Metadata } from "next";
import CheckoutView from "@/components/CheckoutView";
import { getOrderSettings } from "@/lib/order-settings";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Checkout · The Thomian Store",
  description: "Collect at the school shop or have it delivered — cash or bank transfer.",
  robots: { index: false, follow: false },
};

/**
 * The checkout is a page, not a dialog.
 *
 * It used to be a modal over the bag: three fields, one button, and a delivery
 * fee that appeared out of nowhere. A page has room for the two decisions that
 * actually change the total — collect or deliver, cash or transfer — and for the
 * summary to sit beside them.
 *
 * The settings are read on the server so the buyer sees the school's own delivery
 * fee and pickup note, and so the same numbers are used when the order is priced
 * again on the way in.
 */
export default async function CheckoutPage() {
  const settings = await getOrderSettings();
  return <CheckoutView settings={settings} />;
}
