import { getOrderSettings, hasBankDetails } from "../order-settings";
import { getSettings } from "../settings";
import type { Order } from "./shared";
import { buildOrderInvoice, invoiceFilename } from "./invoice";

/**
 * Turns an order into the document.
 *
 * Everything the drawing needs is read once, here, and handed over as data: the
 * school's logo, the contact line for the footer band, and the bank account as it
 * stands today. The drawing itself never touches the database, so the same code
 * serves the buyer's download, the office's copy and the attachment on the
 * confirmation email.
 */
export async function invoiceForOrder(
  order: Order
): Promise<{ bytes: Uint8Array; filename: string }> {
  const [settings, site] = await Promise.all([
    getOrderSettings(),
    getSettings().catch(() => ({ logo: "", logoScale: 0.86, favicon: "" })),
  ]);

  const bytes = await buildOrderInvoice(order, {
    // The uploaded crest, or the built-in one — never a blank disc. The upload
    // is tried first and the shipped crest second, so a logo whose file has gone
    // missing falls back instead of printing a typed stand-in.
    logoFile: site.logo ? [site.logo, "/brand/crest.png"] : "/brand/crest.png",
    contact: {
      phone: settings.contactPhone,
      email: settings.contactEmail,
      site: settings.contactSite,
      facebook: settings.contactFacebook,
      instagram: settings.contactInstagram,
    },
    bank: hasBankDetails(settings)
      ? {
          name: settings.bankName,
          branch: settings.bankBranch,
          accountName: settings.bankAccountName,
          accountNumber: settings.bankAccountNumber,
        }
      : undefined,
  });

  return { bytes, filename: invoiceFilename(order.reference) };
}
