import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, UserPlus } from "lucide-react";
import { currentCustomer } from "@/lib/customers";
import RegisterForm from "@/components/account/RegisterForm";
import LogoBadge from "@/components/LogoBadge";
import { getSettings, logoUrl } from "@/lib/settings";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Create an account · The Thomian Store",
  robots: { index: false, follow: false },
};

/**
 * Joining.
 *
 * The one thing this page must say plainly: an order placed with the same email
 * before today is not lost. The account claims it on creation, which is what
 * makes "create an account" a safe thing to ask a parent who has already shopped.
 */
export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; reason?: string }>;
}) {
  const customer = await currentCustomer();
  const { next = "/account", reason = "" } = await searchParams;
  if (customer) redirect(next.startsWith("/") ? next : "/account");

  const [logo, settings] = await Promise.all([logoUrl(), getSettings()]);

  return (
    <main className="mx-auto w-full max-w-5xl px-4 pb-24 pt-28 sm:px-6 lg:pt-32">
      <div className="grid items-stretch gap-6 lg:grid-cols-[1fr_1.05fr]">
        <section className="relative hidden overflow-hidden rounded-[1.75rem] border border-white/10 bg-gradient-to-br from-navy-800 via-navy-900 to-ink p-9 lg:block">
          <div className="pointer-events-none absolute -right-20 -top-24 h-64 w-64 rounded-full bg-gold/10 blur-3xl" />
          <LogoBadge src={logo} size={62} scale={settings.logoScale} />
          <p className="mt-7 text-[10px] font-bold uppercase tracking-[0.3em] text-gold/80">
            Animo et Fide
          </p>
          <h1 className="mt-3 font-display text-4xl font-semibold leading-[1.08] tracking-tight">
            One account for
            <br />
            the whole store.
          </h1>
          <p className="mt-4 max-w-sm text-[13.5px] leading-relaxed text-white/50">
            The same login buys a prefect badge, books two Grandstand seats and keeps the receipt
            for both. Nothing is shared with anyone outside the school.
          </p>
          <div className="mt-8 rounded-2xl border border-white/10 bg-black/20 p-4">
            <p className="text-[11px] leading-relaxed text-white/45">
              <span className="font-semibold text-white/70">Already shopped here?</span> Use the
              same email and the orders you placed before today are added to the account
              automatically — no re-typing a reference.
            </p>
          </div>
        </section>

        <section className="rounded-[1.75rem] border border-white/10 bg-navy-900/60 p-7 sm:p-9">
          <span className="grid h-11 w-11 place-items-center rounded-full bg-gold/15 text-gold">
            <UserPlus size={18} />
          </span>
          <h2 className="mt-4 font-display text-2xl font-semibold tracking-tight">
            Create your account
          </h2>
          <p className="mt-2 text-[13px] leading-relaxed text-white/50">
            Four fields and a password. The phone number is for the courier; nothing is used for
            marketing.
          </p>

          <RegisterForm next={next} reason={reason} />

          <Link
            href="/"
            className="mt-6 inline-flex items-center gap-1.5 text-[11px] uppercase tracking-[0.16em] text-white/30 transition hover:text-white/60"
          >
            <ArrowLeft size={12} /> Back to the shop
          </Link>
        </section>
      </div>
    </main>
  );
}
