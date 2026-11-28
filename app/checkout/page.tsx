import type { Metadata } from "next";
import { redirect } from "next/navigation";
import CheckoutView from "@/components/CheckoutView";
import { getOrderSettings } from "@/lib/order-settings";
import { currentCustomer, identityOf } from "@/lib/customers";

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
  /*
    Buying is an account action now.

    The shop used to sell to anybody who could type an email, and the order page
    was opened with the reference plus that address. The moment orders gained
    bank slips, addresses and a tracking history, "anybody with the reference"
    stopped being an acceptable key — so the checkout asks who you are *before*
    it asks what you want, and the account owns everything that follows.

    `next=/checkout` means a buyer who signs in here lands back on this page with
    their bag still in the browser.
  */
  const customer = await currentCustomer();
  if (!customer) {
    redirect(`/account/sign-in?next=${encodeURIComponent("/checkout")}&reason=buy`);
  }

  const settings = await getOrderSettings();
  return <CheckoutView settings={settings} customer={identityOf(customer)} />;
}
