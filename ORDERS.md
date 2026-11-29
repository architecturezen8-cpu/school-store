# Buying something

Everything a parent does between "I'll take that cap" and "it's in my hands", and everything the office does in between. This is the shop's checkout, not the ticket desk — tickets have their own document in `TICKETS.md`.

---

## 1. The shape of it

```
/shop ──► bag ──► /checkout ──► POST /api/orders ──► /order/STC-01042?t=…
                  (a page)       (prices the order      (the buyer's page:
                                  again, server-side)     status, slip, history)
                                                            │
/admin/orders ◄──────────────────────────────────────────────┘
   list → open → "Payment received" / "Packed" / "Ready" / "Cancelled"
        → each move emails the buyer
```

Three ways to pay, two ways to receive, and one delivery fee, all decided in **Admin → Settings → Shop & payments**:

| Setting | What it does | Default |
| --- | --- | --- |
| `deliveryFee` | charged on a delivery under the threshold | LKR 400 |
| `freeOver` | deliveries at or above this are free; `0` disables it | LKR 5,000 |
| `holdHours` | how long an unpaid transfer keeps its stock; `0` never expires | 48 |
| `bankName` / `bankBranch` / `bankAccountName` / `bankAccountNumber` | shown on the checkout, the email, the order page | empty — see below |
| `whatsapp` | digits with the country code, for a `wa.me` link | `94770000000` |
| `pickupNote` | where and when to collect, in the school's words | weekdays 8–3 |

Nothing about money is hardcoded. `deliveryFor(subtotal, fulfilment, settings)` is the only place the arithmetic lives, and both the checkout (to show a total) and `createOrder` (to charge one) call it with the same settings.

**No account, no transfer.** The defaults leave the bank fields empty on purpose. A
demo account number in a default is a number some parent will transfer two thousand
rupees into, so until the office has typed the real one the checkout offers cash
only — and says why, in one sentence. `hasBankDetails()` is the single test for it,
and the admin card carries the same warning.

**Collecting is always free.** That is the whole point of walking to the school, and a parent standing at the counter should not be charged for a courier who never left the office.

---

## 2. The bag

Held in `localStorage` under `thomian-bag-v1`, in `components/context/CartContext.tsx`.

It survives a refresh, a closed tab, and a flat battery. The rules that keep it honest:

- the **first** write after mount is skipped — it would be the empty bag of a fresh render, and would erase the very bag the read is about to restore;
- a stored bag is **validated** line by line (id, slug, quantity) rather than trusted: a half-written value is an empty bag, not a broken page;
- a line remembers its shelf cell (colour × size) and how many are on it, so the bag's `+` cannot walk past the three hoodies that exist.

---

## 3. The checkout — `app/checkout/page.tsx`

**A signed-in buyer, or nobody.** The page checks the account cookie on the server and redirects to `/account/sign-in?next=/checkout&reason=buy` when there is none — the bag is kept in the browser, so the trip costs nothing. The email is the account's and is read-only on the form; the name, phone and address are prefilled from the profile, which is why the second checkout of the term is three fields shorter than the first. See [ACCOUNTS.md](ACCOUNTS.md).

A page, not a dialog. The old one was a modal with three fields and a delivery fee that appeared from nowhere; a page has room for the two decisions that change the total, and for the summary to sit beside them so the number never surprises anyone at the last tap.

Three questions, in the order people ask them:

1. **How you'll get it** — collect at school (free) or deliver (fee, "free over X" when it applies). Choosing delivery reveals the address; choosing collection hides it, because asking for a street address from someone walking to the shop is noise.
2. **Who it's for** — name and phone, prefilled from the account and editable (a parent may be sending it to a hostel). The email is the account itself: every confirmation, invoice and status follows it.
3. **How you'll pay** — cash (on delivery or at the counter) or bank transfer.

Then a gold button with the total on it. The button is inside the summary, so "place order" and "LKR 6,000" are the same thing to look at.

