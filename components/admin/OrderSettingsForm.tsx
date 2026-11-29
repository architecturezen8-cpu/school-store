import { Field, Panel, inputClass } from "@/components/admin/ui";
import SubmitButton from "@/components/SubmitButton";
import { saveOrderSettingsAction } from "@/app/admin/orders/actions";
import { lkr } from "@/lib/format";
import { hasBankDetails, type OrderSettings } from "@/lib/orders/shared";

/**
 * The shop's money and its account, in one place.
 *
 * These are not "site settings" in the logo sense — they are the facts every
 * order is priced and paid against, and they were hardcoded in `lib/orders.ts`
 * until now. `hasBankDetails` decides whether the checkout offers a transfer at
 * all, so the warning at the top is real: with no account, nobody is told to
 * transfer money to nowhere.
 */
export default function OrderSettingsForm({ settings }: { settings: OrderSettings }) {
  return (
    <form action={saveOrderSettingsAction}>
      <Panel
        title="Shop & payments"
        description="Used by the checkout, the confirmation email and the order page the moment you save. Amounts are in rupees."
        actions={<span className="text-[11px] text-muted">Changes are live immediately</span>}
      >
        {!hasBankDetails(settings) && (
          <p className="mb-5 rounded-xl bg-panel-2 px-4 py-3 text-[13px] leading-relaxed text-body">
            <span className="mr-1.5 font-semibold text-gold">Heads up —</span>
            No bank account is saved, so the checkout will not offer a transfer. Fill in the four
            bank fields below to turn it on.
          </p>
        )}

        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Delivery fee" hint="rupees">
            <input
              name="deliveryFee"
              type="number"
              min={0}
              step={50}
              defaultValue={settings.deliveryFee}
              aria-label="Delivery fee"
              className={`${inputClass} mt-2`}
            />
          </Field>
          <Field label="Free delivery over" hint="0 turns it off">
            <input
              name="freeOver"
              type="number"
              min={0}
              step={100}
              defaultValue={settings.freeOver}
              aria-label="Free delivery threshold"
              className={`${inputClass} mt-2`}
            />
          </Field>
          <Field label="Hold an unpaid order for" hint="hours · 0 never cancels">
            <input
              name="holdHours"
              type="number"
              min={0}
              max={720}
              step={1}
              defaultValue={settings.holdHours}
              aria-label="Hours to hold an unpaid order"
              className={`${inputClass} mt-2`}
            />
          </Field>
        </div>

        <p className="mt-2 text-[11.5px] text-faint">
          A delivery of {lkr(settings.deliveryFee)}
          {settings.freeOver > 0
            ? `, free once the bag passes ${lkr(settings.freeOver)}`
            : ", always charged on delivery"}
          . Collecting at the school is always free.
        </p>

        <div className="mt-6 grid gap-3 border-t border-line/60 pt-5 sm:grid-cols-2">
          <Field label="Bank">
            <input
              name="bankName"
              defaultValue={settings.bankName}
              placeholder="Bank of Ceylon"
              aria-label="Bank"
              className={`${inputClass} mt-2`}
            />
          </Field>
          <Field label="Branch">
            <input
              name="bankBranch"
              defaultValue={settings.bankBranch}
              placeholder="Matale"
              aria-label="Branch"
              className={`${inputClass} mt-2`}
            />
          </Field>
          <Field label="Account name">
            <input
              name="bankAccountName"
              defaultValue={settings.bankAccountName}
              placeholder="St. Thomas' College Matale"
              aria-label="Account name"
              className={`${inputClass} mt-2`}
            />
          </Field>
          <Field label="Account number">
            <input
              name="bankAccountNumber"
              defaultValue={settings.bankAccountNumber}
              placeholder="0000 0000 0000"
              aria-label="Account number"
              className={`${inputClass} mt-2`}
            />
          </Field>
        </div>

        <div className="mt-6 grid gap-3 border-t border-line/60 pt-5 sm:grid-cols-2">
          <Field label="WhatsApp number" hint="slips and questions">
            <input
              name="whatsapp"
              defaultValue={settings.whatsapp}
              placeholder="94770000000"
              aria-label="WhatsApp number"
              className={`${inputClass} mt-2`}
            />
          </Field>
          <Field label="Pickup note" hint="shown to collectors">
            <input
              name="pickupNote"
              defaultValue={settings.pickupNote}
              placeholder="Weekdays 8.00 a.m. – 3.00 p.m. at the school shop"
              aria-label="Pickup note"
              className={`${inputClass} mt-2`}
            />
          </Field>
        </div>

        <p className="mt-3 text-[11.5px] leading-relaxed text-faint">
          The WhatsApp number is written as digits with the country code (94 for Sri Lanka) — that is
          what a `wa.me` link needs. Anything else is stripped before the link is made.
        </p>

        {/* The band across the foot of every invoice. Real facts, not filler:
            a bill that leaves the school is the one page that reaches people who
            never opened the site. */}
        <div className="mt-6 grid gap-3 border-t border-line/60 pt-5 sm:grid-cols-2">
          <Field label="Invoice phone" hint="foot of the PDF">
            <input
              name="contactPhone"
              defaultValue={settings.contactPhone}
              placeholder="+94 66 222 2523"
              aria-label="Invoice phone"
              className={`${inputClass} mt-2`}
            />
          </Field>
          <Field label="Invoice email" hint="foot of the PDF">
            <input
              name="contactEmail"
              defaultValue={settings.contactEmail}
              placeholder="stcmatale1873@gmail.com"
              aria-label="Invoice email"
              className={`${inputClass} mt-2`}
            />
          </Field>
          <Field label="Website" hint="no https:// needed">
            <input
              name="contactSite"
              defaultValue={settings.contactSite}
              placeholder="stcmatale.lk"
              aria-label="Website"
              className={`${inputClass} mt-2`}
            />
          </Field>
          <Field label="Facebook" hint="page, not profile">
            <input
              name="contactFacebook"
              defaultValue={settings.contactFacebook}
              placeholder="facebook.com/St.ThomasMatale"
              aria-label="Facebook"
              className={`${inputClass} mt-2`}
            />
          </Field>
          <Field label="Instagram" hint="leave empty if none">
            <input
              name="contactInstagram"
              defaultValue={settings.contactInstagram}
              placeholder="instagram.com/…"
              aria-label="Instagram"
              className={`${inputClass} mt-2`}
            />
          </Field>
          <p className="self-end pb-1 text-[11.5px] leading-relaxed text-faint">
            Printed in the invoice's footer band, in this order. An empty box simply leaves that
            item out of the band.
          </p>
        </div>

        <div className="mt-6 flex justify-end border-t border-line/60 pt-5">
          <SubmitButton pending="Saving…">Save shop settings</SubmitButton>
        </div>
      </Panel>
    </form>
  );
}
