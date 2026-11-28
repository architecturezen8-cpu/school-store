"use client";

import { useState } from "react";
import { Check } from "lucide-react";
import { Spinner } from "@/components/Spinner";
import { useCustomer } from "@/components/context/CustomerContext";
import { DISTRICTS } from "@/lib/orders/shared";
import type { CustomerIdentity } from "@/lib/customers/shared";

const inputBase =
  "w-full rounded-2xl border border-white/12 bg-black/30 px-4 py-3 text-sm text-white " +
  "outline-none transition placeholder:text-white/30 focus:border-gold/60 focus:bg-black/40";

function Field({
  label,
  value,
  onChange,
  placeholder,
  type = "text",
  hint,
  wide,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  hint?: string;
  wide?: boolean;
}) {
  return (
    <label className={`block ${wide ? "sm:col-span-2" : ""}`}>
      <span className="flex items-baseline justify-between gap-3">
        <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/45">
          {label}
        </span>
        {hint && <span className="text-[10.5px] text-white/30">{hint}</span>}
      </span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        type={type}
        placeholder={placeholder}
        aria-label={label}
        className={`mt-1.5 ${inputBase}`}
      />
    </label>
  );
}

/**
 * The details the courier needs, kept on the account.
 *
 * The checkout prefills from here, which is the whole point: a parent who has
 * given the shop their address once should never have to type "No. 12, Temple
 * Road" again for the second cap.
 */
export default function ProfileForm({ customer }: { customer: CustomerIdentity }) {
  const { refresh } = useCustomer();
  const [name, setName] = useState(customer.name);
  const [phone, setPhone] = useState(customer.phone);
  const [addressLine, setAddressLine] = useState(customer.addressLine);
  const [city, setCity] = useState(customer.city);
  const [district, setDistrict] = useState(customer.district || "Matale");
  const [postal, setPostal] = useState(customer.postal);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const res = await fetch("/api/account", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, phone, addressLine, city, district, postal }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Your details could not be saved.");
      setSaved(true);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Your details could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="mt-6" data-profile-form>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Full name" value={name} onChange={setName} placeholder="Nimal Perera" />
        <Field label="Phone" value={phone} onChange={setPhone} type="tel" placeholder="077 123 4567" />
        <Field
          label="Address"
          value={addressLine}
          onChange={setAddressLine}
          placeholder="No. 12, Temple Road"
          wide
          hint="Used to prefill the checkout"
        />
        <Field label="Town" value={city} onChange={setCity} placeholder="Matale" />
        <label className="block">
          <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/45">
            District
          </span>
          <select
            value={district}
            onChange={(e) => setDistrict(e.target.value)}
            aria-label="District"
            className={`mt-1.5 ${inputBase}`}
          >
            <option value="">Choose…</option>
            {DISTRICTS.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>
        <Field label="Postal code" value={postal} onChange={setPostal} placeholder="21000" />
        <div className="flex items-end">
          <p className="text-[11px] leading-relaxed text-white/35">
            Your email <span className="text-white/60">{customer.email}</span> is the account
            itself and cannot be changed here — ask the office if it must move.
          </p>
        </div>
      </div>

      {error && (
        <p role="alert" className="mt-3 rounded-xl border border-red-400/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-200">
          {error}
        </p>
      )}
      {saved && (
        <p className="mt-3 inline-flex items-center gap-2 rounded-xl border border-emerald-400/25 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-200">
          <Check size={13} /> Saved. The next checkout will use these.
        </p>
      )}

      <button
        type="submit"
        disabled={busy}
        className="mt-4 inline-flex items-center justify-center gap-2 rounded-full bg-gold px-6 py-3 text-[11px] font-extrabold uppercase tracking-[0.2em] text-ink transition disabled:opacity-50"
      >
        {busy ? (
          <>
            <Spinner size={13} /> Saving…
          </>
        ) : (
          "Save my details"
        )}
      </button>
    </form>
  );
}
