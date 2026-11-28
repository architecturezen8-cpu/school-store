"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  BadgeCheck,
  Banknote,
  Building2,
  Check,
  ChevronLeft,
  MessageCircle,
  ShieldCheck,
  Store,
  Truck,
} from "lucide-react";
import ProductImage from "@/components/ProductImage";
import { Spinner } from "@/components/Spinner";
import { useCart } from "@/components/context/CartContext";
import { lkr } from "@/lib/format";
import { errorMessage } from "@/lib/errors";
import {
  DISTRICTS,
  PAYMENT_LABEL,
  hasBankDetails,
  whatsappDigits,
  type Order,
  type OrderSettings,
} from "@/lib/orders/shared";
import type { CustomerIdentity } from "@/lib/customers/shared";

/**
 * The checkout, as one page.
 *
 * Three questions, in the order people actually ask them: how am I getting this,
 * who am I, and how am I paying. Everything that can be decided for the buyer is
 * decided — the delivery fee, whether it is free, whether a transfer is even
 * offered — and the summary sits beside the form so the total never surprises
 * anyone at the last tap.
 *
 * There is no wizard. A step-by-step checkout hides the £400 delivery fee behind
 * a "next", and this shop sells to parents who are doing it on a phone in a
 * corridor between periods.
 */

type Result = {
  order: Order;
  token: string;
  email: { queued: boolean };
};

const inputBase =
  "w-full rounded-2xl border border-white/12 bg-black/30 px-4 py-3.5 text-sm text-white " +
  "outline-none transition placeholder:text-white/30 focus:border-gold/60 focus:bg-black/40";

function Label({ children, hint }: { children: React.ReactNode; hint?: string }) {
  return (
    <span className="flex items-baseline justify-between gap-3">
      <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/45">
        {children}
      </span>
      {hint && <span className="text-[10.5px] text-white/30">{hint}</span>}
    </span>
  );
}

function Step({ n, title, note }: { n: number; title: string; note?: string }) {
  return (
    <div className="flex items-center gap-3">
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-gold/40 bg-gold/10 text-[11px] font-bold text-gold">
        {n}
      </span>
      <div className="min-w-0">
        <h2 className="font-display text-[17px] font-semibold leading-none">{title}</h2>
        {note && <p className="mt-1 text-[11.5px] text-white/40">{note}</p>}
      </div>
    </div>
  );
}

