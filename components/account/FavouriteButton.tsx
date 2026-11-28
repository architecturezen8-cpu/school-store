"use client";

import { useState } from "react";
import { Heart } from "lucide-react";
import { useCustomer } from "@/components/context/CustomerContext";

/**
 * The heart on a product.
 *
 * Signed out it is not a dead control: it says so, and sends the visitor to the
 * sign-in page, because a favourite that is saved nowhere is a lie. Signed in,
 * it is optimistic — the fill flips immediately and flips back if the request
 * fails — so a slow phone connection does not make the shop feel broken.
 */
export default function FavouriteButton({
  slug,
  name,
  variant = "detail",
  className = "",
}: {
  slug: string;
  name: string;
  variant?: "detail" | "card";
  className?: string;
}) {
  const { signedIn, isFavourite, toggleFavourite } = useCustomer();
  const saved = isFavourite(slug);
  const [busy, setBusy] = useState(false);

  async function click(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (busy) return;
    setBusy(true);
    await toggleFavourite(slug);
    setBusy(false);
  }

  const label = saved
    ? `Remove ${name} from favourites`
    : signedIn
      ? `Save ${name} to favourites`
      : `Sign in to save ${name}`;

  if (variant === "card") {
    return (
      <button
        type="button"
        onClick={click}
        aria-label={label}
        aria-pressed={saved}
        data-favourite={slug}
        data-saved={saved ? "1" : "0"}
        className={`absolute right-4 top-4 z-10 grid h-9 w-9 place-items-center rounded-full transition-colors ${
          saved ? "text-gold" : "text-white hover:text-gold"
        } ${className}`}
      >
        <Heart size={17} fill={saved ? "currentColor" : "none"} />
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={click}
      aria-label={label}
      aria-pressed={saved}
      data-favourite={slug}
      data-saved={saved ? "1" : "0"}
      className={`inline-flex items-center gap-2 rounded-full border px-5 py-3.5 text-[10px] font-bold uppercase tracking-[0.2em] transition ${
        saved
          ? "border-gold/50 bg-gold/10 text-gold"
          : "border-white/15 text-white/65 hover:border-white/30 hover:text-white"
      } ${className}`}
    >
      <Heart size={14} fill={saved ? "currentColor" : "none"} />
      {saved ? "Saved" : "Save"}
    </button>
  );
}
