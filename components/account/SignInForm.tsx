"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Eye, EyeOff, LockKeyhole } from "lucide-react";
import { Spinner } from "@/components/Spinner";
import { useCustomer } from "@/components/context/CustomerContext";
import { REASON_NOTE } from "@/lib/customers/shared";

/**
 * The sign-in form, in one place.
 *
 * It is used twice: on `/account/sign-in`, and inside the dialog that "Track my
 * order" opens for a visitor who is not signed in. Both do the same thing — POST,
 * read the cookie the answer set, then go wherever they were going — so making
 * the dialog a second, slightly different form was how the two would drift.
 *
 * A successful sign-in does not navigate here. The caller decides: the page goes
 * to `next`, the dialog closes and sends the visitor to the account's tracking
 * section.
 */

const inputBase =
  "w-full rounded-2xl border border-white/12 bg-black/30 px-4 py-3.5 text-sm text-white " +
  "outline-none transition placeholder:text-white/30 focus:border-gold/60 focus:bg-black/40";

export default function SignInForm({
  next = "/account",
  reason = "",
  compact = false,
  onSuccess,
}: {
  /** Where to go when there is no `onSuccess`. */
  next?: string;
  /** A key of REASON_NOTE, shown above the fields. */
  reason?: string;
  compact?: boolean;
  onSuccess?: () => void;
}) {
  const router = useRouter();
  const { refresh } = useCustomer();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/account/sign-in", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "That email and password do not match an account.");
      await refresh();
      if (onSuccess) {
        onSuccess();
        setBusy(false);
        return;
      }
      const safe = next.startsWith("/") ? next : "/account";
      router.push(safe);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign in.");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className={compact ? "" : "mt-7"} aria-label="Sign in">
      {reason && REASON_NOTE[reason] && (
        <p className="mb-5 rounded-2xl border border-gold/25 bg-gold/[0.07] px-4 py-3 text-[12.5px] leading-relaxed text-gold/90">
          {REASON_NOTE[reason]}
        </p>
      )}

      <label className="block">
        <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/45">
          Email
        </span>
        <input
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          type="email"
          required
          autoComplete="email"
          inputMode="email"
          placeholder="you@example.lk"
          aria-label="Email"
          className={`mt-1.5 ${inputBase}`}
        />
      </label>

      <label className="mt-3 block">
        <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/45">
          Password
        </span>
        <span className="relative mt-1.5 block">
          <input
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            type={show ? "text" : "password"}
            required
            autoComplete="current-password"
            placeholder="Your password"
            aria-label="Password"
            className={`${inputBase} pr-12`}
          />
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            aria-label={show ? "Hide password" : "Show password"}
            className="absolute right-3 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full text-white/40 transition hover:text-white"
          >
            {show ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        </span>
      </label>

      {error && (
        <p
          role="alert"
          className="mt-3 rounded-xl border border-red-400/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-200"
        >
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={busy}
        className="mt-4 flex w-full items-center justify-center gap-2 rounded-full bg-gold py-3.5 text-[11px] font-extrabold uppercase tracking-[0.22em] text-ink transition disabled:opacity-50"
      >
        {busy ? (
          <>
            <Spinner size={14} /> Signing in…
          </>
        ) : (
          <>
            Sign in <ArrowRight size={14} />
          </>
        )}
      </button>

      <p className="mt-4 text-center text-[12px] text-white/45">
        New to the store?{" "}
        <Link
          href={`/account/register?next=${encodeURIComponent(next)}`}
          className="font-semibold text-gold underline underline-offset-4"
        >
          Create an account
        </Link>
      </p>

      <p className="mt-3 flex items-start justify-center gap-2 text-center text-[11px] leading-relaxed text-white/30">
        <LockKeyhole size={12} className="mt-0.5 shrink-0" />
        Forgot your password? The school office can set a new one for you.
      </p>
    </form>
  );
}