Client components import only from `lib/orders/shared.ts`. The moment one imports `lib/orders.ts`, the bundler drags `pg` — and `util/types` — into the browser and the build fails. That is not a style rule, it is why that file exists.

---

## 4. `POST /api/orders`

`app/api/orders/route.ts`, validated by `createOrderSchema` (zod).

- **No session, no order.** The endpoint answers `401 { needsSignIn: true }` before it reads the body, and the address on the order is the account's — a POST that claims somebody else's email is ignored, not trusted.
- Prices come from the **database**, never from the request. The body says what and how many; the server decides what it costs.
- Delivery is recomputed with `deliveryFor`, so a browser that claims "pickup" gets a free order and one that claims to be over the threshold on a 900-rupee bag does not.
- Stock is taken inside one transaction with `update … where qty >= $4` as the referee: a burst of checkouts cannot oversell, and the losing order is told which line sold out.
- A transfer sets `hold_until = now() + holdHours`; the stock is reserved while the money moves.

| Response | Meaning |
| --- | --- |
| `201 { order, token, email: { queued } }` | placed; `token` is the signature for the order's own link |
| `401` | no account cookie — sign in and come back |
| `400` | an unknown product, or a delivery with no address |
| `409` | a line sold out between the bag and the button |
| `503` | no database |

---

## 5. The status machine

```
pending ──► paid ──► packed ──┬──► shipped ──► delivered      (a delivery)
                              └──► ready ─────► collected      (a pickup)
   └────────────► cancelled ◄──┘  (any non-terminal state, and the stock goes back)
```

`ready` and `collected` exist because a school-shop order is usually walked out of the building: "shipped" on a cap waiting in a drawer behind the counter is a lie the parent has to decode. A pickup order is never offered "handed to the courier", and a delivery is never offered "collected" (`nextSteps` filters them).

Cancelling returns every counted line to `product_stock` **inside the same transaction**, because the stock was taken when the order was placed. Nothing else would keep a stock sheet honest.

### Unpaid transfers expire

`expireUnpaidOrders()` runs lazily whenever the orders screens are opened — there is no scheduler on this host, and a sweep at the moment somebody looks is honest. A 48-hour-old unpaid transfer is cancelled and its stock returned; the buyer's page says so, in words.

---

## 6. Emails

`lib/orders/email.ts`, through the same transport as tickets (Resend if `RESEND_API_KEY`, else SMTP, else "not configured" and a line in the log).

The confirmation is **a designed message, not a bill**. It follows the ticket mail — the crest on navy in a white disc, a gold tile carrying the status and the reference, the items with their photographs, three facts across, the journey as a progress strip, the address or the pickup note, the bank panel when it is a transfer, and one wide gold button — because a parent who has just bought a blazer should not receive a spreadsheet with a total at the bottom. The bill itself is the **attached PDF** (`lib/orders/invoice.ts`), which is a document, not a web page.

- **Placed / pending** — the message above, plus `invoice-<reference>.pdf` attached.
- **Paid** — "payment received", the invoice again, now marked paid.
- **Every other status** — the same design, one line of news, no attachment (a shipping notice with a bill in it is noise).
- **Cancelled** — with the reason, if the office typed one.

The invoice is drawn with `pdf-lib`, not screenshotted, to one letterhead layout
— the corner block, gold rule, table bar, QR placement and footer band live in
`lib/pdf/sheet.ts`, shared with the ticket receipt so both documents match:

