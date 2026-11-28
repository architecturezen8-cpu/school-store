"use client";

import { LogOut } from "lucide-react";
import { useCustomer } from "@/components/context/CustomerContext";

/** Signs out and puts the visitor back on the storefront. */
export default function SignOutButton({ className = "" }: { className?: string }) {
  const { signOut } = useCustomer();
  return (
    <button
      onClick={() => void signOut()}
      className={`inline-flex items-center gap-2 rounded-full border border-white/12 px-4 py-2 text-[10px] font-bold uppercase tracking-[0.18em] text-white/55 transition hover:border-white/25 hover:text-white ${className}`}
    >
      <LogOut size={13} /> Sign out
    </button>
  );
}
