import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isAdmin } from "@/lib/admin/auth";
import { faviconUrl, getSettings } from "@/lib/settings";
import { hasDatabase } from "@/lib/db";
import { databaseProblem } from "@/lib/admin/db-guard";
import { Eyebrow, Notice, PageHeader } from "@/components/admin/ui";
import LogoForm from "@/components/admin/LogoForm";
import OrderSettingsForm from "@/components/admin/OrderSettingsForm";
import { getOrderSettings } from "@/lib/order-settings";
import FaviconForm from "@/components/admin/FaviconForm";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Logo & tab icon",
  robots: { index: false, follow: false },
};

/**
 * The school's logo.
 *
 * One image, four places: the navbar, the footer, the big mark on the home page,
 * the admin sidebar — and the top of every ticket email. Uploading it once here
 * is why those cannot drift apart.
 */
export default async function SettingsPage() {
  if (!(await isAdmin())) redirect("/admin?next=/admin/settings");
  if (!hasDatabase()) redirect("/admin?error=database");

  const [settings, icon, order] = await Promise.all([
    getSettings(),
    faviconUrl(),
    getOrderSettings(),
  ]);
  const problem = databaseProblem();

  return (
    <div className="grid gap-3 xl:grid-cols-3">
      <section className="rounded-2xl bg-panel p-6 xl:col-span-2">
        <PageHeader
          eyebrow="School"
          title="Logo"
          description="The crest on the storefront and in the admin, and the mark at the top of every ticket email. Upload it once — everything that shows it follows."
        />

        {problem && (
          <div className="mt-4">
            <Notice tone="warn">{problem}</Notice>
          </div>
        )}

        <div className="mt-6">
          <LogoForm current={settings.logo} currentScale={settings.logoScale} />
        </div>
      </section>

      <section id="icon" className="rounded-2xl bg-panel p-6 xl:col-span-2">
        <PageHeader
          eyebrow="Site"
          title="Browser tab icon"
          description="The little mark on the tab, in the bookmarks bar, and on a phone's home screen. It is a separate picture from the logo because a crest that reads at 44 px in a circle is not always one that reads at 16 px."
        />
        <div className="mt-6">
          <FaviconForm current={icon} />
        </div>
      </section>

      <section id="orders" className="rounded-2xl bg-panel p-6 xl:col-span-3">
        <PageHeader
          eyebrow="The shop"
          title="Shop & payments"
          description="What the checkout charges, where a transfer goes, how long an unpaid order holds its stock, and the number a parent can WhatsApp a slip to."
        />
        <div className="mt-6">
          <OrderSettingsForm settings={order} />
        </div>
      </section>

      <aside aria-label="About the logo and the tab icon" className="space-y-3">
        <section className="rounded-2xl bg-panel p-6">
          <Eyebrow>Where it appears</Eyebrow>
          <ul className="mt-3 space-y-2 text-sm leading-relaxed text-body">
            <li>The circle in the top-right of the storefront navbar</li>
            <li>The footer, next to the school&apos;s name</li>
            <li>The big mark on the home page</li>
            <li>The admin sidebar and the mobile header</li>
            <li>The header of every ticket email</li>
          </ul>
          <p className="mt-4 text-xs leading-relaxed text-muted">
            All of them are in a white circle, so the logo reads at any size — which is why
            a dark crest with thin lines works fine even though the site is navy.
          </p>
        </section>

        <section className="rounded-2xl bg-panel p-6">
          <Eyebrow>What works best</Eyebrow>
          <ul className="mt-3 space-y-2 text-sm leading-relaxed text-body">
            <li>A PNG with a transparent background</li>
            <li>Square-ish, or taller than wide (it is never cropped)</li>
            <li>At least 512 px on the short side</li>
          </ul>
          <p className="mt-4 text-xs leading-relaxed text-muted">
            It is padded to a 512 px square with its transparency kept, so a phone photo of
            the crest will look soft. Scan or export it if you have the original.
          </p>
        </section>
      </aside>
    </div>
  );
}
