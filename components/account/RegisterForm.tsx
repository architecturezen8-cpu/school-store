"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Eye, EyeOff, ShieldCheck } from "lucide-react";
import { Spinner } from "@/components/Spinner";
import { useCustomer } from "@/components/context/CustomerContext";
import { PASSWORD_MIN, passwordProblem, REASON_NOTE } from "@/lib/customers/shared";

const inputBase =
  "w-full rounded-2xl border border-white/12 bg-black/30 px-4 py-3.5 text-sm text-white " +
  "outline-none transition placeholder:text-white/30 focus:border-gold/60 focus:bg-black/40";

function Field({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
  autoComplete,
  hint,
  invalid,
  children,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  placeholder?: string;
  autoComplete?: string;
  hint?: string;
  invalid?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="flex items-baseline justify-between gap-3">
        <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/45">
          {label}
        </span>
        {hint && <span className="text-[10.5px] text-white/30">{hint}</span>}
      </span>
      <span className="relative mt-1.5 block">
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          type={type}
          placeholder={placeholder}
          autoComplete={autoComplete}
          aria-label={label}
          className={`${inputBase} ${children ? "pr-12" : ""} ${
            invalid ? "border-red-400/50" : ""
          }`}
        />
        {children}
      </span>
    </label>
  );
}

export default function RegisterForm({
  next = "/account",
  reason = "",
}: {
  next?: string;
  reason?: string;
}) {
  const router = useRouter();
  const { refresh } = useCustomer();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  const pwProblem = password ? passwordProblem(password) : null;
  const mismatch = Boolean(confirm) && confirm !== password;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    setError(null);
    if (name.trim().length < 2 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) {
      setError("Please add your name and a working email address.");
      return;
    }
    if (phone.replace(/[^\d]/g, "").length < 7) {
      setError("Add a phone number the school can reach you on.");
      return;
    }
    if (pwProblem || mismatch) {
      setError(pwProblem ?? "The two passwords do not match.");
      return;
    }

    setBusy(true);
    try {
      const res = await fetch("/api/account/sign-up", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, email, phone, password, confirm }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "The account could not be created.");
      await refresh();
      const safe = next.startsWith("/") ? next : "/account";
      router.push(safe);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The account could not be created.");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-7" aria-label="Create an account">
      {reason && REASON_NOTE[reason] && (
        <p className="mb-5 rounded-2xl border border-gold/25 bg-gold/[0.07] px-4 py-3 text-[12.5px] leading-relaxed text-gold/90">
          {REASON_NOTE[reason]}
        </p>
      )}

      <div className="space-y-3">
        <Field
          label="Full name"
          value={name}
          onChange={setName}
          placeholder="Nimal Perera"
          autoComplete="name"
          invalid={touched && name.trim().length < 2}
        />
        <Field
          label="Email"
          value={email}
          onChange={setEmail}
          type="email"
          placeholder="you@example.lk"
          autoComplete="email"
          hint="Your orders and tickets go here"
          invalid={touched && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())}
        />
        <Field
          label="Phone"
          value={phone}
          onChange={setPhone}
          type="tel"
          placeholder="077 123 4567"
          autoComplete="tel"
          hint="For the courier or a counter call"
          invalid={touched && phone.replace(/[^\d]/g, "").length < 7}
        />
        <Field
          label="Password"
          value={password}
          onChange={setPassword}
          type={show ? "text" : "password"}
          placeholder={`At least ${PASSWORD_MIN} characters`}
          autoComplete="new-password"
          hint="Not all numbers"
          invalid={touched && Boolean(pwProblem)}
        >
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            aria-label={show ? "Hide password" : "Show password"}
            className="absolute right-3 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-full text-white/40 transition hover:text-white"
          >
            {show ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
        </Field>
        <Field
          label="Password again"
          value={confirm}
          onChange={setConfirm}
          type={show ? "text" : "password"}
          placeholder="Same password"
          autoComplete="new-password"
          invalid={mismatch}
        />
      </div>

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
            <Spinner size={14} /> Creating the account…
          </>
        ) : (
          <>
            Create my account <ArrowRight size={14} />
          </>
        )}
      </button>

      <p className="mt-4 flex items-start gap-2 text-[11px] leading-relaxed text-white/35">
        <ShieldCheck size={13} className="mt-0.5 shrink-0 text-gold/60" />
        Your password is stored only as a salted hash. Orders placed with this email before
        today are added to the account automatically.
      </p>

      <p className="mt-4 text-center text-[12px] text-white/45">
        Already have an account?{" "}
        <Link
          href={`/account/sign-in?next=${encodeURIComponent(next)}`}
          className="font-semibold text-gold underline underline-offset-4"
        >
          Sign in
        </Link>
      </p>
    </form>
  );
}
