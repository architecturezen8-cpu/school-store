import type { Metadata } from "next";
import OrderLookup from "@/components/OrderLookup";

export const metadata: Metadata = {
  title: "Track your order · The Thomian Store",
  description: "Find an order with the reference from your confirmation email.",
  robots: { index: false, follow: false },
};

/**
 * `/order` — the way back in without an account.
 *
 * The confirmation email's own link is the happy path; this page is for the
 * parent who closed the email, or taps "Track my order" in the footer and has
 * the reference on the fridge door.
 */
export default function OrderLookupPage() {
  return <OrderLookup />;
}
