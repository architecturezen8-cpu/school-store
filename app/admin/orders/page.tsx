import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { isAdmin } from "@/lib/admin/auth";
import { databaseProblem } from "@/lib/admin/db-guard";
import { databaseDown, hasDatabase } from "@/lib/db";
import {
  ORDER_STATUSES,
  STATUS_LABEL,
  PAYMENT_LABEL,
  expireUnpaidOrders,
  listOrders,
  orderStats,
  type OrderStatus,
  type OrderSummary,
} from "@/lib/orders";
import { lkr } from "@/lib/format";
import { safeDecode } from "@/lib/safe-decode";
import ParamToast from "@/components/admin/ParamToast";
import SubmitButton from "@/components/SubmitButton";
import { Eyebrow, Empty, Notice, PageHeader, Pill, Stat, buttonClass } from "@/components/admin/ui";
import { Store, Truck } from "lucide-react";
import { expireOrdersAction } from "./actions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Orders",
  robots: { index: false, follow: false },
};

/** The chips across the top, each one a question the office asks. */
const FILTERS: { key: string; label: string; statuses: OrderStatus[] | null }[] = [
  { key: "all", label: "All", statuses: null },
  { key: "new", label: "New", statuses: ["pending"] },
  { key: "pack", label: "To pack", statuses: ["paid"] },
  { key: "way", label: "On the way", statuses: ["packed", "ready", "shipped"] },
  { key: "done", label: "Done", statuses: ["delivered", "collected"] },
  { key: "cancelled", label: "Cancelled", statuses: ["cancelled"] },
];

function pillTone(status: OrderStatus): "ok" | "muted" | "invert" | "stop" {
  if (status === "pending") return "stop";
  if (status === "delivered" || status === "collected") return "ok";
  if (status === "cancelled") return "muted";
  return "invert";
}

