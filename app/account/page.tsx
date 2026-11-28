import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  ArrowRight,
  CalendarDays,
  Heart,
  MapPin,
  Package,
  PackageCheck,
  ReceiptText,
  ShoppingBag,
  Sparkles,
  Ticket as TicketIcon,
  UserRound,
} from "lucide-react";
import { currentCustomer, customerBookings, favouriteProducts } from "@/lib/customers";
import { listOrdersForCustomer, type OrderWithTimeline } from "@/lib/orders";
import { signOrder } from "@/lib/orders/sign";
import { signTicket } from "@/lib/tickets/sign";
import { STATUS_LABEL, PAYMENT_LABEL, type Order, type OrderStatus } from "@/lib/orders/shared";
import { isAccountTab, TAB_LABEL, firstName, type AccountTab } from "@/lib/customers/shared";
import { lkr } from "@/lib/format";
import { fullDate } from "@/lib/dates";
import { asset } from "@/lib/assets";
import SignOutButton from "@/components/account/SignOutButton";
import ProfileForm from "@/components/account/ProfileForm";
import PasswordForm from "@/components/account/PasswordForm";
import FavouriteButton from "@/components/account/FavouriteButton";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "My account · The Thomian Store",
  robots: { index: false, follow: false },
};

/**
 * The customer's own page.
 *
 * Four tabs, in the order a parent actually uses them: what I bought, what I am
 * going to, what I am thinking about, and who I am. Everything here is read from
 * the account — there is no reference to type and no email to remember, which is
 * the entire reason the shop has accounts now.
 *
 * The page is a server component. The only client parts are the two forms and the
 * hearts, because those are the things that post.
 */

const date = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

function tone(status: string): string {
  switch (status) {
    case "pending":
      return "border-gold/35 bg-gold/10 text-gold";
    case "cancelled":
      return "border-red-400/30 bg-red-500/10 text-red-200";
    case "delivered":
    case "collected":
    case "ready":
      return "border-emerald-400/30 bg-emerald-500/10 text-emerald-200";
    default:
      return "border-sky-400/30 bg-sky-500/10 text-sky-200";
  }
}

