"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { PackageSearch, X } from "lucide-react";
import SignInForm from "@/components/account/SignInForm";
import { useCustomer } from "@/components/context/CustomerContext";

/**
 * "Track my order" — which is now a door into the account, not a search form.
 *
 * It used to ask for a reference and an email, look the order up and push the
 * buyer to `/order/<reference>`. That worked while an order was a public thing
 * opened by a pair of facts, and it stopped working the moment orders gained
 * addresses, slips and a history: the tracking page is the account's own
 * "Track my order" section, and what this dialog does for a signed-out visitor
 * is explain that and sign them in.
 *
 * A signed-in visitor never sees it — the navbar sends them straight to
 * `/account?tab=orders#track`.
 */
export default function TrackOrderModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const { signedIn } = useCustomer();

  useEffect(() => {
    if (open) document.body.style.overflow = "hidden";
    else document.body.style.overflow = "";
    return () => {
      document.body.style.overflow = "";
    };
  }, [open]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Signed in already (a stale open, a slow refresh): go where they were going.
  useEffect(() => {
    if (open && signedIn) {
      onClose();
      router.push("/account?tab=orders#track");
    }
  }, [open, signedIn, onClose, router]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[90] grid place-items-center px-4 py-8"
      role="dialog"
      aria-modal="true"
      aria-label="Sign in to track your order"
    >
      <div className="absolute inset-0 bg-black/80" onClick={onClose} />
      <div className="relative w-full max-w-md overflow-y-auto rounded-[2rem] border border-white/10 bg-[#070b16] p-8 shadow-[0_40px_120px_rgba(0,0,0,0.7)]">
        <div className="pointer-events-none absolute -top-24 left-1/2 h-48 w-72 -translate-x-1/2 rounded-full bg-[radial-gradient(closest-side,rgba(255,255,255,0.10),transparent)]" />
        <button
          onClick={onClose}
          aria-label="Close"
          className="absolute right-5 top-5 grid h-9 w-9 place-items-center rounded-full border border-white/10 text-white/60 transition hover:bg-navy-800 hover:text-white"
        >
          <X size={15} />
        </button>

        <div className="grid h-12 w-12 place-items-center rounded-full border border-white/15 bg-navy-800 text-white">
          <PackageSearch size={20} />
        </div>
        <h3 className="mt-5 font-display text-3xl font-medium">Track my order</h3>
        <p className="mt-2 text-sm leading-relaxed text-white/50" data-track-signin-note>
          Orders live in your account now. Sign in and the shop will show you every one of them
          — with the step it has reached, the invoice, and the way back to the confirmation.
        </p>

        <div className="mt-6">
          <SignInForm
            compact
            reason="track"
            next="/account?tab=orders"
            onSuccess={() => {
              onClose();
              router.push("/account?tab=orders#track");
            }}
          />
        </div>
      </div>
    </div>
  );
}
