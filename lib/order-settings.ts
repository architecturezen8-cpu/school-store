import { query, databaseDown } from "./db";
import { errorMessage } from "./errors";
import {
  DEFAULT_ORDER_SETTINGS,
  whatsappDigits,
  type OrderSettings,
} from "./orders/shared";

export * from "./orders/shared";

/**
 * The shop's own facts: where a bank transfer goes, how to reach the office, how
 * much delivery costs, and how long an unpaid order may hold stock.
 *
 * These are *not* constants. The school's account number is a thing an office
 * changes once a decade and always at the worst moment, and a delivery fee that
 * lives in a source file is a delivery fee somebody has to ask a developer to
 * change. They live in `site_settings` beside the logo, and every surface that
 * shows them reads them from here: the checkout, the order page, the confirmation
 * email, the packing slip.
 *
 * The defaults are deliberately demo-shaped. Nothing here is a real account, and
 * the admin card says so — a shop that quietly invents bank details is worse than
 * one that refuses to take a transfer.
 */

const clampInt = (value: unknown, fallback: number, min: number, max: number): number => {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

/**
 * Read once per request, never throw.
 *
 * A settings row that cannot be read must not take the checkout down: the shop
 * falls back to the shipped defaults, which are the same numbers the office last
 * saw, and the page still sells.
 */
export async function getOrderSettings(): Promise<OrderSettings> {
  if (databaseDown()) return DEFAULT_ORDER_SETTINGS;
  try {
    const rows = await query<{
      bank_name: string | null;
      bank_branch: string | null;
      bank_account_name: string | null;
      bank_account_number: string | null;
      whatsapp: string | null;
      pickup_note: string | null;
      delivery_fee: number | null;
      free_delivery_over: number | null;
      hold_hours: number | null;
      contact_phone: string | null;
      contact_email: string | null;
      contact_site: string | null;
      contact_facebook: string | null;
      contact_instagram: string | null;
    }>(
      `select bank_name, bank_branch, bank_account_name, bank_account_number,
              whatsapp, pickup_note, delivery_fee, free_delivery_over, hold_hours,
              contact_phone, contact_email, contact_site, contact_facebook, contact_instagram
         from site_settings where id = 1`
    );
    const r = rows[0];
    if (!r) return DEFAULT_ORDER_SETTINGS;
    const pick = (value: string | null, fallback: string) => {
      const text = (value ?? "").trim();
      return text === "" ? fallback : text;
    };
    return {
      bankName: pick(r.bank_name, DEFAULT_ORDER_SETTINGS.bankName),
      bankBranch: pick(r.bank_branch, DEFAULT_ORDER_SETTINGS.bankBranch),
      bankAccountName: pick(r.bank_account_name, DEFAULT_ORDER_SETTINGS.bankAccountName),
      bankAccountNumber: pick(
        r.bank_account_number,
        DEFAULT_ORDER_SETTINGS.bankAccountNumber
      ),
      whatsapp: pick(r.whatsapp, DEFAULT_ORDER_SETTINGS.whatsapp),
      pickupNote: pick(r.pickup_note, DEFAULT_ORDER_SETTINGS.pickupNote),
      deliveryFee:
        r.delivery_fee === null
          ? DEFAULT_ORDER_SETTINGS.deliveryFee
          : clampInt(r.delivery_fee, DEFAULT_ORDER_SETTINGS.deliveryFee, 0, 100_000),
      freeOver:
        r.free_delivery_over === null
          ? DEFAULT_ORDER_SETTINGS.freeOver
          : clampInt(r.free_delivery_over, DEFAULT_ORDER_SETTINGS.freeOver, 0, 1_000_000),
      holdHours:
        r.hold_hours === null
          ? DEFAULT_ORDER_SETTINGS.holdHours
          : clampInt(r.hold_hours, DEFAULT_ORDER_SETTINGS.holdHours, 0, 24 * 30),
      // The invoice band's contact line. Blank means "leave it out" — an empty
      // Instagram is a school with no verified page, and the defaults above only
      // fill in when there is no settings row at all.
      contactPhone: (r.contact_phone ?? "").trim().slice(0, 40),
      contactEmail: (r.contact_email ?? "").trim().slice(0, 80),
      contactSite: (r.contact_site ?? "").trim().slice(0, 80),
      contactFacebook: (r.contact_facebook ?? "").trim().slice(0, 80),
      contactInstagram: (r.contact_instagram ?? "").trim().slice(0, 80),
    };
  } catch {
    return DEFAULT_ORDER_SETTINGS;
  }
}

export type SaveResult = { ok: true } | { ok: false; error: string };

/**
 * Save the whole set at once, from one form.
 *
 * Blank fields fall back to the shipped default rather than being stored as an
 * empty string — that is how the checkout ends up showing "Bank of Ceylon" for a
 * school whose office cleared the account box by accident, instead of "Pay to: —".
 */
export async function saveOrderSettings(form: Record<string, string>): Promise<SaveResult> {
  const text = (key: string, fallback: string, max = 120) => {
    const value = (form[key] ?? "").trim();
    return (value === "" ? fallback : value).slice(0, max);
  };
  try {
    await query(
      `insert into site_settings (id, bank_name, bank_branch, bank_account_name,
                                  bank_account_number, whatsapp, pickup_note,
                                  delivery_fee, free_delivery_over, hold_hours,
                                  contact_phone, contact_email, contact_site,
                                  contact_facebook, contact_instagram)
       values (1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       on conflict (id) do update set
         bank_name = excluded.bank_name,
         bank_branch = excluded.bank_branch,
         bank_account_name = excluded.bank_account_name,
         bank_account_number = excluded.bank_account_number,
         whatsapp = excluded.whatsapp,
         pickup_note = excluded.pickup_note,
         delivery_fee = excluded.delivery_fee,
         free_delivery_over = excluded.free_delivery_over,
         hold_hours = excluded.hold_hours,
         contact_phone = excluded.contact_phone,
         contact_email = excluded.contact_email,
         contact_site = excluded.contact_site,
         contact_facebook = excluded.contact_facebook,
         contact_instagram = excluded.contact_instagram`,
      [
        text("bankName", DEFAULT_ORDER_SETTINGS.bankName),
        text("bankBranch", DEFAULT_ORDER_SETTINGS.bankBranch),
        text("bankAccountName", DEFAULT_ORDER_SETTINGS.bankAccountName),
        text("bankAccountNumber", DEFAULT_ORDER_SETTINGS.bankAccountNumber, 60),
        whatsappDigits(text("whatsapp", DEFAULT_ORDER_SETTINGS.whatsapp, 20)),
        text("pickupNote", DEFAULT_ORDER_SETTINGS.pickupNote, 300),
        clampInt(form.deliveryFee, DEFAULT_ORDER_SETTINGS.deliveryFee, 0, 100_000),
        clampInt(form.freeOver, DEFAULT_ORDER_SETTINGS.freeOver, 0, 1_000_000),
        clampInt(form.holdHours, DEFAULT_ORDER_SETTINGS.holdHours, 0, 24 * 30),
        // Contacts keep whatever was typed, blanks included: the way to take a
        // line out of the band is to empty it, and the reader restores the
        // shipped default only for a row that has never been written.
        text("contactPhone", "", 40),
        text("contactEmail", "", 80),
        text("contactSite", "", 80),
        text("contactFacebook", "", 80),
        text("contactInstagram", "", 80),
      ]
    );
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}
