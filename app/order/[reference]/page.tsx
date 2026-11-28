import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, Check, MessageCircle, Package, Store, Truck } from "lucide-react";
import {
  getOrder,
  orderBelongsTo,
  orderTimeline,
  STATUS_LABEL,
  PAYMENT_LABEL,
  type Order,
  type OrderStatus,
} from "@/lib/orders";
import { verifyOrderSignature, signOrder } from "@/lib/orders/sign";
import { getOrderSettings, hasBankDetails, whatsappDigits } from "@/lib/order-settings";
import { lkr } from "@/lib/format";
import OrderProofUpload from "@/components/OrderProofUpload";
import { currentCustomer } from "@/lib/customers";
import { ReceiptText } from "lucide-react";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Your order · The Thomian Store",
  robots: { index: false, follow: false },
};

/** The line an order walks, per way of getting it. */
function stepsFor(order: Order): { key: OrderStatus; label: string }[] {
  const tail =
    order.fulfilment === "pickup"
      ? ([
          { key: "ready", label: "Ready" },
          { key: "collected", label: "Collected" },
        ] as const)
      : ([
          { key: "shipped", label: "On the way" },
          { key: "delivered", label: "Delivered" },
        ] as const);
  return [
    { key: "pending" as OrderStatus, label: "Placed" },
    { key: "paid" as OrderStatus, label: "Paid" },
    { key: "packed" as OrderStatus, label: "Packed" },
    ...tail.map((s) => ({ key: s.key, label: s.label })),
  ];
}