function Pill({ status }: { status: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-3 py-1 text-[10px] font-bold uppercase tracking-[0.14em] ${tone(
        status
      )}`}
    >
      {STATUS_LABEL[status as OrderStatus] ?? status}
    </span>
  );
}

/** The journey the order is on, drawn as four or five ticks. */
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
    { key: "pending", label: "Placed" },
    { key: "paid", label: "Paid" },
    { key: "packed", label: "Packed" },
    ...tail.map((s) => ({ key: s.key, label: s.label })),
  ];
}

function Progress({ order }: { order: Order }) {
  const steps = stepsFor(order);
  const at = steps.findIndex((s) => s.key === order.status);
  return (
    <ol className="mt-4 flex items-center gap-1.5" aria-label="Order progress">
      {steps.map((s, i) => {
        const done = at !== -1 && i <= at;
        return (
          <li key={s.key} className="min-w-0 flex-1">
            <span className={`block h-1 rounded-full ${done ? "bg-gold" : "bg-white/10"}`} />
            <span
              className={`mt-1.5 block truncate text-[9.5px] font-semibold uppercase tracking-[0.12em] ${
                done ? "text-white/80" : "text-white/30"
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

function OrderCard({ order }: { order: OrderWithTimeline }) {
  const count = order.items.reduce((n, i) => n + i.qty, 0);
  return (
    <article
      id={`order-${order.reference}`}
      data-account-order={order.reference}
      data-status={order.status}
      className="rounded-[1.5rem] border border-white/10 bg-navy-900/50 p-5 transition hover:border-white/20 sm:p-6"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-display text-lg font-semibold tracking-tight">{order.reference}</p>
          <p className="mt-1 text-[11.5px] text-white/40">
            {date(order.createdAt)} · {count} item{count === 1 ? "" : "s"} ·{" "}
            {order.fulfilment === "pickup" ? "Collect at school" : "Delivery"}
          </p>
        </div>
        <div className="text-right">
          <Pill status={order.status} />
          <p className="mt-2 font-display text-base font-semibold">{lkr(order.total)}</p>
        </div>
      </header>

      <Progress order={order} />

      <ul className="mt-4 space-y-1.5 border-t border-white/[0.07] pt-3 text-[12.5px] text-white/60">
        {order.items.map((i) => (
          <li key={`${i.slug}-${i.variant}`} className="flex items-baseline justify-between gap-4">
            <span className="min-w-0 truncate">
              {i.qty} × {i.name}
              {i.variant ? <span className="text-white/35"> · {i.variant}</span> : null}
            </span>
            <span className="shrink-0 text-white/45">{lkr(i.price * i.qty)}</span>
          </li>
        ))}
      </ul>

      <footer className="mt-4 flex flex-wrap items-center gap-2">
        <Link
          href={`/order/${encodeURIComponent(order.reference)}?t=${encodeURIComponent(
            signOrder(order.reference)
          )}`}
          className="inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-2.5 text-[10px] font-extrabold uppercase tracking-[0.16em] text-ink transition hover:bg-white/90"
        >
          Track this order <ArrowRight size={12} />
        </Link>
        <a
          href={`/order/${encodeURIComponent(order.reference)}/invoice?t=${encodeURIComponent(
            signOrder(order.reference)
          )}`}
          className="inline-flex items-center gap-1.5 rounded-full border border-white/12 px-4 py-2.5 text-[10px] font-bold uppercase tracking-[0.16em] text-white/60 transition hover:border-white/25 hover:text-white"
        >
          <ReceiptText size={12} /> Invoice PDF
        </a>
        {order.status === "pending" && order.payment === "transfer" && !order.proof && (
          <span className="text-[11.5px] text-gold/80">Waiting for your bank slip</span>
        )}
        {order.paidAt && (
          <span className="text-[11px] text-white/30">
            Paid {date(order.paidAt)}
            {order.paidVia ? ` · ${order.paidVia}` : ""}
          </span>
        )}
      </footer>
    </article>
  );
}

function Empty({
  icon: Icon,
  title,
  body,
  action,
}: {
  icon: React.ElementType;
  title: string;
  body: string;
  action?: { href: string; label: string };
}) {
  return (
    <div className="rounded-[1.5rem] border border-dashed border-white/12 bg-navy-900/30 px-6 py-12 text-center">
      <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-white/5 text-white/40">
        <Icon size={20} />
      </span>
      <h3 className="mt-4 font-display text-xl font-semibold">{title}</h3>
      <p className="mx-auto mt-2 max-w-sm text-[13px] leading-relaxed text-white/45">{body}</p>
      {action && (
        <Link
          href={action.href}
          className="mt-5 inline-flex items-center gap-2 rounded-full bg-gold px-5 py-3 text-[10px] font-extrabold uppercase tracking-[0.2em] text-ink"
        >
          {action.label} <ArrowRight size={12} />
        </Link>
      )}
    </div>
  );
}

export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const customer = await currentCustomer();
  if (!customer) {
    redirect(`/account/sign-in?next=${encodeURIComponent("/account")}&reason=account`);
  }

  const { tab: tabParam } = await searchParams;
  const tab: AccountTab = isAccountTab(tabParam) ? tabParam : "orders";

  const [orders, bookings, favourites] = await Promise.all([
    listOrdersForCustomer(customer.id, customer.email),
    customerBookings(customer),
    favouriteProducts(customer.id),
  ]);

  const open = orders.filter((o) => !["delivered", "collected", "cancelled"].includes(o.status)).length;
  const spent = orders
    .filter((o) => !["cancelled"].includes(o.status))
    .reduce((n, o) => n + o.total, 0);
  const upcoming = bookings.filter((b) => new Date(b.eventDate).getTime() > Date.now()).length;

  const tabs: { key: AccountTab; label: string; icon: React.ElementType; count?: number }[] = [
    { key: "orders", label: TAB_LABEL.orders, icon: Package, count: orders.length },
    { key: "tickets", label: TAB_LABEL.tickets, icon: TicketIcon, count: bookings.length },
    { key: "favourites", label: TAB_LABEL.favourites, icon: Heart, count: favourites.length },
    { key: "profile", label: TAB_LABEL.profile, icon: UserRound },
  ];

  return (
    <main className="mx-auto w-full max-w-6xl px-4 pb-28 pt-28 sm:px-6 lg:pt-32">
      {/* ---------- who ---------- */}
      <section className="relative overflow-hidden rounded-[1.75rem] border border-white/10 bg-gradient-to-br from-navy-800 via-navy-900 to-ink p-6 sm:p-8">
        <div className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full bg-gold/10 blur-3xl" />
        <div className="relative flex flex-wrap items-start justify-between gap-5">
          <div className="flex items-center gap-4">
            <span className="grid h-14 w-14 place-items-center rounded-full border border-gold/30 bg-gold/10 font-display text-lg font-semibold text-gold">
              {(firstName(customer.name) || customer.email).slice(0, 1).toUpperCase()}
            </span>
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.28em] text-gold/80">
                My account
              </p>
              <h1 className="mt-1 font-display text-2xl font-semibold tracking-tight sm:text-3xl">
                {customer.name || firstName(customer.email)}
              </h1>
              <p className="mt-1 text-[12px] text-white/45">
                {customer.email} · with the store since {date(customer.createdAt)}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/shop"
              className="inline-flex items-center gap-2 rounded-full border border-white/12 px-4 py-2 text-[10px] font-bold uppercase tracking-[0.18em] text-white/55 transition hover:border-white/25 hover:text-white"
            >
              <ShoppingBag size={13} /> Continue shopping
            </Link>
            <SignOutButton />
          </div>
        </div>

        <dl className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            { label: "Orders", value: String(orders.length), icon: Package },
            { label: "Open now", value: String(open), icon: PackageCheck },
            { label: "Tickets", value: String(bookings.length), icon: TicketIcon },
            { label: "Spent with the store", value: lkr(spent), icon: Sparkles },
          ].map((s) => (
            <div key={s.label} className="rounded-2xl border border-white/[0.08] bg-black/20 px-4 py-3">
              <dt className="flex items-center gap-1.5 text-[9.5px] font-semibold uppercase tracking-[0.16em] text-white/35">
                <s.icon size={11} /> {s.label}
              </dt>
              <dd className="mt-1 font-display text-lg font-semibold">{s.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      {/* ---------- tabs ---------- */}
      <nav
        aria-label="Account sections"
        className="mt-6 flex flex-wrap gap-2 overflow-x-auto rounded-full border border-white/10 bg-navy-900/40 p-1.5"
      >
        {tabs.map((t) => {
          const on = t.key === tab;
          return (
            <Link
              key={t.key}
              href={`/account?tab=${t.key}`}
              aria-current={on ? "page" : undefined}
              data-account-tab={t.key}
              className={`inline-flex flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-full px-4 py-2.5 text-[10.5px] font-bold uppercase tracking-[0.14em] transition ${
                on ? "bg-gold text-ink" : "text-white/45 hover:bg-white/5 hover:text-white"
              }`}
            >
              <t.icon size={13} /> {t.label}
              {typeof t.count === "number" && t.count > 0 && (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[9px] ${
                    on ? "bg-ink/15 text-ink" : "bg-white/10 text-white/60"
                  }`}
                >
                  {t.count}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      {/* ---------- orders (the tracking section) ---------- */}
      {tab === "orders" && (
        <section id="track" className="mt-8 scroll-mt-28" data-account-orders>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="font-display text-2xl font-semibold tracking-tight">Track my order</h2>
              <p className="mt-1 text-[12.5px] text-white/40">
                Every order this account has placed, with the step it is on right now.
              </p>
            </div>
            {open > 0 && (
              <p className="rounded-full border border-gold/25 bg-gold/[0.07] px-3.5 py-1.5 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-gold">
                {open} in progress
              </p>
            )}
          </div>

          {orders.length === 0 ? (
            <div className="mt-5">
              <Empty
                icon={Package}
                title="No orders yet"
                body="Anything you buy from the shop appears here — with its reference, its total and the step it has reached."
                action={{ href: "/shop", label: "Browse the shop" }}
              />
            </div>
          ) : (
            <div className="mt-5 grid gap-4">
              {orders.map((o) => (
                <OrderCard key={o.reference} order={o} />
              ))}
            </div>
          )}
        </section>
      )}

      {/* ---------- tickets ---------- */}
      {tab === "tickets" && (
        <section className="mt-8" data-account-tickets>
          <h2 className="font-display text-2xl font-semibold tracking-tight">My tickets</h2>
          <p className="mt-1 text-[12.5px] text-white/40">
            {upcoming > 0
              ? `${upcoming} booking${upcoming === 1 ? "" : "s"} still to come. Your QR is in the email and on the ticket page.`
              : "Event bookings made with this account, newest first."}
          </p>

          {bookings.length === 0 ? (
            <div className="mt-5">
              <Empty
                icon={TicketIcon}
                title="No tickets yet"
                body="Big Match, Prize Day, the Ball — when you book, every code lands here as well as in your inbox."
                action={{ href: "/tickets", label: "See what is on" }}
              />
            </div>
          ) : (
            <div className="mt-5 grid gap-4">
              {bookings.map((b) => {
                const first = b.tokens[0];
                const label = b.tiers
                  .map((t) => `${t.qty} × ${t.name}`)
                  .join(", ");
                return (
                  <article
                    key={b.reference}
                    data-account-booking={b.reference}
                    className="flex flex-wrap gap-5 rounded-[1.5rem] border border-white/10 bg-navy-900/50 p-4 sm:p-5"
                  >
                    <div className="h-24 w-24 shrink-0 overflow-hidden rounded-2xl bg-navy-800">
                      {b.image ? (
                        <img
                          src={asset(b.image)}
                          alt=""
                          className="h-full w-full object-cover"
                          loading="lazy"
                        />
                      ) : null}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <h3 className="font-display text-lg font-semibold leading-tight">
                            {b.eventTitle}
                          </h3>
                          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-white/40">
                            <span className="inline-flex items-center gap-1.5">
                              <CalendarDays size={11} /> {fullDate(new Date(b.eventDate))}
                            </span>
                            <span className="inline-flex items-center gap-1.5">
                              <MapPin size={11} /> {b.venue}
                              {b.city ? `, ${b.city}` : ""}
                            </span>
                          </p>
                        </div>
                        <span
                          className={`rounded-full border px-3 py-1 text-[9.5px] font-bold uppercase tracking-[0.14em] ${
                            b.status === "cancelled"
                              ? "border-red-400/30 bg-red-500/10 text-red-200"
                              : b.admitted >= b.seats && b.seats > 0
                                ? "border-white/15 bg-white/5 text-white/45"
                                : "border-emerald-400/30 bg-emerald-500/10 text-emerald-200"
                          }`}
                        >
                          {b.status === "cancelled"
                            ? "Cancelled"
                            : b.admitted >= b.seats && b.seats > 0
                              ? "Used"
                              : "Valid"}
                        </span>
                      </div>

                      <p className="mt-2 text-[12px] text-white/55">
                        {b.reference} · {b.seats} seat{b.seats === 1 ? "" : "s"} ·{" "}
                        {b.status === "cancelled" ? lkr(0) : lkr(b.total)}
                        {label ? <span className="text-white/35"> — {label}</span> : null}
                      </p>

                      <div className="mt-3 flex flex-wrap gap-2">
                        {first && (
                          <Link
                            href={`/t/${encodeURIComponent(first)}/${encodeURIComponent(
                              signTicket(first)
                            )}`}
                            className="inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-2 text-[9.5px] font-extrabold uppercase tracking-[0.16em] text-ink transition hover:bg-white/90"
                          >
                            Open ticket <ArrowRight size={11} />
                          </Link>
                        )}
                        {first && (
                          <a
                            href={`/api/tickets/${encodeURIComponent(first)}/receipt?s=${encodeURIComponent(
                              signTicket(first)
                            )}`}
                            className="inline-flex items-center gap-1.5 rounded-full border border-white/12 px-4 py-2 text-[9.5px] font-bold uppercase tracking-[0.16em] text-white/60 transition hover:border-white/25 hover:text-white"
                          >
                            <ReceiptText size={11} /> Receipt PDF
                          </a>
                        )}
                        {b.codes.length > 0 && (
                          <span className="inline-flex items-center rounded-full border border-white/10 px-3 py-2 font-mono text-[10px] tracking-wider text-white/35">
                            {b.codes.length} code{b.codes.length === 1 ? "" : "s"}
                          </span>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* ---------- favourites ---------- */}
      {tab === "favourites" && (
        <section className="mt-8" data-account-favourites>
          <h2 className="font-display text-2xl font-semibold tracking-tight">Favourites</h2>
          <p className="mt-1 text-[12.5px] text-white/40">
            Saved to your account, so the heart follows you between phone and laptop.
          </p>

          {favourites.length === 0 ? (
            <div className="mt-5">
              <Empty
                icon={Heart}
                title="Nothing saved yet"
                body="Tap the heart on any product and it waits here — prices and stock are read live, so nothing goes stale."
                action={{ href: "/shop", label: "Find something to save" }}
              />
            </div>
          ) : (
            <ul className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {favourites.map((p) => (
                <li
                  key={p.slug}
                  data-account-favourite={p.slug}
                  className="group relative overflow-hidden rounded-[1.4rem] border border-white/10 bg-navy-900/50"
                >
                  <Link href={`/product/${p.slug}`} className="block">
                    <div className="relative aspect-[4/3] overflow-hidden bg-navy-800">
                      <img
                        src={asset(p.image)}
                        alt={p.name}
                        className="h-full w-full object-cover transition duration-700 group-hover:scale-[1.04]"
                        loading="lazy"
                      />
                      {!p.active && (
                        <span className="absolute left-3 top-3 rounded-full bg-ink/90 px-2.5 py-1 text-[9px] font-bold uppercase tracking-[0.14em] text-white/70">
                          No longer sold
                        </span>
                      )}
                    </div>
                    <div className="p-4">
                      <h3 className="line-clamp-2 font-display text-[15px] font-semibold leading-snug">
                        {p.name}
                      </h3>
                      <p className="mt-1 text-[12.5px] text-white/50">{lkr(p.price)}</p>
                    </div>
                  </Link>
                  <div className="flex items-center justify-between gap-2 px-4 pb-4">
                    <Link
                      href={`/product/${p.slug}`}
                      className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3.5 py-2 text-[9.5px] font-bold uppercase tracking-[0.14em] text-white/75 transition hover:bg-white/20 hover:text-white"
                    >
                      View <ArrowRight size={10} />
                    </Link>
                    <FavouriteButton slug={p.slug} name={p.name} variant="card" className="static" />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* ---------- profile ---------- */}
      {tab === "profile" && (
        <section className="mt-8" data-account-profile>
          <h2 className="font-display text-2xl font-semibold tracking-tight">My details</h2>
          <p className="mt-1 text-[12.5px] text-white/40">
            The shop prefills the checkout from here — name, phone and the address the courier
            needs.
          </p>

          <div className="mt-5 rounded-[1.5rem] border border-white/10 bg-navy-900/50 p-5 sm:p-6">
            <ProfileForm
              customer={{
                name: customer.name,
                email: customer.email,
                phone: customer.phone,
                addressLine: customer.addressLine,
                city: customer.city,
                district: customer.district,
                postal: customer.postal,
              }}
            />
          </div>

          <div className="mt-4 rounded-[1.5rem] border border-white/10 bg-navy-900/50 p-5 sm:p-6">
            <h3 className="font-display text-lg font-semibold">Password</h3>
            <p className="mt-1 text-[12px] text-white/40">
              Change it whenever you like. The shop never emails passwords — if it is lost, the
              office can set a new one.
            </p>
            <PasswordForm />
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[1.5rem] border border-white/10 bg-navy-900/50 p-5 sm:p-6">
            <div>
              <h3 className="font-display text-lg font-semibold">Session</h3>
              <p className="mt-1 text-[12px] text-white/40">
                Signed in on this device. Signing out leaves your orders and tickets untouched.
              </p>
            </div>
            <SignOutButton />
          </div>
        </section>
      )}

      <p className="mt-10 text-center text-[11px] leading-relaxed text-white/25">
        {PAYMENT_LABEL.cod} · {PAYMENT_LABEL.transfer} · collected at the school shop or
        delivered across Sri Lanka.
      </p>
    </main>
  );
}