export default function CheckoutView({
  settings,
  customer,
}: {
  settings: OrderSettings;
  customer: CustomerIdentity;
}) {
  const router = useRouter();
  const { items, subtotal, clear } = useCart();
  const base = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

  const [fulfilment, setFulfilment] = useState<"pickup" | "delivery">("delivery");
  const [payment, setPayment] = useState<"cod" | "transfer">("cod");
  // Prefilled from the account. Email is the account itself and stays read-only:
  // the confirmation, the invoice and the tickets all follow that address.
  const [name, setName] = useState(customer.name);
  const [email] = useState(customer.email);
  const [phone, setPhone] = useState(customer.phone);
  const [addressLine, setAddressLine] = useState(customer.addressLine);
  const [city, setCity] = useState(customer.city);
  const [district, setDistrict] = useState(customer.district || "Matale");
  const [postal, setPostal] = useState(customer.postal);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const [done, setDone] = useState<Result | null>(null);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [done]);

  const delivery = useMemo(() => {
    if (fulfilment === "pickup" || subtotal <= 0) return 0;
    if (settings.freeOver > 0 && subtotal >= settings.freeOver) return 0;
    return settings.deliveryFee;
  }, [fulfilment, subtotal, settings]);
  const total = subtotal + delivery;
  const count = items.reduce((n, i) => n + i.qty, 0);
  /** Whether a transfer can be offered — see `DEFAULT_ORDER_SETTINGS`. */
  const bankReady = hasBankDetails(settings);

  const missing = {
    name: name.trim().length < 2,
    email: !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim()),
    phone: phone.replace(/[^\d]/g, "").length < 7,
  };
  const addressMissing =
    fulfilment === "delivery" && (!addressLine.trim() || !city.trim() || !district.trim());
  const canSubmit = !missing.name && !missing.email && !missing.phone && !addressMissing && count > 0;

  async function place(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    setError(null);
    if (!canSubmit) {
      setError(
        missing.name || missing.email || missing.phone
          ? "We need your name, an email and a phone number — the email is where the confirmation goes."
          : addressMissing
            ? "A delivery needs a street address, a town and a district."
            : "Your bag is empty."
      );
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`${base}/api/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim(),
          phone: phone.trim(),
          note: note.trim(),
          fulfilment,
          payment,
          addressLine: addressLine.trim(),
          city: city.trim(),
          district,
          postal: postal.trim(),
          items: items.map((i) => ({
            slug: i.slug,
            qty: i.qty,
            variant: i.variant ?? "",
            colour: i.colour,
            size: i.size,
          })),
        }),
      });
      if (!res.headers.get("content-type")?.includes("application/json")) {
        throw new Error(
          "Checkout needs the live store server. This is a read-only preview of the catalogue."
        );
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Could not place the order.");
      setDone({ order: data.order, token: data.token ?? "", email: data.email ?? { queued: false } });
      clear();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  /* ---------------------------------------------------------------- *
   *  Placed
   * ---------------------------------------------------------------- */
  if (done) {
    const order = done.order;
    const pickup = order.fulfilment === "pickup";
    const transfer = order.payment === "transfer";
    const wa = whatsappDigits(settings.whatsapp);
    const orderHref = `${base}/order/${encodeURIComponent(order.reference)}?t=${encodeURIComponent(
      done.token
    )}`;

    return (
      <main className="mx-auto w-full max-w-3xl px-4 pb-24 pt-28 sm:px-6">
        <div
          data-order-placed
          className="relative overflow-hidden rounded-[2rem] border border-white/10 bg-navy-900/70 p-7 sm:p-10"
        >
          <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-gold/10 blur-3xl" />
          <span className="grid h-12 w-12 place-items-center rounded-full bg-gold text-ink">
            <Check size={22} strokeWidth={3} />
          </span>
          <h1 className="mt-5 font-display text-3xl font-semibold tracking-tight">Order placed.</h1>
          <p className="mt-2 max-w-lg text-[13.5px] leading-relaxed text-white/60">
            {done.email.queued
              ? `A confirmation is on its way to ${order.email} — with your invoice as a PDF attached. It is also in your account, under My orders.`
              : `Keep this reference safe. The email could not be sent, so the order is in your account instead — My orders, then this reference.`}
          </p>

          <div className="mt-6 flex flex-wrap items-center gap-3 rounded-2xl border border-gold/30 bg-gold/[0.06] px-5 py-4">
            <span className="text-[10px] font-semibold uppercase tracking-[0.2em] text-gold">
              Reference
            </span>
            <span className="font-display text-xl tracking-[0.14em] text-white" data-order-reference>
              {order.reference}
            </span>
          </div>

          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            <div className="rounded-2xl bg-black/30 p-5">
              <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/40">
                {pickup ? "Collecting" : "Delivery"}
              </p>
              <p className="mt-2 text-[13px] leading-relaxed text-white/70">
                {pickup ? settings.pickupNote : `${order.addressLine}, ${order.city}, ${order.district}`}
              </p>
            </div>
            <div className="rounded-2xl bg-black/30 p-5">
              <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/40">
                Payment
              </p>
              <p className="mt-2 text-[13px] leading-relaxed text-white/70">
                {transfer
                  ? `Bank transfer · ${lkr(order.total)}`
                  : `${PAYMENT_LABEL[order.payment]} · ${lkr(order.total)}`}
              </p>
            </div>
          </div>

          {transfer && (
            <div className="mt-3 rounded-2xl border border-white/10 bg-black/30 p-5">
              <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/40">
                One more step
              </p>
              <p className="mt-2 text-[13px] leading-relaxed text-white/70">
                Transfer <strong className="text-white">{lkr(order.total)}</strong> to{" "}
                <strong className="text-white">{settings.bankName}</strong>, account{" "}
                <strong className="text-white">{settings.bankAccountNumber}</strong>, using{" "}
                <strong className="text-white">{order.reference}</strong> as the reference — then send
                the slip on your order page{wa ? " or on WhatsApp" : ""}. We pack it the moment it
                clears.
              </p>
            </div>
          )}

          <div className="mt-7 flex flex-wrap items-center gap-3">
            <Link
              href={orderHref}
              className="inline-flex items-center gap-2 rounded-full bg-gold px-6 py-3.5 text-[11px] font-extrabold uppercase tracking-[0.22em] text-ink transition hover:brightness-105"
            >
              {transfer ? "Upload the slip" : "View your order"} <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            {transfer && wa && (
              <a
                href={`https://wa.me/${wa}?text=${encodeURIComponent(
                  `Slip for order ${order.reference} — ${lkr(order.total)}`
                )}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 rounded-full border border-white/15 px-6 py-3.5 text-[11px] font-semibold uppercase tracking-[0.2em] text-white/70 transition hover:border-stock/50 hover:text-white"
              >
                <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
              </a>
            )}
            <Link
              href="/shop"
              className="inline-flex items-center gap-2 rounded-full px-4 py-3.5 text-[11px] font-semibold uppercase tracking-[0.18em] text-white/45 transition hover:text-white"
            >
              Keep shopping
            </Link>
          </div>
        </div>
      </main>
    );
  }

  /* ---------------------------------------------------------------- *
   *  Empty
   * ---------------------------------------------------------------- */
  if (items.length === 0) {
    return (
      <main className="mx-auto w-full max-w-lg px-4 pb-24 pt-32 text-center sm:px-6">
        <span className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-white/5 text-white/40">
          <Store className="h-6 w-6" />
        </span>
        <h1 className="mt-5 font-display text-2xl font-semibold">Your bag is empty</h1>
        <p className="mt-2 text-[13.5px] text-white/50">
          Nothing to check out yet — the shop has caps, ties, scarves and the rest.
        </p>
        <Link
          href="/shop"
          className="mt-6 inline-flex items-center gap-2 rounded-full bg-gold px-6 py-3.5 text-[11px] font-extrabold uppercase tracking-[0.22em] text-ink"
        >
          Browse the shop <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </main>
    );
  }

  /* ---------------------------------------------------------------- *
   *  The form
   * ---------------------------------------------------------------- */
  return (
    <main className="mx-auto w-full max-w-6xl px-4 pb-24 pt-28 sm:px-6 lg:px-8">
      <Link
        href="/shop"
        className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-white/45 transition hover:text-white"
      >
        <ChevronLeft className="h-3.5 w-3.5" /> Back to the shop
      </Link>

      <header className="mt-6">
        <p className="text-[10px] font-semibold uppercase tracking-[0.3em] text-gold">Checkout</p>
        <h1 className="mt-3 max-w-xl font-display text-[2rem] font-semibold leading-[1.1] tracking-tight sm:text-[2.6rem]">
          {count === 1 ? "One thing" : `${count} things`}, and a minute of your time.
        </h1>
        <p className="mt-3 max-w-lg text-[13.5px] leading-relaxed text-white/50">
          No account, no card. Say where it goes and how you will pay — the school shop packs it
          from there.
        </p>
      </header>

      <form onSubmit={place} className="mt-8 grid gap-4 lg:grid-cols-[1.45fr_1fr] lg:items-start">
        <div className="space-y-4">
          {/* 1 — fulfilment */}
          <section className="rounded-[1.6rem] border border-white/10 bg-navy-900/45 p-6 sm:p-7">
            <Step n={1} title="How you'll get it" note="Collecting is free — the shop is by the pavilion." />
            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setFulfilment("pickup")}
                data-fulfilment="pickup"
                aria-pressed={fulfilment === "pickup"}
                className={`group relative rounded-2xl border p-4 text-left transition ${
                  fulfilment === "pickup"
                    ? "border-gold/60 bg-gold/[0.07] shadow-[0_0_0_1px_rgba(255,212,68,0.35)]"
                    : "border-white/10 bg-black/20 hover:border-white/25"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <Store
                    className={`h-5 w-5 ${fulfilment === "pickup" ? "text-gold" : "text-white/40"}`}
                  />
                  {fulfilment === "pickup" && (
                    <span className="grid h-5 w-5 place-items-center rounded-full bg-gold text-ink">
                      <Check size={12} strokeWidth={3} />
                    </span>
                  )}
                </div>
                <p className="mt-3 text-[14px] font-semibold text-white">Collect at school</p>
                <p className="mt-1 text-[11.5px] leading-relaxed text-white/45">
                  Weekdays at the school shop
                </p>
                <p className="mt-2 text-[12px] font-semibold text-stock">Free</p>
              </button>

              <button
                type="button"
                onClick={() => setFulfilment("delivery")}
                data-fulfilment="delivery"
                aria-pressed={fulfilment === "delivery"}
                className={`group relative rounded-2xl border p-4 text-left transition ${
                  fulfilment === "delivery"
                    ? "border-gold/60 bg-gold/[0.07] shadow-[0_0_0_1px_rgba(255,212,68,0.35)]"
                    : "border-white/10 bg-black/20 hover:border-white/25"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <Truck
                    className={`h-5 w-5 ${fulfilment === "delivery" ? "text-gold" : "text-white/40"}`}
                  />
                  {fulfilment === "delivery" && (
                    <span className="grid h-5 w-5 place-items-center rounded-full bg-gold text-ink">
                      <Check size={12} strokeWidth={3} />
                    </span>
                  )}
                </div>
                <p className="mt-3 text-[14px] font-semibold text-white">Deliver to me</p>
                <p className="mt-1 text-[11.5px] leading-relaxed text-white/45">
                  Island-wide, 2–4 days
                </p>
                <p className="mt-2 text-[12px] font-semibold text-white/80" data-delivery-price>
                  {settings.freeOver > 0 && subtotal >= settings.freeOver
                    ? "Free on this order"
                    : lkr(settings.deliveryFee)}
                  {settings.freeOver > 0 && subtotal < settings.freeOver && (
                    <span className="ml-1 font-normal text-white/35">
                      · free over {lkr(settings.freeOver)}
                    </span>
                  )}
                </p>
              </button>
            </div>

            {fulfilment === "delivery" && (
              <div
                data-address-block
                className="mt-5 grid gap-3 rounded-2xl border border-white/8 bg-black/20 p-4 sm:grid-cols-2"
              >
                <label className="block sm:col-span-2">
                  <Label>Street address</Label>
                  <input
                    value={addressLine}
                    onChange={(e) => setAddressLine(e.target.value)}
                    placeholder="No. 12, Temple Road"
                    aria-label="Street address"
                    autoComplete="street-address"
                    className={`mt-1.5 ${inputBase} ${
                      touched && !addressLine.trim() ? "border-red-400/50" : ""
                    }`}
                  />
                </label>
                <label className="block">
                  <Label>Town</Label>
                  <input
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    placeholder="Matale"
                    aria-label="Town"
                    autoComplete="address-level2"
                    className={`mt-1.5 ${inputBase} ${touched && !city.trim() ? "border-red-400/50" : ""}`}
                  />
                </label>
                <label className="block">
                  <Label>District</Label>
                  <select
                    value={district}
                    onChange={(e) => setDistrict(e.target.value)}
                    aria-label="District"
                    className={`mt-1.5 ${inputBase} appearance-none`}
                  >
                    {DISTRICTS.map((d) => (
                      <option key={d} value={d} className="bg-navy-900 text-white">
                        {d}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block sm:col-span-2">
                  <Label hint="optional">Postal code</Label>
                  <input
                    value={postal}
                    onChange={(e) => setPostal(e.target.value)}
                    placeholder="21000"
                    aria-label="Postal code"
                    autoComplete="postal-code"
                    className={`mt-1.5 ${inputBase}`}
                  />
                </label>
              </div>
            )}
          </section>

          {/* 2 — who */}
          <section className="rounded-[1.6rem] border border-white/10 bg-navy-900/45 p-6 sm:p-7">
            <Step n={2} title="Who it's for" note="Taken from your account — change the name or phone if this one is for somebody else." />
            <p className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-white/10 bg-black/20 px-4 py-2.5 text-[11.5px] text-white/45">
              <ShieldCheck size={13} className="text-gold/70" />
              Signed in as <span className="text-white/75">{customer.email}</span>
              <Link
                href="/account/sign-in?next=/checkout"
                className="ml-auto text-white/45 underline underline-offset-4 hover:text-white"
              >
                Switch account
              </Link>
            </p>
            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              <label className="block sm:col-span-2">
                <Label>Full name</Label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Nimal Perera"
                  aria-label="Full name"
                  autoComplete="name"
                  required
                  className={`mt-1.5 ${inputBase} ${
                    touched && missing.name ? "border-red-400/50" : ""
                  }`}
                />
              </label>
              <label className="block">
                <Label>Email</Label>
                <input
                  value={email}
                  readOnly
                  type="email"
                  inputMode="email"
                  aria-label="Email"
                  autoComplete="email"
                  aria-readonly="true"
                  className={`mt-1.5 ${inputBase} cursor-not-allowed text-white/55`}
                />
                <span className="mt-1 block text-[10.5px] text-white/30">
                  Your account email — the invoice and updates go here.
                </span>
              </label>
              <label className="block">
                <Label hint="so the courier can call">Phone</Label>
                <input
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  type="tel"
                  inputMode="tel"
                  placeholder="077 123 4567"
                  aria-label="Phone"
                  autoComplete="tel"
                  required
                  className={`mt-1.5 ${inputBase} ${
                    touched && missing.phone ? "border-red-400/50" : ""
                  }`}
                />
              </label>
            </div>
          </section>

          {/* 3 — payment */}
          <section className="rounded-[1.6rem] border border-white/10 bg-navy-900/45 p-6 sm:p-7">
            <Step n={3} title="How you'll pay" note="Nothing is charged on this page." />
            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setPayment("cod")}
                data-payment="cod"
                aria-pressed={payment === "cod"}
                className={`rounded-2xl border p-4 text-left transition ${
                  payment === "cod"
                    ? "border-gold/60 bg-gold/[0.07] shadow-[0_0_0_1px_rgba(255,212,68,0.35)]"
                    : "border-white/10 bg-black/20 hover:border-white/25"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <Banknote
                    className={`h-5 w-5 ${payment === "cod" ? "text-gold" : "text-white/40"}`}
                  />
                  {payment === "cod" && (
                    <span className="grid h-5 w-5 place-items-center rounded-full bg-gold text-ink">
                      <Check size={12} strokeWidth={3} />
                    </span>
                  )}
                </div>
                <p className="mt-3 text-[14px] font-semibold text-white">
                  {fulfilment === "pickup" ? "Cash at the counter" : "Cash on delivery"}
                </p>
                <p className="mt-1 text-[11.5px] leading-relaxed text-white/45">
                  {fulfilment === "pickup"
                    ? "Pay when you collect"
                    : "Pay the courier when it arrives"}
                </p>
              </button>

              {/*
                Only offered when the school has actually stored an account.

                An empty account is not "we will fill it in later" — it is a
                parent with a receipt in their hand and nowhere to send it. Cash
                is always available, so nothing is lost by hiding this.
              */}
              {bankReady && (
                <button
                  type="button"
                  onClick={() => setPayment("transfer")}
                  data-payment="transfer"
                  aria-pressed={payment === "transfer"}
                  className={`rounded-2xl border p-4 text-left transition ${
                    payment === "transfer"
                      ? "border-gold/60 bg-gold/[0.07] shadow-[0_0_0_1px_rgba(255,212,68,0.35)]"
                      : "border-white/10 bg-black/20 hover:border-white/25"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <Building2
                      className={`h-5 w-5 ${payment === "transfer" ? "text-gold" : "text-white/40"}`}
                    />
            {payment === "transfer" && (
                      <span className="grid h-5 w-5 place-items-center rounded-full bg-gold text-ink">
                        <Check size={12} strokeWidth={3} />
                      </span>
                    )}
                  </div>
                  <p className="mt-3 text-[14px] font-semibold text-white">Bank transfer</p>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-white/45">
                    Account details and a slip upload come next
                  </p>
                </button>
              )}
            </div>

            {/* Why there is no transfer option — a missing card with no reason
                reads as a bug; one sentence turns it into a fact. */}
            {!bankReady && (
              <p className="mt-3 rounded-xl border border-white/8 bg-black/20 px-4 py-3 text-[11.5px] leading-relaxed text-white/45">
                The school has not published a bank account yet, so a transfer cannot be offered —
                pay cash and the shop will sort the rest.
              </p>
            )}

            {payment === "transfer" && (
              <p className="mt-3 rounded-xl border border-white/8 bg-black/20 px-4 py-3 text-[11.5px] leading-relaxed text-white/50">
                Your items are held for {settings.holdHours > 0 ? `${settings.holdHours} hours` : "two days"}{" "}
                while the transfer clears. Send the slip from your order page — or on WhatsApp — and the
                office marks it paid.
              </p>
            )}

            <label className="mt-4 block">
              <Label hint="optional">A note for the school</Label>
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={2}
                placeholder="Anything we should know — a size swap, a class name, a gate number…"
                aria-label="Note for the school"
                className={`mt-1.5 ${inputBase} resize-none`}
              />
            </label>
          </section>
        </div>

        {/* summary */}
        <aside className="lg:sticky lg:top-24">
          <div className="rounded-[1.6rem] border border-white/10 bg-gradient-to-b from-navy-900/80 to-navy-950/80 p-6">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-lg font-semibold">Your bag</h2>
              <span className="rounded-full bg-white/8 px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-white/60">
                {count} item{count === 1 ? "" : "s"}
              </span>
            </div>

            <ul className="mt-4 max-h-72 space-y-3 overflow-y-auto pr-1" data-checkout-items>
              {items.map((i) => (
                <li key={i.id} className="flex gap-3">
                  <div className="h-14 w-14 shrink-0 overflow-hidden rounded-xl bg-white/5">
                    <ProductImage src={i.image} alt={i.name} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] font-medium text-white/90">{i.name}</p>
                    <p className="mt-0.5 truncate text-[11px] text-white/40">
                      {i.variant ? `${i.variant} · ` : ""}× {i.qty}
                    </p>
                  </div>
                  <p className="shrink-0 text-[12.5px] text-white/70">{lkr(i.price * i.qty)}</p>
                </li>
              ))}
            </ul>

            <dl className="mt-5 space-y-1.5 border-t border-white/10 pt-4 text-[12.5px]">
              <div className="flex justify-between text-white/55">
                <dt>Subtotal</dt>
                <dd>{lkr(subtotal)}</dd>
              </div>
              <div className="flex justify-between text-white/55">
                <dt>{fulfilment === "pickup" ? "Collect at school" : "Delivery"}</dt>
                <dd data-checkout-delivery>{delivery === 0 ? "Free" : lkr(delivery)}</dd>
              </div>
              <div className="flex items-baseline justify-between border-t border-white/10 pt-3 text-[16px] font-semibold">
                <dt>Total</dt>
                <dd data-checkout-total>{lkr(total)}</dd>
              </div>
            </dl>

            {error && (
              <p
                role="alert"
                className="mt-4 rounded-xl border border-red-400/30 bg-red-500/10 px-4 py-2.5 text-[11.5px] leading-relaxed text-red-200"
              >
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={busy}
              aria-busy={busy}
              data-checkout-submit
              className="mt-5 flex w-full items-center justify-center gap-2 rounded-full bg-gold py-4 text-[11px] font-extrabold uppercase tracking-[0.22em] text-ink transition enabled:hover:shadow-[0_0_36px_rgba(255,212,68,0.25)] disabled:opacity-60"
            >
              {busy ? (
                <>
                  <Spinner size={14} /> Placing the order…
                </>
              ) : (
                <>
                  Place order · {lkr(total)} <ArrowRight className="h-3.5 w-3.5" />
                </>
              )}
            </button>

            <ul className="mt-4 space-y-1.5 text-[11px] text-white/35">
              <li className="flex items-center gap-2">
                <ShieldCheck className="h-3.5 w-3.5 text-white/30" /> Nothing is charged on this page
              </li>
              <li className="flex items-center gap-2">
                <BadgeCheck className="h-3.5 w-3.5 text-white/30" /> Confirmation email with the
                reference
              </li>
            </ul>
          </div>

          <p className="mt-3 px-2 text-[11px] leading-relaxed text-white/25">
            Prices are checked again on the server when the order is placed, so the total here is the
            total you will be asked for.
          </p>
        </aside>
      </form>
    </main>
  );
}
