"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowRight, Check, Minus, Plus, X } from "lucide-react";
import DownloadReceipt from "@/components/DownloadReceipt";
import { Spinner } from "@/components/Spinner";
import { lkr } from "@/lib/format";
import type { CollegeEvent, Tier } from "@/data/seed";
import { fullDate } from "@/lib/dates";
import { errorMessage } from "@/lib/errors";
import { useCustomer } from "@/components/context/CustomerContext";
import { usePathname } from "next/navigation";
import Link from "next/link";

const STEPS = ["Tickets", "Details", "Confirmed"];

/**
 * The most of one ticket type a single order may hold.
 *
 * This is an *order* limit, not the stock: a tier with four seats left can only
 * sell four, whatever this number says. The stepper used to stop at 8 no matter
 * what the office had set, so a tier capped at three still let a buyer ask for
 * eight and only found out when the server said no.
 */
const ORDER_LIMIT = 8;

/**
 * Seats left on a tier, or null when the tier has no cap.
 *
 * The live count (fetched when the modal opens) wins over the one baked into the
 * page, because event pages are cached for a minute and the office may have just
 * sold the last few seats over the counter.
 */
function seatsLeftOf(t: Tier, live: Record<string, number | null>): number | null {
  if (Object.prototype.hasOwnProperty.call(live, t.id)) return live[t.id];
  if (t.capacity === null || t.capacity === undefined) return null;
  return Math.max(0, t.capacity - (t.sold ?? 0));
}

/** How many of this tier one order may contain: the order limit, or what is left. */
function capOf(t: Tier, live: Record<string, number | null>): number {
  const left = seatsLeftOf(t, live);
  return left === null ? ORDER_LIMIT : Math.min(ORDER_LIMIT, Math.max(0, left));
}

