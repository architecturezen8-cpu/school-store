"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowRight, PackageSearch } from "lucide-react";
import { Spinner } from "@/components/Spinner";

/**
 * "Where is my order?" without an account.
 *
 * The shop has no logins on purpose: a parent buying a cap should not have to
 * remember a password to find out where it is. The pair of facts that opens an
 * order is the reference (printed on the confirmation) and the email it was
 * bought with — the same pair the tracking modal has always asked for.
 */
export default function OrderLookup({
  heading = "Find your order",
  note = "Enter the reference from your confirmation email and the email address you used.",
  initialReference = "",
  tone = "normal",
}: {
  heading?: string;
  note?: string;
  initialReference?: string;
  tone?: "normal" | "error";
}) {
  const router = useRouter();
  const [reference, setReference] = useState(initialReference);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const base = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

  async function find(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(
        `${base}/api/orders/${encodeURIComponent(reference.trim())}?email=${encodeURIComponent(
          email.trim()
        )}`,
        { cache: "no-store" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "No order matches that reference and email.");
      router.push(
        `${base}/order/${encodeURIComponent(data.order.reference)}?t=${encodeURIComponent(data.token)}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not look that up.");
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto w-full max-w-lg px-4 pb-24 pt-32 sm:px-6">
      <div className="rounded-[1.75rem] border border-white/10 bg-navy-900/60 p-7 sm:p-9">
        <span className="grid h-11 w-11 place-items-center rounded-full bg-gold/15 text-gold">
          <PackageSearch className="h-5 w-5" />
        </span>
        <h1 className="mt-4 font-display text-2xl font-semibold tracking-tight" data-lookup-heading>
          {heading}
        </h1>
        <p className="mt-2 text-[13px] leading-relaxed text-white/55">{note}</p>

        {tone === "error" && (
          <p className="mt-4 rounded-xl border border-red-400/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-200">
            That order could not be opened.
          </p>
        )}

        <form onSubmit={find} className="mt-6 space-y-3">
          <label className="block">
            <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/45">
              Order reference
            </span>
            <input
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder="STC-01042"
              aria-label="Order reference"
              autoCapitalize="characters"
              required
              className="mt-1.5 w-full rounded-full border border-white/15 bg-black/30 px-5 py-3 text-sm uppercase tracking-[0.08em] outline-none transition placeholder:normal-case placeholder:tracking-normal placeholder:text-white/30 focus:border-white/40"
            />
          </label>
          <label className="block">
            <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/45">
              Email
            </span>
            <input
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              type="email"
              inputMode="email"
              autoComplete="email"
              placeholder="you@example.com"
              aria-label="Email on the order"
              required
              className="mt-1.5 w-full rounded-full border border-white/15 bg-black/30 px-5 py-3 text-sm outline-none transition placeholder:text-white/30 focus:border-white/40"
            />
          </label>

          {error && (
            <p role="alert" className="rounded-xl border border-red-400/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-200">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="mt-1 flex w-full items-center justify-center gap-2 rounded-full bg-gold py-3.5 text-[11px] font-extrabold uppercase tracking-[0.22em] text-ink transition disabled:opacity-50"
          >
            {busy ? (
              <>
                <Spinner size={14} /> Looking…
              </>
            ) : (
              <>
                Find my order <ArrowRight className="h-3.5 w-3.5" />
              </>
            )}
          </button>
        </form>

        <p className="mt-5 text-[11.5px] leading-relaxed text-white/35">
          Cannot find the email?{" "}
          <a href="/#contact" className="text-white/60 underline underline-offset-4">
            Ask the school office
          </a>{" "}
          — they can look the order up by your name.
        </p>
      </div>
    </main>
  );
}