- **the corner** — `INVOICE` set large in navy at the top left, a short gold rule under it, and a navy block at the top right, rounded where it meets the paper, carrying the crest in a white disc, `THE THOMIAN STORE`, the college and the motto;
- **who and what** — `INVOICE TO` with the buyer's name, email, phone and address on the left; invoice number, date, payment method and status on the right, the status in its own colour;
- **the table** — a navy bar with rounded ends over `QTY · ITEM DESCRIPTION · UNIT PRICE · TOTAL` in white, one airy row per item with a hairline between rows, the variant under the name;
- **the money** — items and delivery under the last row, right-aligned, a rule, `Total`, then `AMOUNT DUE` (or `PAID IN FULL`, or `Nothing due` when cancelled) in the status's colour, with the paid date underneath;
- **the small print** — `TERMS & CONDITIONS` and `PAYMENT INFO` on the left: the exchange policy, and then the bank account rows, or the cash note, or that it is paid;
- **the signature line** — where a hand would sign, the **QR** back to the live order, captioned `SCAN TO TRACK`;
- **the band** — navy across the full width at the very foot, gold hairline along its top, the words **Automated receipt.** set in black on the paper just above it, and inside the band the shop's phone, email, website and pages in white, with the page number at the right.

Nothing is printed below that band: the page number, the reference and the ribbon all live inside it, so nothing can fall into a printer's dead margin. The palette is the site's own — navy `#0a1224`, gold `#ffd444`, white — and it appears exactly three times (corner, bar, band). One typeface throughout, Helvetica regular/bold/oblique: no display face, no script.

Long orders flow onto a second page that repeats the navy strip with `INVOICE <reference> · continued` and the table bar, and the last row is never left alone at the foot with the money overleaf. The phone, email, website, Facebook and Instagram lines are **settings** (`/admin/settings → Shop & payments`), not constants: an empty box simply leaves that item out of the band.

It is deliberately **not** the ticket receipt with more on it. The receipt is one page and one table; this has to answer a bursar's questions — which navy shirt, in which size, paid or not, and what the courier was paid — while looking like stationery. The photographs that used to sit in the item rows were dropped in this layout: the reference design is a text table, and a thumbnail on every row made the money harder to scan down.

Product photographs and the crest travel **inside** the mail (`cid:` parts, normalised through sharp: crest → transparent PNG, items → 240 px JPEG). Nothing is fetched from the network during a send; a mail client that blocks remote images still shows the whole thing.

Two rules learned the hard way:

1. a send is **bounded** (`withDeadline`, 12 s). Nodemailer's timeouts cover a conversation, not the DNS lookup in front of it, and a mail host that never answers must not become a page that never loads;
2. sends from a server action go through `after()`, so the office gets its redirect immediately and the mail log — not a spinner — carries the outcome.

Every attempt is written to `email_log` with `kind = 'order'`, which is what **Admin → Email log** shows.

**Admin → the order page → Preview email** (`/admin/orders/<ref>/email`) renders the exact message from the same builder, with the attachment list in the response headers — the answer to "what did they actually get?" without asking a parent for a screenshot. Two details make the preview worth trusting: the `cid:` images are pasted in as data URIs (a browser cannot resolve `cid:`, so the photographs used to show up as their alt text), and with no `kind` it shows the mail for the order **as it stands** — a preview of a paid order that still says "waiting for payment" only confuses the office. `?kind=placed` is the copy from the till. **Invoice PDF** beside it downloads the document the buyer was sent.

The crest on the masthead is the school's uploaded logo when there is one and the built-in shield (`public/brand/crest.png`, rasterised from the storefront's own crest) when there is not — a fresh install, or a development database, still sends a letter with the crest on it. The same file is the fallback on the invoice.

---

## 7. The buyer's page — `/order/[reference]?t=…`

Two ways in, both narrow:

- the signed link in the email — `HMAC("order:" + reference)`, 16 characters, in `lib/orders/sign.ts`;
- a signed-in account that owns the order (`orderBelongsTo`).

A bare reference opens neither: knowing `STC-01042` is not knowing somebody's address, and the page now offers a sign-in door rather than a reference-and-email lookup. `/order` itself redirects — to `/account?tab=orders` when signed in, to `/account/sign-in?reason=track` when not.

