"use client";

import { useState } from "react";
import { Check, KeyRound } from "lucide-react";
import { Spinner } from "@/components/Spinner";
import { PASSWORD_MIN } from "@/lib/customers/shared";

const inputBase =
  "w-full rounded-2xl border border-white/12 bg-black/30 px-4 py-3 text-sm text-white " +
  "outline-none transition placeholder:text-white/30 focus:border-gold/60 focus:bg-black/40";

/** Changing a password requires knowing the old one, even when already signed in. */
export default function PasswordForm() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(false);
    if (next.length < PASSWORD_MIN) {
      setError(`Use at least ${PASSWORD_MIN} characters for the new password.`);
      return;
    }
    if (next !== again) {
      setError("The two new passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/account/password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ current, next }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "The password could not be changed.");
      setDone(true);
      setCurrent("");
      setNext("");
      setAgain("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "The password could not be changed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-6" aria-label="Change password">
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block">
          <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/45">
            Current password
          </span>
          <input
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            type="password"
            autoComplete="current-password"
            required
            aria-label="Current password"
            className={`mt-1.5 ${inputBase}`}
          />
        </label>
        <label className="block">
          <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/45">
            New password
          </span>
          <input
            value={next}
            onChange={(e) => setNext(e.target.value)}
            type="password"
            autoComplete="new-password"
            required
            aria-label="New password"
            className={`mt-1.5 ${inputBase}`}
          />
        </label>
        <label className="block">
          <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/45">
            New password again
          </span>
          <input
            value={again}
            onChange={(e) => setAgain(e.target.value)}
            type="password"
            autoComplete="new-password"
            required
            aria-label="New password again"
            className={`mt-1.5 ${inputBase}`}
          />
        </label>
      </div>

      {error && (
        <p role="alert" className="mt-3 rounded-xl border border-red-400/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-200">
          {error}
        </p>
      )}
      {done && (
        <p className="mt-3 inline-flex items-center gap-2 rounded-xl border border-emerald-400/25 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-200">
          <Check size={13} /> Password changed. It is the one you sign in with from now on.
        </p>
      )}

      <button
        type="submit"
        disabled={busy}
        className="mt-4 inline-flex items-center justify-center gap-2 rounded-full border border-white/15 px-6 py-3 text-[11px] font-bold uppercase tracking-[0.2em] text-white/70 transition hover:border-white/30 hover:text-white disabled:opacity-50"
      >
        {busy ? (
          <>
            <Spinner size={13} /> Changing…
          </>
        ) : (
          <>
            <KeyRound size={13} /> Change password
          </>
        )}
      </button>
    </form>
  );
}
