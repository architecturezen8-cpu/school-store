"use client";

import { useRef, useState } from "react";
import { Check, ImageUp, Loader2 } from "lucide-react";

/**
 * "Send us the slip."
 *
 * Most parents pay a school by transfer and then photograph the slip with the
 * same phone they are standing in front of the shop with, so the upload is one
 * button and a file picker — no account, no login, no "attach to an email and
 * hope". The file goes straight to the order; the office sees it on the order's
 * page.
 */
export default function OrderProofUpload({
  reference,
  token,
  alreadySent,
}: {
  reference: string;
  token: string;
  /** A slip is already on the order — offer to replace it rather than pretend. */
  alreadySent: boolean;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(alreadySent);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");

  async function send() {
    const file = fileRef.current?.files?.[0];
    if (!file) {
      setError("Choose the photo or screenshot of the slip first.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.set("slip", file);
      form.set("t", token);
      const base = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
      const res = await fetch(
        `${base}/api/orders/${encodeURIComponent(reference)}/proof`,
        { method: "POST", body: form }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error ?? "Could not upload that file.");
      setSaved(true);
      setName(file.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not upload that file.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-proof-upload className="mt-5">
      {saved ? (
        <div className="flex items-start gap-3 rounded-2xl border border-stock/30 bg-stock/10 px-4 py-3.5">
          <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-stock text-ink">
            <Check size={13} />
          </span>
          <p className="text-[13px] leading-relaxed text-white/80">
            <span className="font-semibold text-white">Slip received.</span> The office checks it and
            marks the order paid — you will get an email when it does.
            {name && <span className="mt-1 block text-[11px] text-white/45">{name}</span>}
          </p>
        </div>
      ) : (
        <>
          <label
            className="group flex cursor-pointer flex-col items-center gap-2 rounded-2xl border border-dashed border-white/20 px-4 py-6 text-center transition hover:border-gold/60 hover:bg-white/[0.03]"
            data-proof-drop
          >
            <ImageUp className="h-5 w-5 text-gold" />
            <span className="text-[13px] font-medium text-white/80">
              {busy ? "Uploading…" : "Choose the slip"}
            </span>
            <span className="text-[11px] text-white/45">A photo or a screenshot · PNG, JPG, WebP</span>
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-label="Bank transfer slip"
              className="sr-only"
              onChange={(e) => {
                setError(null);
                setName(e.target.files?.[0]?.name ?? "");
              }}
            />
            {name && <span className="text-[11px] text-white/60">{name}</span>}
          </label>
          <button
            type="button"
            onClick={send}
            disabled={busy}
            className="mt-3 flex w-full items-center justify-center gap-2 rounded-full bg-gold py-3 text-[11px] font-extrabold uppercase tracking-[0.22em] text-ink transition disabled:opacity-50"
          >
            {busy ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Sending…
              </>
            ) : (
              "Send the slip"
            )}
          </button>
        </>
      )}
      {error && (
        <p role="alert" className="mt-3 rounded-xl border border-red-400/30 bg-red-500/10 px-4 py-2.5 text-xs text-red-200">
          {error}
        </p>
      )}
    </div>
  );
}
