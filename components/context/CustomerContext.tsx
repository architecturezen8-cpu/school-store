"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import type { CustomerIdentity } from "@/lib/customers/shared";

/**
 * Who is signed in, for every client component that cares.
 *
 * The navbar needs it to decide what "Track my order" does, the checkout needs
 * it to prefill four fields, the ticket form needs it to know whose e-tickets
 * these are, and every heart on the shop needs it to know whether tapping one
 * saves anything. Asking each of those separately would be four fetches per page
 * and four chances to disagree.
 *
 * The server reads the customer once (see `currentCustomer`) and hands the answer
 * to this provider in the root layout. Nothing here is secret: the email and the
 * address are already on the page the person is looking at. The password hash and
 * the session cookie never leave the server.
 */

type CustomerContextValue = {
  customer: CustomerIdentity | null;
  signedIn: boolean;
  /** Product slugs this account has saved. Empty when signed out. */
  favourites: string[];
  isFavourite: (slug: string) => boolean;
  /** Saves/unsaves; sends a signed-out visitor to sign in and returns false. */
  toggleFavourite: (slug: string) => Promise<boolean>;
  /** Re-reads the cookie after a sign-in that happened in a dialog. */
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
  /** Where to come back to after signing in. */
  nextPath: string;
};

const CustomerContext = createContext<CustomerContextValue | null>(null);

export function CustomerProvider({
  initial,
  initialFavourites = [],
  children,
}: {
  initial: CustomerIdentity | null;
  initialFavourites?: string[];
  children: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname() ?? "/";
  const [customer, setCustomer] = useState<CustomerIdentity | null>(initial);
  const [favourites, setFavourites] = useState<string[]>(initialFavourites);

  // A server render can land after a client sign-out (history, a slow back
  // button). Trust the newer server answer when it arrives.
  useEffect(() => {
    setCustomer(initial);
    setFavourites(initialFavourites);
  }, [initial, initialFavourites]);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/account", { cache: "no-store" });
      const data = (await res.json()) as {
        signedIn?: boolean;
        customer?: CustomerIdentity;
        favourites?: string[];
      };
      setCustomer(data.signedIn && data.customer ? data.customer : null);
      setFavourites(data.favourites ?? []);
    } catch {
      /* offline: keep what we have */
    }
    router.refresh();
  }, [router]);

  const toggleFavourite = useCallback(
    async (slug: string) => {
      if (!customer) {
        // Saving is an account action now. Send them to sign in and come back.
        router.push(`/account/sign-in?next=${encodeURIComponent(pathname)}&reason=favourite`);
        return false;
      }
      const wasSaved = favourites.includes(slug);
      setFavourites((list) => (wasSaved ? list.filter((s) => s !== slug) : [slug, ...list]));
      try {
        const res = await fetch("/api/favourites", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ slug }),
        });
        const data = (await res.json()) as { saved?: boolean; error?: string };
        if (!res.ok) throw new Error(data.error ?? "Could not save that.");
        const saved = Boolean(data.saved);
        setFavourites((list) =>
          saved ? [slug, ...list.filter((s) => s !== slug)] : list.filter((s) => s !== slug)
        );
        return saved;
      } catch {
        setFavourites((list) =>
          wasSaved ? [slug, ...list.filter((s) => s !== slug)] : list.filter((s) => s !== slug)
        );
        return wasSaved;
      }
    },
    [customer, favourites, pathname, router]
  );

  const signOut = useCallback(async () => {
    await fetch("/api/account/sign-out", { method: "POST" }).catch(() => {});
    setCustomer(null);
    setFavourites([]);
    router.push("/");
    router.refresh();
  }, [router]);

  const value = useMemo<CustomerContextValue>(
    () => ({
      customer,
      signedIn: Boolean(customer),
      favourites,
      isFavourite: (slug: string) => favourites.includes(slug),
      toggleFavourite,
      refresh,
      signOut,
      nextPath: `${pathname}${typeof window === "undefined" ? "" : window.location.search}`,
    }),
    [customer, favourites, toggleFavourite, refresh, signOut, pathname]
  );

  return <CustomerContext.Provider value={value}>{children}</CustomerContext.Provider>;
}

export function useCustomer(): CustomerContextValue {
  const value = useContext(CustomerContext);
  if (!value) {
    // A component rendered outside the provider (a test, a stray page) should
    // behave like a signed-out visitor, not crash the page.
    return {
      customer: null,
      signedIn: false,
      favourites: [],
      isFavourite: () => false,
      toggleFavourite: async () => false,
      refresh: async () => {},
      signOut: async () => {},
      nextPath: "/",
    };
  }
  return value;
}
