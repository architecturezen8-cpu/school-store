import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, LockKeyhole } from "lucide-react";
import { currentCustomer } from "@/lib/customers";
import SignInForm from "@/components/account/SignInForm";
import LogoBadge from "@/components/LogoBadge";
import { getSettings, logoUrl } from "@/lib/settings";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sign in · The Thomian Store",
  robots: { index: false, follow: false },
};

/**
 * Signing in.
 *
 * The page exists for two reasons: a visitor who arrived from the navbar needs
 * somewhere to land, and a visitor who was sent here mid-checkout needs to know
 * *why* before they are asked for a password. The `reason` in the query string is
 * that sentence; the `next` is where they were going.
 */
export default async function SignInPage({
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
      <div className="grid items-stretch gap-6 lg:grid-cols-[1.05fr_1fr]">
        {/* the welcome half */}
        <section className="relative hidden overflow-hidden rounded-[1.75rem] border border-white/10 bg-gradient-to-br from-navy-800 via-navy-900 to-ink p-9 lg:block">
          <div className="pointer-events-none absolute -right-20 -top-24 h-64 w-64 rounded-full bg-gold/10 blur-3xl" />
          <LogoBadge src={logo} size={62} scale={settings.logoScale} />
          <p className="mt-7 text-[10px] font-bold uppercase tracking-[0.3em] text-gold/80">
            The Thomian Store
          </p>
          <h1 className="mt-3 font-display text-4xl font-semibold leading-[1.08] tracking-tight">
            Your orders,
            <br />
            in one place.
          </h1>
          <p className="mt-4 max-w-sm text-[13.5px] leading-relaxed text-white/50">
            Uniforms, badges, event tickets — and the answer to &ldquo;where is my order?&rdquo;
            without hunting through an inbox.
          </p>
          <ul className="mt-8 space-y-3 text-[12.5px] text-white/60">
            {[
              "Track every order, with the step it has reached",
              "Your event tickets and QR codes, always to hand",
              "Favourites kept between your phone and your laptop",
              "Details saved so the checkout is three fields shorter",
            ].map((line) => (
              <li key={line} className="flex items-start gap-2.5">
                <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-gold" />
                {line}
              </li>
            ))}
          </ul>
        </section>

        {/* the form half */}
        <section className="rounded-[1.75rem] border border-white/10 bg-navy-900/60 p-7 sm:p-9">
          <span className="grid h-11 w-11 place-items-center rounded-full bg-gold/15 text-gold">
            <LockKeyhole size={18} />
          </span>
          <h2 className="mt-4 font-display text-2xl font-semibold tracking-tight">Sign in</h2>
          <p className="mt-2 text-[13px] leading-relaxed text-white/50">
            Use the email you shop with. If you have never made an account, it takes a minute and
            brings your past orders with it.
          </p>

          <SignInForm next={next} reason={reason} />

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
