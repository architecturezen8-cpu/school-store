import { redirect } from "next/navigation";
import { currentCustomer } from "@/lib/customers";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Track your order · The Thomian Store",
  robots: { index: false, follow: false },
};

/**
 * `/order` — the old way in, kept as a redirect.
 *
 * Tracking used to live here: type a reference and an email, get the order. It
 * lives in the account now, so this page has exactly one job — send a visitor to
 * the right place, signed in or not. Anything that still links to `/order` keeps
 * working, and nobody is shown a lookup form that no longer opens anything.
 */
export default async function OrderLookupPage() {
  const customer = await currentCustomer();
  redirect(
    customer
      ? "/account?tab=orders"
      : `/account/sign-in?next=${encodeURIComponent("/account?tab=orders")}&reason=track`
  );
}