export default function TicketBooking({
  event,
  onClose,
}: {
  event: CollegeEvent | null;
  onClose: () => void;
}) {
  const { customer, signedIn } = useCustomer();
  const pathname = usePathname() ?? "/tickets";
  const [step, setStep] = useState(1);
  const [qty, setQty] = useState<Record<string, number>>({});
  /** Seats left per tier, straight from the database. Missing = use the page. */
  const [live, setLive] = useState<Record<string, number | null>>({});
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [ref, setRef] = useState("");
  /**
   * One entry per person. Four seats is four QRs, each admitting one, so the
   * confirmation screen shows all of them — the same codes that were emailed.
   */
  const [tickets, setTickets] = useState<
    { seq: number; token: string; signature: string }[]
  >([]);
  const [emailSent, setEmailSent] = useState(false);
  /** True when the server accepted an email for delivery; the log holds the rest. */
  const [emailQueued, setEmailQueued] = useState(false);
  /** How many ticket emails went out — one per person, so usually the seat count. */
  const [emailsSent, setEmailsSent] = useState(0);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // reset whenever a new event opens
  useEffect(() => {
    if (!event) return;
    setStep(1);
    setName(customer?.name ?? "");
    setEmail(customer?.email ?? "");
    setPhone(customer?.phone ?? "");
    setRef("");
    setTried(false);
    setError(null);
    setLive({});
    const first = event.tiers[0];
    setQty(first && capOf(first, {}) > 0 ? { [first.id]: 1 } : {});
  }, [event, customer]);

  /**
   * Ask the database how many seats are really left, once per open.
   *
   * Nothing depends on this arriving: the page's own counts are the fallback, and
   * the server refuses an over-book anyway. It simply means "3 left" on screen is
   * today's number rather than the one cached a minute ago.
   */
  useEffect(() => {
    if (!event) return;
    let alive = true;
    const base = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
    fetch(`${base}/api/events/${encodeURIComponent(event.slug)}/seats`, {
      cache: "no-store",
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { tiers?: { id: string; left: number | null }[] } | null) => {
        if (!alive || !json?.tiers) return;
        const next: Record<string, number | null> = {};
        for (const t of json.tiers) next[t.id] = t.left;
        setLive(next);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [event]);

  /**
   * A count that no longer fits must come down the moment the truth arrives:
   * eight seats held against a tier that has two left is the same bug in reverse.
   */
  useEffect(() => {
    if (!event) return;
    setQty((q) => {
      let changed = false;
      const next = { ...q };
      for (const t of event.tiers) {
        const cap = capOf(t, live);
        const want = next[t.id] ?? 0;
        if (want > cap) {
          next[t.id] = cap;
          changed = true;
        }
      }
      return changed ? next : q;
    });
  }, [event, live]);

  useEffect(() => {
    if (!event) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [event, onClose]);

  const total = useMemo(
    () =>
      event
        ? event.tiers.reduce((sum, t) => sum + (qty[t.id] ?? 0) * t.price, 0)
        : 0,
    [event, qty]
  );

  const count = useMemo(
    () => event?.tiers.reduce((n, t) => n + (qty[t.id] ?? 0), 0) ?? 0,
    [event, qty]
  );

  const chosen = useMemo(
    () =>
      event
        ? event.tiers.filter((t) => (qty[t.id] ?? 0) > 0)
        : [],
    [event, qty]
  );

  if (!event) return null;

  const bump = (t: Tier, delta: number) =>
    setQty((q) => ({
      ...q,
      // Capped by what is actually left, never by the order limit alone.
      [t.id]: Math.max(0, Math.min(capOf(t, live), (q[t.id] ?? 0) + delta)),
    }));

  const advance = () => {
    if (step === 1) {
      if (count === 0) return;
      setStep(2);
      return;
    }
    if (step === 2) {
      // An empty form used to do nothing at all, which reads as a broken
      // button. Flip `tried` so the missing fields can explain themselves.
      if (!name.trim() || !email.trim() || !email.includes("@")) {
        setTried(true);
        return;
      }
      void book();
    }
  };

  /** Seats are reserved server-side; the reference comes back from the API. */
  async function book() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/api/bookings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: event!.slug,
          name,
          email,
          phone,
          tiers: event!.tiers
            .filter((t) => (qty[t.id] ?? 0) > 0)
            .map((t) => ({ id: t.id, qty: qty[t.id] })),
        }),
      });
      if (!res.headers.get("content-type")?.includes("application/json")) {
        throw new Error(
          "Ticket booking needs the live store server. This is a read-only preview."
        );
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Could not complete the booking.");
      setRef(data.booking.reference);
      setTickets(
        Array.isArray(data.booking.tickets) && data.booking.tickets.length
          ? data.booking.tickets.map(
              (t: { seq: number; token: string; signature?: string }) => ({
                seq: t.seq,
                token: t.token,
                signature: t.signature ?? "",
              })
            )
          : [{ seq: 1, token: data.booking.token, signature: data.booking.signature ?? "" }]
      );
      setEmailsSent(Number(data.email?.tickets ?? 0));
      // One message now carries every code, so this is no longer "one per
      // person" — it is one email with all of them in it. `queued` means the
      // server has taken it and is sending in the background; nothing here says
      // "delivered", because at this instant it is not.
      setEmailQueued(Boolean(data.email?.queued ?? data.email?.sent));
      setEmailSent(Boolean(data.email?.sent));
      setStep(3);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  /** Each ticket's artwork, rendered by the server with that ticket's own QR. */
  const ticketImages = tickets.map((t) => ({
    seq: t.seq,
    src: `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/api/tickets/${encodeURIComponent(
      t.token
    )}/image?s=${encodeURIComponent(t.signature)}`,
  }));

  return createPortal(
    <div
      className="fixed inset-0 z-[999] flex items-center justify-center px-4 py-8"
      role="dialog"
      aria-modal="true"
      aria-label={`Book tickets — ${event.title}`}
    >
      <div className="absolute inset-0 bg-ink/90" onClick={onClose} />

      <div className="relative max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-[1.75rem] border border-white/10 bg-ink shadow-[0_40px_120px_rgba(0,0,0,0.85)]">
        {/* header */}
        <div className="border-b border-white/8 px-7 pb-5 pt-7">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.26em] text-gold">
                Book Tickets
              </p>
              <h3 className="mt-2.5 font-display text-2xl font-semibold leading-tight tracking-tight">
                {event.title}
              </h3>
              <p className="mt-1.5 text-[13px] text-white/60">
                {fullDate(event.date)} · {event.venue}, {event.city}
              </p>
            </div>
            <button
              onClick={onClose}
              aria-label="Close booking"
              className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-white/55 transition-colors hover:bg-navy-900 hover:text-white"
            >
              <X size={17} />
            </button>
          </div>

          {/* step indicator */}
          <div className="mt-6 flex items-center gap-1.5 sm:gap-2">
            {STEPS.map((label, i) => {
              const n = i + 1;
              const done = step > n;
              const active = step === n;
              return (
                <div key={label} className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
                  <span
                    className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-[10px] font-bold transition-colors ${
                      done
                        ? "bg-gold text-ink"
                        : active
                          ? "bg-white text-ink"
                          : "bg-navy-900 text-white/60"
                    }`}
                  >
                    {done ? <Check size={11} /> : n}
                  </span>
                  <span
                    className={`truncate text-[9px] font-semibold uppercase tracking-[0.04em] sm:text-[11px] sm:tracking-[0.14em] ${
                      active ? "text-white" : "text-white/60"
                    }`}
                  >
                    {label}
                  </span>
                  {i < STEPS.length - 1 && (
                    <span className="hidden h-px flex-1 bg-white/10 sm:block" />
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* ---------------- step 1 : tickets ---------------- */}
        {step === 1 && (
          <div className="px-7 py-6">
            <div className="space-y-3">
              {event.tiers.map((t) => {
                const on = (qty[t.id] ?? 0) > 0;
                const left = seatsLeftOf(t, live);
                const cap = capOf(t, live);
                const soldOut = cap === 0;
                return (
                  <div
                    key={t.id}
                    data-tier={t.id}
                    data-left={left === null ? "" : String(left)}
                    className={`rounded-2xl border p-4 transition-colors duration-300 sm:p-5 ${
                      soldOut
                        ? "border-white/8 bg-navy-950 opacity-55"
                        : on
                          ? "border-white/25 bg-navy-900"
                          : "border-white/8 bg-navy-950 hover:border-white/20"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3 sm:gap-4">
                      <button
                        disabled={soldOut}
                        onClick={() =>
                          setQty((q) => ({ ...q, [t.id]: on ? 0 : Math.min(1, cap) }))
                        }
                        className="flex min-w-0 flex-1 items-start gap-3 text-left disabled:cursor-not-allowed sm:gap-3.5"
                      >
                        <span
                          className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border transition-colors ${
                            on
                              ? "border-white bg-white text-ink"
                              : "border-white/25"
                          }`}
                        >
                          {on && <Check size={11} />}
                        </span>
                        <span className="min-w-0">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="font-display text-[15px] font-semibold text-white sm:text-[17px]">
                              {t.name}
                            </span>
                            {t.note && (
                              <span className="rounded-full bg-gold px-2.5 py-0.5 text-[9px] font-bold uppercase tracking-[0.12em] text-ink">
                                {t.note}
                              </span>
                            )}
                            {/* Low stock is said out loud: a buyer picking a
                                number should not have to guess why it stops. */}
                            {left !== null && left > 0 && left <= 10 && (
                              <span
                                data-left-note={t.id}
                                className="rounded-full bg-white/10 px-2.5 py-0.5 text-[9px] font-bold uppercase tracking-[0.12em] text-white/80"
                              >
                                {left === 1 ? "Last seat" : `Only ${left} left`}
                              </span>
                            )}
                            {soldOut && (
                              <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-[9px] font-bold uppercase tracking-[0.12em] text-white/70">
                                Sold out
                              </span>
                            )}
                          </span>
                          <span className="mt-2 block space-y-1">
                            {t.perks.map((p) => (
                              <span
                                key={p}
                                className="flex items-start gap-2 text-[12.5px] leading-snug text-white/50"
                              >
                                <span className="mt-[0.4rem] h-1 w-1 shrink-0 rounded-full bg-white/25" />
                                {p}
                              </span>
                            ))}
                          </span>
                        </span>
                      </button>

                      <div className="shrink-0 text-right">
                        <p className="font-display text-[13px] font-semibold text-white sm:text-[15px]">
                          {t.price === 0 ? "Free" : lkr(t.price)}
                        </p>
                        {on && (
                          <div className="mt-3 flex items-center rounded-full bg-navy-800">
                            <button
                              onClick={() => bump(t, -1)}
                              aria-label="Remove one"
                              className="grid h-8 w-8 place-items-center rounded-l-full text-white/60 transition hover:text-white"
                            >
                              <Minus size={13} />
                            </button>
                            <span
                              data-qty={t.id}
                              className="min-w-6 text-center text-[13px] font-semibold"
                            >
                              {qty[t.id] ?? 0}
                            </span>
                            <button
                              onClick={() => bump(t, 1)}
                              disabled={(qty[t.id] ?? 0) >= cap}
                              aria-label="Add one"
                              className="grid h-8 w-8 place-items-center rounded-r-full text-white/60 transition hover:text-white disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:text-white/60"
                            >
                              <Plus size={13} />
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="mt-6 flex items-center justify-between border-t border-white/8 pt-5">
              <span className="text-[13px] text-white/60">
                {count} ticket{count === 1 ? "" : "s"}
                {count >= ORDER_LIMIT && (
                  <span className="ml-2 text-[11px] text-white/40">
                    — {ORDER_LIMIT} is the most one order can hold
                  </span>
                )}
              </span>
              <span className="font-display text-xl font-semibold">
                {total === 0 ? "Free" : lkr(total)}
              </span>
            </div>

            <button
              onClick={advance}
              disabled={count === 0}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-full bg-gold py-4 text-[11px] font-extrabold uppercase tracking-[0.22em] text-ink transition-all duration-300 disabled:cursor-not-allowed disabled:opacity-30 enabled:hover:shadow-[0_0_36px_rgba(255,212,68,0.28)]"
            >
              Continue <ArrowRight size={14} />
            </button>
          </div>
        )}

        {/* ---------------- step 2 : details ---------------- */}
        {step === 2 && (
          <div className="px-7 py-6">
            <div className="rounded-2xl bg-navy-950 p-5">
              <div className="flex items-center justify-between text-[13px]">
                <span className="text-white/60">
                  {count} ticket{count === 1 ? "" : "s"}
                  {chosen.length > 0 && ` · ${chosen[0].name}`}
                  {chosen.length > 1 && ` +${chosen.length - 1}`}
                </span>
                <span className="font-semibold text-white">{lkr(total)}</span>
              </div>
            </div>

            {!signedIn ? (
              /*
                No account, no tickets.

                The gate is here rather than at the API alone, because a parent who
                has chosen two Grandstand seats should not meet a wall of JSON after
                pressing "Confirm". The seats stay on screen above this card; the
                way through is one tap, and coming back costs one more.
              */
              <div className="mt-6 rounded-2xl border border-gold/30 bg-gold/[0.06] p-5" data-ticket-signin>
                <p className="font-display text-lg font-semibold">Sign in to book</p>
                <p className="mt-1.5 text-[12.5px] leading-relaxed text-white/60">
                  Tickets are issued to your account — that is how they reach your phone, how
                  the gate checks them, and where you find them if the email goes astray.
                </p>
                <Link
                  href={`/account/sign-in?next=${encodeURIComponent(pathname)}&reason=tickets`}
                  className="mt-4 inline-flex items-center gap-2 rounded-full bg-gold px-5 py-3 text-[10px] font-extrabold uppercase tracking-[0.2em] text-ink"
                >
                  Sign in or create an account <ArrowRight size={13} />
                </Link>
              </div>
            ) : (
              <>
                <p className="mt-4 text-[11.5px] text-white/35">
                  Booking as <span className="text-white/65">{customer?.email}</span>
                  {customer?.name ? ` · ${customer.name}` : ""}
                </p>
                <div className="mt-4 space-y-3">
                  <Field
                    label="Full name"
                    value={name}
                    onChange={setName}
                    placeholder="A. B. Perera"
                    type="text"
                    invalid={tried && !name.trim()}
                    hint="Please enter the name for the tickets."
                  />
                  <Field
                    label="Email"
                    value={email}
                    onChange={setEmail}
                    placeholder="you@example.lk"
                    type="email"
                    invalid={tried && (!email.trim() || !email.includes("@"))}
                    hint="Your account email — the e-ticket goes here."
                  />
                  <Field
                    label="Phone"
                    value={phone}
                    onChange={setPhone}
                    placeholder="+94 7X XXX XXXX"
                    type="tel"
                  />
                </div>

                <p className="mt-4 text-[12px] leading-relaxed text-white/60">
                  E-tickets are emailed the moment you book. Show the booking reference at the
                  gate.
                </p>
              </>
            )}

            {error && (
              <p
                role="alert"
                className="mt-5 rounded-xl border border-red-400/30 bg-red-500/10 px-4 py-3 text-[12.5px] text-red-200"
              >
                {error}
              </p>
            )}

            <div className="mt-6 flex gap-3">
              <button
                onClick={() => setStep(1)}
                disabled={busy}
                className="grid w-12 shrink-0 place-items-center rounded-full border border-white/15 text-white/60 transition-colors hover:border-white/40 hover:text-white"
                aria-label="Back"
              >
                <ArrowLeft size={15} />
              </button>
              {signedIn && (
              <button
                onClick={advance}
                disabled={busy}
                className="flex flex-1 items-center justify-center gap-2 rounded-full bg-gold py-4 text-[11px] font-extrabold uppercase tracking-[0.22em] text-ink transition-all duration-300 disabled:opacity-60 enabled:hover:shadow-[0_0_36px_rgba(255,212,68,0.28)]"
              >
                {busy ? (
                  <>
                    <Spinner size={14} /> Reserving…
                  </>
                ) : (
                  <>
                    Confirm booking <ArrowRight size={14} />
                  </>
                )}
              </button>
              )}
            </div>
          </div>
        )}

        {/* ---------------- step 3 : confirmed ---------------- */}
        {step === 3 && (
          <div className="px-7 py-7">
            <div className="flex items-center gap-3">
              <span className="grid h-10 w-10 place-items-center rounded-full bg-gold text-ink">
                <Check size={18} />
              </span>
              <div>
                <p className="font-display text-xl font-semibold">Booked.</p>
                <p className="text-[13px] text-white/60">
                  {emailSent
                    ? emailsSent > 1
                      ? `All ${emailsSent} tickets emailed to ${email || "your email"} — one code each, in one message`
                      : `Emailed to ${email || "your email"}`
                    : emailQueued
                      ? `On its way to ${email || "your email"} — ${tickets.length > 1 ? "the tickets are" : "the ticket is"} below as well, so there is nothing to wait for`
                      : `Booked for ${email || "your email"} — the ${tickets.length > 1 ? "tickets are" : "ticket is"} below`}
                </p>
              </div>
            </div>

            {/* the ticket itself */}
            <div className="relative mt-7 overflow-hidden rounded-2xl bg-white text-ink">
              <div className="px-6 pb-5 pt-6">
                <p className="text-[9px] font-bold uppercase tracking-[0.3em] text-ink/45">
                  St. Thomas’ College Matale
                </p>
                <p className="mt-2.5 font-display text-[1.45rem] font-semibold leading-tight tracking-tight">
                  {event.title}
                </p>
                <p className="mt-1 text-[12px] text-ink/55">{event.subtitle}</p>

                <div className="mt-5 grid grid-cols-2 gap-x-4 gap-y-4 text-[12px]">
                  <div>
                    <p className="text-[9px] font-bold uppercase tracking-[0.18em] text-ink/40">
                      Date
                    </p>
                    <p className="mt-1 font-semibold">{fullDate(event.date)}</p>
                  </div>
                  <div>
                    <p className="text-[9px] font-bold uppercase tracking-[0.18em] text-ink/40">
                      Venue
                    </p>
                    <p className="mt-1 font-semibold">
                      {event.venue}, {event.city}
                    </p>
                  </div>
                  <div>
                    <p className="text-[9px] font-bold uppercase tracking-[0.18em] text-ink/40">
                      Tickets
                    </p>
                    <p className="mt-1 font-semibold">
                      {chosen.map((t) => `${qty[t.id]} × ${t.name}`).join(", ")}
                    </p>
                  </div>
                  <div>
                    <p className="text-[9px] font-bold uppercase tracking-[0.18em] text-ink/40">
                      Doors
                    </p>
                    <p className="mt-1 font-semibold">{event.doors}</p>
                  </div>
                </div>
              </div>

              {/* perforation */}
              <div className="relative">
                <div className="border-t border-dashed border-ink/25" />
                <span className="absolute -left-3 -top-3 h-6 w-6 rounded-full bg-ink" />
                <span className="absolute -right-3 -top-3 h-6 w-6 rounded-full bg-ink" />
              </div>

              <div className="px-6 py-5">
                <p className="text-[9px] font-bold uppercase tracking-[0.18em] text-ink/40">
                  Booking reference
                </p>
                <p className="mt-1 font-display text-lg font-bold tracking-[0.08em]">
                  {ref}
                </p>
                <p className="mt-1 text-[11px] text-ink/55">
                  {total === 0 ? "Free admission" : `Total paid · ${lkr(total)}`}
                </p>
              </div>
            </div>

            {/* The artwork the customer was emailed, QR and all — one per
                person, because each QR admits exactly one. Shown whole so the
                code is the size the design intended, not a cropped corner. */}
            {ticketImages.map((t) => (
              <div key={t.seq} className="mt-4">
                {ticketImages.length > 1 && (
                  <p className="mb-2 text-[9px] font-bold uppercase tracking-[0.22em] text-white/50">
                    Ticket {t.seq} of {ticketImages.length}
                  </p>
                )}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={t.src}
                  alt={
                    ticketImages.length > 1
                      ? `Admission ticket ${t.seq} of ${ticketImages.length} for ${ref} — this is also in your email`
                      : `Admission ticket for ${ref} — this is also in your email`
                  }
                  className="w-full rounded-2xl border border-white/10"
                />
              </div>
            ))}

            {/* The bill for the whole booking — the thing people print, forward
                to the bursar, or keep when the ticket itself has been scanned and
                binned. */}
            {tickets[0] && (
              <DownloadReceipt
                href={`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/api/tickets/${encodeURIComponent(
                  tickets[0].token
                )}/receipt?s=${encodeURIComponent(tickets[0].signature)}`}
                className="mt-4 flex w-full items-center justify-center gap-2.5 rounded-full border border-gold/50 py-4 text-[11px] font-bold uppercase tracking-[0.22em] text-gold transition-colors duration-300 enabled:hover:bg-gold enabled:hover:text-ink disabled:cursor-progress disabled:opacity-80"
              />
            )}

            <button
              onClick={onClose}
              className="mt-3 w-full rounded-full bg-white py-4 text-[11px] font-bold uppercase tracking-[0.22em] text-ink transition-all duration-300 hover:shadow-[0_0_36px_rgba(255,255,255,0.2)]"
            >
              Done
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  type,
  invalid = false,
  hint,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  type: string;
  invalid?: boolean;
  hint?: string;
}) {
  return (
    <label className="block">
      <span className="text-[10px] font-bold uppercase tracking-[0.26em] text-white/60">
        {label}
      </span>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-invalid={invalid || undefined}
        className={`mt-2 w-full rounded-xl bg-navy-900 px-5 py-3.5 text-sm text-white outline-none transition placeholder:text-white/50 focus:bg-navy-800 ${
          invalid ? "ring-1 ring-red-400/70" : ""
        }`}
      />
      {invalid && hint ? (
        <span className="mt-1.5 block text-[11px] text-red-300">{hint}</span>
      ) : null}
    </label>
  );
}
