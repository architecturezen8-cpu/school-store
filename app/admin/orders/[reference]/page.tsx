import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { isAdmin } from "@/lib/admin/auth";
import { databaseDown, hasDatabase } from "@/lib/db";
import {
  getOrder,
  orderTimeline,
  nextSteps,
  STATUS_LABEL,
  PAYMENT_LABEL,
  expireUnpaidOrders,
} from "@/lib/orders";
import { lkr } from "@/lib/format";
import { asset } from "@/lib/assets";
import { safeDecode } from "@/lib/safe-decode";
import ParamToast from "@/components/admin/ParamToast";
import SubmitButton from "@/components/SubmitButton";
import {
  PageHeader,
  Panel,
  Pill,
  Notice,
  buttonClass,
  labelClass,
} from "@/components/admin/ui";
import { ChevronLeft, Mail, Printer, Receipt, Store, Truck } from "lucide-react";
import { cancelOrderAction, moveOrderAction, resendOrderEmailAction } from "../actions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Order",
  robots: { index: false, follow: false },
};

function when(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default async function OrderDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ reference: string }>;
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  if (!(await isAdmin())) redirect("/admin?next=/admin/orders");
  if (!hasDatabase()) redirect("/admin?error=database");

  const { reference } = await params;
  const { ok, error } = await searchParams;
  const ref = decodeURIComponent(reference);

  if (!databaseDown()) await expireUnpaidOrders().catch(() => []);

  const order = await getOrder(ref);
  if (!order) notFound();
  const timeline = await orderTimeline(order.reference);
  const steps = nextSteps(order);
  const pickup = order.fulfilment === "pickup";
  const back = `/admin/orders/${encodeURIComponent(order.reference)}`;

  return (
    <div className="space-y-3" data-admin-order={order.reference}>
      <section className="rounded-2xl bg-panel p-6">
        <Link
          href="/admin/orders"
          className="inline-flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.16em] text-muted transition-colors hover:text-strong"
        >
          <ChevronLeft className="h-3.5 w-3.5" /> All orders
        </Link>
        <div className="mt-4">
          <PageHeader
            eyebrow="Order"
            title={order.reference}
            description={`Placed ${when(order.createdAt)} · ${PAYMENT_LABEL[order.payment]} · ${
              pickup ? "collect at the school shop" : "delivered"
            }`}
            actions={
              <>
                <Pill tone={order.status === "pending" ? "stop" : "invert"}>
                  {STATUS_LABEL[order.status]}
                </Pill>
                <Link
                  href={`${back}/slip`}
                  className={buttonClass("secondary")}
                  target="_blank"
                >
                  <Printer className="h-4 w-4" /> Packing slip
                </Link>
                <a
                  href={`/admin/orders/${encodeURIComponent(order.reference)}/invoice`}
                  className={buttonClass("secondary")}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Printer className="h-4 w-4" /> Invoice PDF
                </a>
                <a
                  href={`/admin/orders/${encodeURIComponent(order.reference)}/email`}
                  className={buttonClass("secondary")}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Mail className="h-4 w-4" /> Preview email
                </a>
                <form action={resendOrderEmailAction} className="inline">
                  <input type="hidden" name="reference" value={order.reference} />
                  <input type="hidden" name="back" value={back} />
                  <SubmitButton
                    pending="Sending…"
                    className={buttonClass("ghost")}
                    icon={<Mail className="h-4 w-4" />}
                  >
                    Resend email
                  </SubmitButton>
                </form>
              </>
            }
          />
        </div>
        {(ok || error) && (
          <div className="mt-4">
            <ParamToast
              ok={ok ? safeDecode(ok) : ""}
              error={error ? safeDecode(error) : ""}
            />
          </div>
        )}
      </section>

      <div className="grid gap-3 xl:grid-cols-[1.35fr_1fr]">
        <div className="space-y-3">
          <Panel title="What is in it">
            <ul className="divide-y divide-line/60">
              {order.items.map((i, idx) => (
                <li key={`${i.slug}-${idx}`} className="flex items-baseline justify-between gap-4 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate text-sm text-strong">{i.name}</p>
                    <p className="text-[11.5px] text-muted">
                      {i.variant ? `${i.variant} · ` : ""}× {i.qty}
                    </p>
                  </div>
                  <p className="shrink-0 text-[13px] text-body">{lkr(i.price * i.qty)}</p>
                </li>
              ))}
            </ul>
            <dl className="mt-3 space-y-1.5 border-t border-line/60 pt-3 text-[13px]">
              <div className="flex justify-between text-muted">
                <dt>Subtotal</dt>
                <dd>{lkr(order.subtotal)}</dd>
              </div>
              <div className="flex justify-between text-muted">
                <dt>{pickup ? "Collect at the school shop" : "Delivery"}</dt>
                <dd>{order.delivery === 0 ? "Free" : lkr(order.delivery)}</dd>
              </div>
              <div className="flex justify-between pt-1 text-[15px] font-semibold text-strong">
                <dt>Total</dt>
                <dd>{lkr(order.total)}</dd>
              </div>
            </dl>
          </Panel>

          <Panel title="Where it goes">
            <div className="flex items-start gap-3">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-well text-muted">
                {pickup ? <Store className="h-4 w-4" /> : <Truck className="h-4 w-4" />}
              </span>
              <div className="min-w-0 text-[13px] leading-relaxed text-body">
                <p className="font-medium text-strong">
                  {pickup ? "Collect at the school shop" : order.addressLine}
                </p>
                {!pickup && (
                  <p className="text-muted">
                    {[order.city, order.district, order.postal].filter(Boolean).join(", ")}
                  </p>
                )}
                <p className="mt-1 text-muted">
                  {order.name} · {order.phone} · {order.email}
                </p>
                {order.note && (
                  <p className="mt-2 rounded-lg bg-well px-3 py-2 text-[12px] text-muted">
                    “{order.note}”
                  </p>
                )}
              </div>
            </div>
          </Panel>

          <Panel title="What to do next" description="One press, one step — and the buyer is told.">
            <div className="flex flex-wrap gap-2">
              {steps
                .filter((s) => s.to !== "cancelled")
                .map((s) => (
                  <form key={s.to} action={moveOrderAction} className="inline">
                    <input type="hidden" name="reference" value={order.reference} />
                    <input type="hidden" name="to" value={s.to} />
                    <input type="hidden" name="back" value={back} />
                    <SubmitButton
                      pending="Working…"
                      className={buttonClass(s.to === "paid" ? "primary" : "secondary")}
                    >
                      {s.label}
                    </SubmitButton>
                  </form>
                ))}
              {steps.every((s) => s.to === "cancelled") && (
                <p className="text-[13px] text-muted">
                  This order is finished — there is nothing left to change.
                </p>
              )}
            </div>

            {steps.some((s) => s.to === "cancelled") && (
              <form
                action={cancelOrderAction}
                className="mt-4 flex flex-wrap items-end gap-2 border-t border-line/60 pt-4"
              >
                <input type="hidden" name="reference" value={order.reference} />
                <input type="hidden" name="back" value={back} />
                <label className="min-w-[220px] flex-1">
                  <span className={labelClass}>Cancel the order</span>
                  <input
                    name="reason"
                    placeholder="Why? (the buyer sees this)"
                    aria-label="Reason for cancelling"
                    className="mt-2 w-full rounded-xl bg-well px-4 py-2.5 text-sm text-strong outline-none placeholder:text-faint focus:ring-2 focus:ring-faint"
                  />
                </label>
                <SubmitButton
                  pending="Cancelling…"
                  className={buttonClass("danger")}
                >
                  Cancel &amp; return stock
                </SubmitButton>
              </form>
            )}
          </Panel>
        </div>

        <div className="space-y-3">
          <Panel title="Payment">
            <dl className="space-y-2 text-[13px]">
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Method</dt>
                <dd className="text-strong">{PAYMENT_LABEL[order.payment]}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-muted">Status</dt>
                <dd className="text-strong">{STATUS_LABEL[order.status]}</dd>
              </div>
              {order.paidAt && (
                <div className="flex justify-between gap-3">
                  <dt className="text-muted">Paid</dt>
                  <dd className="text-strong">{when(order.paidAt)}</dd>
                </div>
              )}
              {order.holdUntil && order.status === "pending" && (
                <div className="flex justify-between gap-3">
                  <dt className="text-muted">Stock held until</dt>
                  <dd className="text-strong">{when(order.holdUntil)}</dd>
                </div>
              )}
            </dl>

            {order.proof ? (
              <div className="mt-4">
                <p className={labelClass}>Transfer slip</p>
                <a
                  href={asset(order.proof)}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2 block overflow-hidden rounded-xl bg-well"
                  data-order-proof
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={asset(order.proof)}
                    alt={`Transfer slip for ${order.reference}`}
                    className="max-h-72 w-full object-contain"
                  />
                </a>
                <p className="mt-1.5 text-[11px] text-faint">Press to open it full size.</p>
              </div>
            ) : (
              order.payment === "transfer" &&
              order.status === "pending" && (
                <Notice tone="warn">No slip has been sent yet.</Notice>
              )
            )}
          </Panel>

          <Panel title="History">
            <ol className="space-y-3" data-admin-order-timeline>
              {[...timeline].reverse().map((e, i) => (
                <li key={`${e.created_at}-${i}`} className="flex gap-2.5">
                  <span
                    className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                      i === 0 ? "bg-gold" : "bg-line"
                    }`}
                  />
                  <div className="min-w-0">
                    <p className="text-[12.5px] text-body">{e.message}</p>
                    <p className="text-[11px] text-faint">{when(e.created_at)}</p>
                  </div>
                </li>
              ))}
            </ol>
            <Link
              href="/admin/mail/log"
              className="mt-4 inline-flex items-center gap-1.5 text-[11.5px] text-muted underline-offset-4 hover:text-strong hover:underline"
            >
              <Receipt className="h-3.5 w-3.5" /> What was emailed
            </Link>
          </Panel>
        </div>
      </div>
    </div>
  );
}