function Progress({ order }: { order: Order }) {
  const steps = stepsFor(order);
  const at = steps.findIndex((s) => s.key === order.status);
  return (
    <ol className="mt-6 flex items-center gap-1.5" data-order-progress>
      {steps.map((s, i) => {
        const done = at === -1 ? false : i <= at;
        return (
          <li key={s.key} className="min-w-0 flex-1" data-step={s.key} data-done={done ? "1" : "0"}>
            <span
              className={`block h-1 rounded-full transition-colors ${
                done ? "bg-gold" : "bg-white/10"
              }`}
            />
            <span
              className={`mt-2 block truncate text-[10px] font-semibold uppercase tracking-[0.14em] ${
                done ? "text-white/85" : "text-white/35"
              }`}
            >
              {s.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function when(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * "Sign in to see this order."
 *
 * The order page used to fall back to a reference-and-email lookup. That was the
 * right fallback while orders were public things; now that an order carries an
 * address, a slip and a history, the honest answer to a bare reference is a door
 * to the account — which also happens to be where the link works from.
 */
function SignInForOrder({
  reference,
  next,
  note,
  tone = "normal",
}: {
  reference: string;
  next: string;
  note: string;
  tone?: "normal" | "error";
}) {
  return (
    <main className="mx-auto w-full max-w-lg px-4 pb-24 pt-32 sm:px-6">
      <div className="rounded-[1.75rem] border border-white/10 bg-navy-900/60 p-7 sm:p-9">
        <span className="grid h-11 w-11 place-items-center rounded-full bg-gold/15 text-gold">
          <Package className="h-5 w-5" />
        </span>
        <h1 className="mt-4 font-display text-2xl font-semibold tracking-tight">
          {tone === "error" ? "Order not found" : "Sign in to see this order"}
        </h1>
        {reference && (
          <p className="mt-2 font-display text-lg tracking-[0.12em] text-white/70">{reference}</p>
        )}
        <p className="mt-2 text-[13px] leading-relaxed text-white/55">{note}</p>

        <div className="mt-6 flex flex-col gap-2">
          <Link
            href={`/account/sign-in?next=${encodeURIComponent(next)}&reason=track`}
            className="flex items-center justify-center gap-2 rounded-full bg-gold py-3.5 text-[11px] font-extrabold uppercase tracking-[0.22em] text-ink"
          >
            Sign in <ArrowLeft className="h-3.5 w-3.5 rotate-180" />
          </Link>
          <Link
            href="/account/register"
            className="flex items-center justify-center gap-2 rounded-full border border-white/15 py-3.5 text-[11px] font-bold uppercase tracking-[0.2em] text-white/65 transition hover:text-white"
          >
            Create an account
          </Link>
        </div>
      </div>
    </main>
  );
}

export default async function OrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ reference: string }>;
  searchParams: Promise<{ t?: string }>;
}) {
  const { reference } = await params;
  const { t } = await searchParams;
  const ref = decodeURIComponent(reference);

  /*
    Two ways in, both narrow.

    The signed link in the email (that is what an inbox is for), or a signed-in
    account that owns the order. A bare reference is still not enough — that was
    true before accounts and it stays true now.
  */
  const customer = await currentCustomer();
  const owned = customer ? await orderBelongsTo(ref, customer) : false;

  if (!verifyOrderSignature(ref, t ?? "") && !owned) {
    return (
      <SignInForOrder
        reference={ref.startsWith("STC-") ? ref : ""}
        next={`/order/${encodeURIComponent(ref)}`}
        note={
          customer
            ? "This order is not on your account. Open the link in the confirmation email, or sign in with the email address it was placed with."
            : "Orders are tracked from your account now. Sign in with the email used at checkout and the order will be waiting."
        }
      />
    );
  }

  const order = await getOrder(ref);
  if (!order) {
    return (
      <SignInForOrder
        reference=""
        next="/account?tab=orders"
        note="There is no order with that reference. Check the link in the confirmation email, or find every order in your account."
        tone="error"
      />
    );
  }

  const [timeline, settings] = await Promise.all([orderTimeline(order.reference), getOrderSettings()]);
  const token = t ?? signOrder(order.reference);
  const cancelled = order.status === "cancelled";
  const pickup = order.fulfilment === "pickup";
  const wa = whatsappDigits(settings.whatsapp);
  const wantsTransfer = order.payment === "transfer" && order.status === "pending";

  return (
    <main className="mx-auto w-full max-w-5xl px-4 pb-24 pt-28 sm:px-6 lg:px-8">
      <Link
        href="/shop"
        className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-white/45 transition hover:text-white"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> Back to the shop
      </Link>

      <header className="mt-6 rounded-[1.75rem] border border-white/10 bg-navy-900/70 p-6 sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.28em] text-gold">
              Order
            </p>
            <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight">
              {order.reference}
            </h1>
            <p className="mt-2 text-[13px] text-white/50">
              Placed {when(order.createdAt)} · {PAYMENT_LABEL[order.payment]}
            </p>
          </div>
          <span
            data-order-status={order.status}
            className={`rounded-full px-4 py-1.5 text-[11px] font-bold uppercase tracking-[0.16em] ${
              cancelled
                ? "bg-white/10 text-white/70"
                : order.status === "pending"
                  ? "bg-gold/15 text-gold ring-1 ring-gold/30"
                  : "bg-stock/15 text-stock ring-1 ring-stock/30"
            }`}
          >
            {STATUS_LABEL[order.status]}
          </span>
        </div>

        {
          // A cancelled order has no journey to draw; saying so once is kinder
          // than four grey ticks that will never fill.
          !cancelled && <Progress order={order} />
        }
        {cancelled && (
          <p className="mt-5 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-[13px] leading-relaxed text-white/60">
            This order was cancelled and everything on it is back on the shelf. Nothing was charged.
          </p>
        )}
      </header>

      <div className="mt-4 grid items-start gap-4 lg:grid-cols-[1.4fr_1fr]">
        <section className="rounded-[1.5rem] border border-white/10 bg-navy-900/50 p-6">
          <h2 className="font-display text-lg font-semibold">What you ordered</h2>
          <ul className="mt-4 divide-y divide-white/8">
            {order.items.map((i, idx) => (
              <li key={`${i.slug}-${idx}`} className="flex items-baseline justify-between gap-4 py-3">
                <div className="min-w-0">
                  <p className="truncate text-[14px] text-white/90">{i.name}</p>
                  <p className="mt-0.5 text-[11.5px] text-white/45">
                    {i.variant ? `${i.variant} · ` : ""}× {i.qty}
                  </p>
                </div>
                <p className="shrink-0 text-[13px] font-medium text-white/80">
                  {lkr(i.price * i.qty)}
                </p>
              </li>
            ))}
          </ul>

          <dl className="mt-4 space-y-1.5 text-[13px]">
            <div className="flex justify-between text-white/55">
              <dt>Subtotal</dt>
              <dd>{lkr(order.subtotal)}</dd>
            </div>
            <div className="flex justify-between text-white/55">
              <dt>{pickup ? "Collect at the school shop" : "Delivery"}</dt>
              <dd>{order.delivery === 0 ? "Free" : lkr(order.delivery)}</dd>
            </div>
            <div className="flex justify-between border-t border-white/10 pt-2.5 text-[15px] font-semibold">
              <dt>Total</dt>
              <dd>{lkr(order.total)}</dd>
            </div>
          </dl>
        </section>

        <div className="space-y-4">
          <section className="rounded-[1.5rem] border border-white/10 bg-navy-900/50 p-6">
            <h2 className="flex items-center gap-2 font-display text-lg font-semibold">
              {pickup ? <Store className="h-4 w-4 text-gold" /> : <Truck className="h-4 w-4 text-gold" />}
              {pickup ? "Collecting" : "Delivery"}
            </h2>
            {pickup ? (
              <p className="mt-2 text-[13px] leading-relaxed text-white/60">{settings.pickupNote}</p>
            ) : (
              <address className="mt-2 text-[13px] not-italic leading-relaxed text-white/60">
                {order.name}
                <br />
                {order.addressLine}
                <br />
                {[order.city, order.district, order.postal].filter(Boolean).join(", ")}
                <br />
                {order.phone}
              </address>
            )}
          </section>

          <section className="rounded-[1.5rem] border border-white/10 bg-navy-900/50 p-6">
            <h2 className="font-display text-lg font-semibold">Payment</h2>
            {order.payment === "cod" ? (
              <p className="mt-2 text-[13px] leading-relaxed text-white/60">
                {pickup
                  ? "Pay at the school shop counter when you collect."
                  : "Pay the courier in cash when the order arrives."}
              </p>
            ) : order.status === "pending" ? (
              <>
                <p className="mt-2 text-[13px] leading-relaxed text-white/60">
                  Transfer {lkr(order.total)} and put <strong className="text-white">{order.reference}</strong>{" "}
                  in the reference. Then send us the slip.
                </p>
                {hasBankDetails(settings) && (
                  <dl className="mt-4 space-y-1.5 rounded-xl bg-black/30 px-4 py-3 text-[12.5px]">
                    <div className="flex justify-between gap-3">
                      <dt className="text-white/45">Bank</dt>
                      <dd className="text-right text-white/85">{settings.bankName}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-white/45">Branch</dt>
                      <dd className="text-right text-white/85">{settings.bankBranch}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-white/45">Account name</dt>
                      <dd className="text-right text-white/85">{settings.bankAccountName}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-white/45">Account no.</dt>
                      <dd className="text-right font-semibold text-white">
                        {settings.bankAccountNumber}
                      </dd>
                    </div>
                  </dl>
                )}
                <OrderProofUpload
                  reference={order.reference}
                  token={token}
                  alreadySent={Boolean(order.proof)}
                />
                {wa && (
                  <a
                    href={`https://wa.me/${wa}?text=${encodeURIComponent(
                      `Slip for order ${order.reference} — ${lkr(order.total)}`
                    )}`}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-3 flex items-center justify-center gap-2 rounded-full border border-white/15 py-3 text-[11px] font-bold uppercase tracking-[0.2em] text-white/75 transition hover:border-stock/50 hover:text-white"
                  >
                    <MessageCircle className="h-4 w-4" /> Or send it on WhatsApp
                  </a>
                )}
              </>
            ) : (
              <p className="mt-2 flex items-start gap-2 text-[13px] leading-relaxed text-white/60">
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-stock" />
                {order.status === "cancelled"
                  ? "Nothing was charged for this order."
                  : "Payment received. Thank you."}
              </p>
            )}
            {order.proof && order.status !== "pending" && (
              <p className="mt-3 text-[11px] text-white/40">Your slip is with the office.</p>
            )}
          </section>
        </div>
      </div>

      {timeline.length > 0 && (
        <section className="mt-4 rounded-[1.5rem] border border-white/10 bg-navy-900/40 p-6">
          <h2 className="flex items-center gap-2 font-display text-lg font-semibold">
            <Package className="h-4 w-4 text-gold" /> History
          </h2>
          <ol className="mt-4 space-y-3" data-order-timeline>
            {[...timeline].reverse().map((e, i) => (
              <li key={`${e.created_at}-${i}`} className="flex gap-3">
                <span
                  className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                    i === 0 ? "bg-gold" : "bg-white/25"
                  }`}
                />
                <div className="min-w-0">
                  <p className="text-[13px] text-white/80">{e.message}</p>
                  <p className="mt-0.5 text-[11px] text-white/35">{when(e.created_at)}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}

      <div className="mt-8 flex flex-wrap items-center gap-3">
        <Link
          href="/shop"
          className="rounded-full bg-gold px-6 py-3 text-[11px] font-extrabold uppercase tracking-[0.22em] text-ink"
        >
          Keep shopping
        </Link>
        <a
          href={`/order/${encodeURIComponent(order.reference)}/invoice?t=${encodeURIComponent(token)}`}
          className="inline-flex items-center gap-2 rounded-full border border-white/15 px-6 py-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-white/60 transition hover:border-gold/40 hover:text-white"
        >
          <ReceiptText className="h-3.5 w-3.5" /> Invoice PDF
        </a>
        <Link
          href="/account?tab=orders"
          className="rounded-full border border-white/15 px-6 py-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-white/60 transition hover:text-white"
        >
          My orders
        </Link>
      </div>
    </main>
  );
}
