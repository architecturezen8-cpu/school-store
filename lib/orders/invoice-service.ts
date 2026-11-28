import { getOrderSettings, hasBankDetails } from "../order-settings";
import { getSettings } from "../settings";
import { orderTimeline, imagesForProducts } from "../orders";
import type { Order } from "./shared";
import { buildOrderInvoice, invoiceFilename } from "./invoice";

/**
 * Turns an order into the document.
 *
 * Everything the drawing needs is read once, here, and handed over as data: the
 * timeline, the school's logo, the photographs of what was bought, and the bank
 * account as it stands today. The drawing itself never touches the database, so
 * the same code serves the buyer's download, the office's copy and the attachment
 * on the confirmation email.
 */
export async function invoiceForOrder(
  order: Order
): Promise<{ bytes: Uint8Array; filename: string }> {
  const [timeline, settings, site, images] = await Promise.all([
    orderTimeline(order.reference).catch(() => []),
    getOrderSettings(),
    getSettings().catch(() => ({ logo: "", logoScale: 0.86, favicon: "" })),
    imagesForProducts([...new Set(order.items.map((i) => i.slug))]).catch(
      () => new Map<string, string>()
    ),
  ]);

  const bytes = await buildOrderInvoice(order, {
    timeline,
    // The uploaded crest, or the built-in one — never a blank disc.
    logoFile: site.logo || "/brand/crest.png",
    images,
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