- Progress is drawn per way of receiving: placed → paid → packed → on the way → delivered, or → ready → collected.
- A transfer that is still pending shows the bank panel, a **slip uploader**, and a WhatsApp button with the reference already in the message.
- History is the `order_events` timeline, newest first.
- **Invoice PDF** downloads the same document that was attached to the email.

`POST /api/orders/[reference]/proof` takes the slip as multipart, checks the signature, re-encodes the image through sharp (so a "photo" that is a `.exe` is refused), and records the path on the order. The office sees the slip on the order's page.

`GET /order/<ref>/invoice?t=<signature>` serves the PDF. It accepts the signed link or the owner's account cookie and answers **403** to anything else — a bare reference included.

---

## 8. The office — `/admin/orders`

- **List** — new / to pack / on the way / done / cancelled, each with a count, plus what is in the box and how it is leaving.
- **Order** — the address, the items, the payment with the slip shown full size, the history, and the buttons the status deserves. Cancelling asks for a reason because "cancelled" on its own answers nothing.
- **Packing slip** (`…/slip`) — printable, white, no prices but the total, with space for two signatures.
- **Resend email** — for the parent who says nothing arrived.

---

## 9. PGlite, and why the database queues

The embedded database is **one** Postgres connection in WASM, not a pool. Two requests halfway through a transaction share it, and a `select … for update` in each waits for the other until the process stops answering — every page, not just those two.

`lib/db.ts` therefore serialises work on the embedded backend (`serialise`): a transaction holds the database from BEGIN to COMMIT, and plain queries queue behind it. The related rule is that **nothing inside a transaction may call `query()`** — it would wait for the transaction it is inside. `setOrderStatus` used to do exactly that when it read the moved order back; it now returns the id and reads the order after the commit.

Neither rule applies to a hosted Postgres, where every transaction gets its own connection.

---

## 10. The live database

`db/schema.sql` is the source of truth, and it is idempotent: every `create table`
is `if not exists` and every column is `add column if not exists`, so applying it to
a database that is already selling only adds what is missing.

- **Hosted (Supabase, Neon, RDS):** `DATABASE_URL` in the environment, then
  `npm run db:migrate`. The shop seeds itself on first boot if `products` is empty.
- **Embedded:** nothing to do — `.pglite/` is created and kept up to date on boot.

The Supabase project for this shop had the tables from an earlier round but not the
order columns this round added (`fulfilment`, `payment_method`, the address fields,
`proof`, `hold_until`, `paid_via`) nor the `ready`/`collected` states. That is the
migration `order_fulfilment_payment_and_shop_settings`. A quick way to see the drift
without a password:

```sql
select table_name, string_agg(column_name, ', ' order by ordinal_position)
  from information_schema.columns
 where table_schema = 'public' and table_name in ('orders', 'site_settings')
 group by table_name;
```

## 11. Testing it

```
QA_MODULES=/tmp/qaenv/node_modules QA_LIBS=/tmp/al/lib node qa/orders.mjs
```

**33 checks.** The new front half is the account gate: "Track my order" opens a sign-in dialog for a stranger, `/checkout` redirects to sign-in, a new account is created and lands back in the checkout, the account opens empty, and a heart saves a favourite to the account. Then the older path: the bag surviving a refresh, the fee and the free-over threshold and pickup being free, a delivery placed end to end, a transfer with a slip uploaded from the buyer's own page, a bare reference refused, a signed-out `/order` redirected, the buyer signing back in to find the order, the invoice downloading as a real PDF and answering 403 to a stranger. On the office side: the list, the slip image, "Payment received", the packing slip, the invoice, the email preview (with its attachments named in the header), cancelling with a reason, and the delivery fee being editable and obeyed. It puts the fee back where it found it.

Run it against `npm start` rather than `next dev`: in dev the first request to each route compiles it, and a 30-second compile looks exactly like a hang.