function when(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** "Crest Hoodie ×2 · Tie ×1" — what is in the box, not a table. */
function itemsLine(order: OrderSummary): string {
  const parts = order.items.slice(0, 2).map((i) => `${i.name} ×${i.qty}`);
  const extra = order.items.length - 2;
  return parts.join(" · ") + (extra > 0 ? ` · +${extra} more` : "");
}

export default async function OrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; ok?: string; error?: string }>;
}) {
  if (!(await isAdmin())) redirect("/admin?next=/admin/orders");
  if (!hasDatabase()) redirect("/admin?error=database");

  const { status: rawStatus, ok, error } = await searchParams;
  const filter = FILTERS.find((f) => f.key === rawStatus) ?? FILTERS[0];
  const problem = databaseProblem();

  // An unpaid transfer keeps its stock until this runs. Doing it here means the
  // shelf is honest by the time the office looks at it.
  if (!databaseDown()) await expireUnpaidOrders().catch(() => []);

  const [orders, stats] = databaseDown()
    ? [[], { newOrders: 0, toPack: 0, onTheWay: 0, done: 0, heldStock: 0, revenue: 0 }]
    : await Promise.all([listOrders({ status: "all", limit: 300 }), orderStats()]);

  const shown = filter.statuses
    ? orders.filter((o) => filter.statuses!.includes(o.status))
    : orders;

  const okText = ok ? safeDecode(ok) : "";
  const errorText = error ? safeDecode(error) : "";

  return (
    <div className="space-y-3">
      <section className="rounded-2xl bg-panel p-6">
        <PageHeader
          eyebrow="The shop"
          title="Orders"
          description="Everything bought from the shop: what is in it, how it is getting there and whether it has been paid for."
          actions={
            <Link href="/admin/settings#orders" className={buttonClass("secondary")}>
              Payment & delivery
            </Link>
          }
        />
        {problem && (
          <div className="mt-4">
            <Notice tone="warn">{problem}</Notice>
          </div>
        )}
        {(ok || error) && (
          <div className="mt-4">
            <ParamToast ok={okText} error={errorText} />
          </div>
        )}
      </section>

      <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="New"
          value={String(stats.newOrders)}
          note={stats.newOrders ? "waiting for payment" : "nothing waiting"}
        />
        <Stat label="To pack" value={String(stats.toPack)} note="paid, not packed yet" />
        <Stat label="On the way" value={String(stats.onTheWay)} note="packed, ready or shipped" />
        <Stat label="Taken" value={lkr(stats.revenue)} tone="invert" />
      </dl>

      <section className="rounded-2xl bg-panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <nav aria-label="Filter orders" className="flex flex-wrap gap-1.5">
            {FILTERS.map((f) => {
              const active = f.key === filter.key;
              const count = f.statuses
                ? orders.filter((o) => f.statuses!.includes(o.status)).length
                : orders.length;
              return (
                <Link
                  key={f.key}
                  href={f.key === "all" ? "/admin/orders" : `/admin/orders?status=${f.key}`}
                  aria-current={active ? "page" : undefined}
                  className={`rounded-full px-3.5 py-1.5 text-[12px] font-medium transition-colors ${
                    active ? "bg-gold text-black" : "bg-well text-muted hover:text-strong"
                  }`}
                >
                  {f.label}
                  <span className={active ? "ml-1.5 text-black/55" : "ml-1.5 text-faint"}>
                    {count}
                  </span>
                </Link>
              );
            })}
          </nav>
          <form action={expireOrdersAction}>
            <SubmitButton
              pending="Sweeping…"
              className={`${buttonClass("ghost")} !px-3 !py-1.5 !text-xs`}
            >
              Expire unpaid holds
            </SubmitButton>
          </form>
        </div>

        <div className="mt-3">
          {shown.length === 0 ? (
            <Empty>
              {filter.key === "all"
                ? "No orders yet. They appear here the moment somebody checks out."
                : `Nothing in “${filter.label}” right now.`}
            </Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-left text-sm">
                <thead className="text-[11px] uppercase tracking-[0.14em] text-muted">
                  <tr>
                    <th className="px-2 pb-3 font-medium">Reference</th>
                    <th className="px-2 pb-3 font-medium">Customer</th>
                    <th className="px-2 pb-3 font-medium">What</th>
                    <th className="px-2 pb-3 font-medium">Getting it</th>
                    <th className="px-2 pb-3 text-right font-medium">Total</th>
                    <th className="px-2 pb-3 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((o) => (
                    <tr
                      key={o.reference}
                      data-order-row={o.reference}
                      data-order-status={o.status}
                      className="align-middle"
                    >
                      <td className="px-2 py-3">
                        <Link
                          href={`/admin/orders/${encodeURIComponent(o.reference)}`}
                          className="font-mono text-xs text-strong underline-offset-4 hover:underline"
                        >
                          {o.reference}
                        </Link>
                        <span className="mt-0.5 block text-[11px] text-faint">
                          {when(o.createdAt)}
                        </span>
                      </td>
                      <td className="px-2 py-3">
                        <span className="block text-body">{o.name}</span>
                        <span className="block truncate text-[11px] text-muted">{o.email}</span>
                      </td>
                      <td className="px-2 py-3">
                        <span className="block max-w-[260px] truncate text-[12.5px] text-body">
                          {itemsLine(o)}
                        </span>
                        <span className="block text-[11px] text-faint">
                          {o.itemCount} item{o.itemCount === 1 ? "" : "s"}
                        </span>
                      </td>
                      <td className="px-2 py-3">
                        <span className="flex items-center gap-1.5 text-[12.5px] text-body">
                          {o.fulfilment === "pickup" ? (
                            <Store className="h-3.5 w-3.5 text-faint" />
                          ) : (
                            <Truck className="h-3.5 w-3.5 text-faint" />
                          )}
                          {o.fulfilment === "pickup" ? "Collect" : "Delivery"}
                        </span>
                        <span className="block text-[11px] text-faint">
                          {PAYMENT_LABEL[o.payment]}
                        </span>
                      </td>
                      <td className="px-2 py-3 text-right text-body">{lkr(o.total)}</td>
                      <td className="px-2 py-3">
                        <Pill tone={pillTone(o.status)}>{STATUS_LABEL[o.status]}</Pill>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      <p className="px-2 pb-2 text-[11.5px] leading-relaxed text-faint">
        {ORDER_STATUSES.length} states, one per thing that can actually happen to a box: waiting,
        paid, packed, then either handed to a courier or put behind the counter — and cancelled, which
        puts the stock back on the shelf.
      </p>
    </div>
  );
}
