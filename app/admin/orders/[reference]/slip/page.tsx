import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { isAdmin } from "@/lib/admin/auth";
import { getOrder, PAYMENT_LABEL } from "@/lib/orders";
import { lkr } from "@/lib/format";
import PrintButton from "@/components/admin/PrintButton";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Packing slip",
  robots: { index: false, follow: false },
};

/**
 * The piece of paper that goes in the box.
 *
 * No prices to the customer's eye except the total — a parent does not want the
 * courier reading what they paid for a scarf — and the reference set large, because
 * the reference is how the office and the buyer talk about this order afterwards.
 * White on purpose: it is printed, and the admin's charcoal would cost a cartridge.
 */
export default async function PackingSlipPage({
  params,
}: {
  params: Promise<{ reference: string }>;
}) {
  if (!(await isAdmin())) redirect("/admin?next=/admin/orders");
  const { reference } = await params;
  const order = await getOrder(decodeURIComponent(reference));
  if (!order) notFound();

  const pickup = order.fulfilment === "pickup";
  const placed = new Date(order.createdAt).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });

  return (
    <main className="mx-auto max-w-2xl px-6 py-10 print:px-0 print:py-0">
      <div className="mb-6 flex items-center justify-between print:hidden">
        <Link
          href={`/admin/orders/${encodeURIComponent(order.reference)}`}
          className="text-[11px] font-medium uppercase tracking-[0.16em] text-muted hover:text-strong"
        >
          ← Back to the order
        </Link>
        <PrintButton />
      </div>

      <article
        data-packing-slip={order.reference}
        className="rounded-xl bg-white p-10 text-black shadow-xl print:rounded-none print:shadow-none"
      >
        <header className="flex items-start justify-between gap-6 border-b border-black/15 pb-6">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.3em] text-black/50">
              St. Thomas&apos; College Matale
            </p>
            <h1 className="mt-1 font-display text-2xl font-semibold">The Thomian Store</h1>
            <p className="mt-1 text-[12px] text-black/60">Packing slip · not a receipt</p>
          </div>
          <div className="text-right">
            <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-black/50">
              Order
            </p>
            <p className="font-mono text-lg font-semibold">{order.reference}</p>
            <p className="mt-1 text-[12px] text-black/60">{placed}</p>
          </div>
        </header>

        <div className="grid gap-6 pt-6 sm:grid-cols-2">
          <section>
            <h2 className="text-[10px] font-semibold uppercase tracking-[0.2em] text-black/45">
              {pickup ? "Collect at the school shop" : "Deliver to"}
            </h2>
            <p className="mt-2 text-[13.5px] font-medium">{order.name}</p>
            {!pickup && (
              <p className="text-[13px] leading-relaxed text-black/75">
                {order.addressLine}
                <br />
                {[order.city, order.district, order.postal].filter(Boolean).join(", ")}
              </p>
            )}
            <p className="mt-1 text-[13px] text-black/70">{order.phone}</p>
            {pickup && <p className="mt-1 text-[12px] text-black/55">{order.email}</p>}
          </section>
          <section className="sm:text-right">
            <h2 className="text-[10px] font-semibold uppercase tracking-[0.2em] text-black/45">
              Payment
            </h2>
            <p className="mt-2 text-[13.5px]">{PAYMENT_LABEL[order.payment]}</p>
            <p className="text-[13px] text-black/60">Status: {order.status}</p>
            {order.note && (
              <p className="mt-2 text-[12px] italic text-black/60">“{order.note}”</p>
            )}
          </section>
        </div>

        <table className="mt-8 w-full border-collapse text-left text-[13px]">
          <thead>
            <tr className="border-b border-black/20 text-[10px] uppercase tracking-[0.14em] text-black/50">
              <th className="pb-2 font-semibold">Item</th>
              <th className="pb-2 font-semibold">Variant</th>
              <th className="pb-2 text-center font-semibold">Qty</th>
              <th className="pb-2 text-right font-semibold">Amount</th>
            </tr>
          </thead>
          <tbody>
            {order.items.map((i, idx) => (
              <tr key={`${i.slug}-${idx}`} className="border-b border-black/8">
                <td className="py-2.5 pr-3">{i.name}</td>
                <td className="py-2.5 pr-3 text-black/60">{i.variant || "—"}</td>
                <td className="py-2.5 text-center">{i.qty}</td>
                <td className="py-2.5 text-right">{lkr(i.price * i.qty)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <dl className="ml-auto mt-4 w-full max-w-[260px] space-y-1 text-[13px]">
          <div className="flex justify-between text-black/65">
            <dt>Subtotal</dt>
            <dd>{lkr(order.subtotal)}</dd>
          </div>
          <div className="flex justify-between text-black/65">
            <dt>{pickup ? "Collection" : "Delivery"}</dt>
            <dd>{order.delivery === 0 ? "Free" : lkr(order.delivery)}</dd>
          </div>
          <div className="flex justify-between border-t border-black/20 pt-1.5 text-[15px] font-semibold">
            <dt>Total</dt>
            <dd>{lkr(order.total)}</dd>
          </div>
        </dl>

        <footer className="mt-10 flex items-end justify-between gap-6 border-t border-black/15 pt-4 text-[11px] text-black/50">
          <p>
            Packed by ____________________
            <br />
            Checked by ____________________
          </p>
          <p className="text-right">
            thethomianstore.lk
            <br />
            {order.reference}
          </p>
        </footer>
      </article>
    </main>
  );
}
