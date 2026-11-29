# QA report — "The Thomian Store"

Real Chromium (131) driving the running Next.js dev server at 1440 / 820 / 393 px,
plus automated layout / a11y / interaction probes. Server: webpack dev, PGlite backend.

## Bugs found and fixed

| # | Area | Bug | Fix |
|---|------|-----|-----|
| 1 | Tickets page | Hydration mismatch on every load: `fullDate()` renders `Saturday, 9 January 2027` in Node but `Saturday 9 January 2027` in Chromium (ICU build difference — the `en-GB` weekday+day pattern is not stable across engines). React throws away the server tree. | `lib/dates.ts` formats each part explicitly with `formatToParts` and joins them itself. |
| 2 | Footer | "Track my order" points at `#track`, but nothing listens for it — clicking does nothing. The checkout success dialog tells the customer to track "from the footer". | Footer links emit the same `openTrack()` event the navbar uses. |
| 3 | Tickets page | Event cards use a fixed column layout, so the two-line title on "Inter-House Athletics Meet" pushed its **BOOK** button below the other three cards. | Cards are flex columns; title block grows, footer line is pinned with `mt-auto`. |
| 4 | Navbar | `aria-label="Home"` on the crest link does not contain the link's visible text (`1873 / ANIMO ET FIDE` from the SVG crest) — WCAG 2.5.3, axe `label-content-name-mismatch` (serious) on **every** page. | Crest SVGs are decorative (`aria-hidden`), link label is the real text. |
| 5 | Search overlay | Category shown as the raw slug — "event-clothings". | Uses `getCategoryName()`. |
| 6 | Checkout | Inputs have no `name` attribute: no autofill, no password-manager/browser autocomplete, and no form semantics for assistive tech. | `name`, `autoComplete`, proper `type`/`inputMode` on every field. |
| 7 | Shop grid | Broken/blocked product images render as an empty navy rectangle with the alt text spilling out — looks like an unfinished page. | Card image area keeps its 4:5 box and shows a crest placeholder when the image fails to load. |
| 8 | Home hero | Carousel caption counter ("01 / 03") and the slide captions are the only description of the hero image — no `alt` text at all. | Real `alt` on the hero image, decorative layers hidden. |

## Checked and found healthy

- Add to bag → bag drawer → checkout → order placed (`STC-01044`) → track order timeline, all in the browser.
- Ticket booking modal: tier selection, quantity, stepper, total.
- Search overlay: query, result, add-to-bag.
- Product page: size/colour pickers, quantity, details.
- Mobile 393 px: no horizontal overflow on `/`, `/shop`, `/product/*`, `/tickets`.
- Keyboard: first Tab lands on the brand link with a visible focus ring; no focus stops on hidden elements.
- 404 page renders with chrome, CTA and footer.

## Re-running the checks

```bash
bash qa/setup.sh          # once: Chromium + shared libs for the harness
npm run dev &             # store on :3000
QA_MODULES=/tmp/qaenv/node_modules QA_LIBS=/tmp/al/lib node qa/e2e.mjs
QA_MODULES=/tmp/qaenv/node_modules QA_LIBS=/tmp/al/lib node qa/axe.mjs
QA_MODULES=/tmp/qaenv/node_modules QA_LIBS=/tmp/al/lib node qa/crawl.mjs 1440
```

`qa/` is a dev harness only — none of it is imported by the app and none of its
packages were added to `package.json`.

## Not a bug (harness artefacts, recorded so they are not re-investigated)

- Full-page screenshots pin the `position: fixed` navbar mid-page and clip scroll-revealed
  sections. Viewport-by-viewport strips are used instead.
- `images.pexels.com` is unreachable from this sandbox, so those five remote product
  photos always report as failed here. The local `public/images/*` files all load.

---

# Round: customer accounts, the designed order email, the invoice

The shop stopped selling to guests. What follows is what that cost and what was
found while paying it.

## What was built

| Area | What it is now |
| --- | --- |
| Accounts | `customers` + `customer_favourites`, `customer_id` on orders and bookings; scrypt passwords, a signed cookie, no session table (see `ACCOUNTS.md`) |
| The gate | `/checkout`, `POST /api/orders`, `POST /api/bookings`, `/account`, `/order/[reference]` and its invoice — all refuse without a session |
| "Track my order" | signed in → `/account?tab=orders#track`; signed out → a sign-in dialog that remembers where you were going |
| The account | four tabs — orders with the timeline and invoice, tickets, favourites, profile |
| The order email | the ticket-mail design: crest on navy, gold status band, items with photographs, three facts, progress strip, address, attached bill |
| The bill | an A4 invoice drawn with `pdf-lib` — masthead, billed-to/deliver-to, item rows with thumbnails, totals, amount due, bank panel or cash note, QR, timeline, closing panel |

## Bugs found and fixed in this round

| # | Area | Bug | Fix |
|---|------|-----|-----|
| 1 | Checkout | The email field was editable, so the confirmation and every later invoice could go to an address that was not the account's. | The email is the account's, printed read-only; `POST /api/orders` takes the address from the session, never the body. |
| 2 | Order API | `GET /api/orders/<ref>?email=` answered with the buyer's name, phone and street address to anyone who knew a five-digit reference and typed an address into the query string. | Requires the signed `?t=` link or the owning account; otherwise `403`. The orphaned lookup component was deleted with it. |
| 3 | Order email preview | Every product photograph rendered as its alt text, because a browser cannot resolve `cid:` — the office would have concluded the buyer got a broken message. | The preview rewrites `cid:` to data URIs of the same bytes; the send path still uses real inline parts. |
| 4 | Order email preview | Always rendered the "placed" mail, so a paid order showed "Waiting for payment" above a progress strip that said PAID. | No `kind` now means the mail for the order's current status; `?kind=placed` is the till copy. |
| 5 | Order email + invoice | A transfer marked paid by the office printed "Paid · office" — a database value on a document a parent keeps. | `paidViaPhrase()` turns it into "by bank transfer" / "at the school office" / "to the courier", and a transfer always says bank transfer. |
| 6 | Order email | With no uploaded logo the masthead fell back to the letters "STC" in a circle. | The built-in crest (`public/brand/crest.png`) is the fallback, in the mail and on the invoice. |
| 7 | Invoice | A column rule struck through the item name and price, thumbnails touched it, and the timeline could print over the QR. | Rows have a 48 pt minimum, thumbnails are inset, and the timeline is placed above the QR's own bottom. |
| 8 | Invoice | No space for anything under the totals on a one-item order — the page ended in dead white. | A closing panel (exchange policy, thank-you line) is drawn at the foot of every page. |
| 9 | Account | The order card printed "Delivered" next to the date as the *fulfilment* label, next to a delivery that had not happened. | It says "Delivery" or "Collect at school". |
| 10 | Footer | "Track my order" pointed at `#track` with nothing listening. | It emits the same event as the navbar, so it opens the account or the sign-in dialog. |
| 11 | QA harness | Every older suite bought anonymously and would now 401. | `qa/browser.mjs` exports `signUpCustomer()`; ten suites create an account before buying. |

## Re-running the checks

```bash
QA_MODULES=/tmp/qaenv/node_modules QA_LIBS=/tmp/al/lib QA_STUB_IMAGES=1 \
  BASE=http://127.0.0.1:3000 node qa/orders.mjs     # 33/33
```

Green on the production build: `orders` 33/33, `round23` 16/16,
`booking-delete` 11/11, `email-log` 13/13, `stock` 12/12, `admin-palette`
27/27, `schema-guard` 12/12.

`stock` and `round23` want a database whose shelf has not been sold down —
`rm -rf .pglite` before them, with the server stopped.

---

# Round: the invoice, redrawn — and tilted ticket squares

Two things the office asked for in their own words: *the invoice does not look
clean next to the ticket receipt*, and *the QR should sit in the square even when
the square is slanted*.

## The invoice

Rebuilt in `lib/orders/invoice.ts`, from the ticket receipt's grammar rather than
from a poster's:

- **one typeface** — Helvetica regular / bold / oblique, no serif, no script;
- one navy rule at the top edge and one gold hairline under it, and nothing else
  that is decoration;
- a header that says what the document is, for whom, and on what date;
- an item table with the photograph, the variant, the quantity, the unit price
  and the amount on one band, with a hairline between rows;
- totals right-aligned under the amounts; the amount due in the status colour —
  green when paid, red when cancelled;
- how to pay in sentences, with the bank rows only when a transfer is actually
  possible;
- the QR, the timeline, the buyer's note and the closing panel **placed from the
  last thing written**, so a one-item invoice does not end in half a page of
  white.

Bugs fixed on the way:

| # | Bug | Fix |
|---|-----|-----|
| 1 | The navy rule above **Total** was drawn through the "Delivery" row. | The rule goes in the gap above the total, and the gap is part of the row. |
| 2 | The crest and the motto ran into the header rule, and the gold hairline crossed the shield. | Header geometry rebuilt: crest above the rule, text inside it. |
| 3 | "WHAT HAS HAPPENED" was printed with its rows hidden under the note panel. | The timeline is drawn first and the note panel is placed from where it stopped; the timestamps stop short of the QR column. |
| 4 | The status chip floated under the payment block, unattached. | It sits on the "PAYMENT" label's baseline, at the right of that column. |
| 5 | Thumbnails touched the row rule. | Row height raised, the rule moved down. |
| 6 | The document called itself a **TAX INVOICE**. | It is an invoice. The school is not VAT-registered and a parent is not claiming input tax. |

## Tilted white squares

`lib/tickets/detect.ts` no longer looks for axis-aligned runs. It thresholds the
design at a working resolution, flood-fills the white regions, takes the convex
hull of each candidate's outline, and computes its minimum-area rectangle with
rotating calipers — keeping the largest region that is square (sides within 15%)
and filled by its own pixels (which is what separates a square from a circle, a
letter or a border). The angle comes out of that rectangle.

`composeTicket` then rotates the QR by the same angle about the square's centre —
rendered at 3× and resampled down so the module edges stay crisp — and composites
it with a **transparent** background, so only the rotated white square of the code
is painted and the artwork between its corners is untouched.

The angle is stored per design (`ticket_templates.qr_angle`, a Supabase migration
of its own), so a ticket sold this morning is re-rendered with the right rotation
tonight.

Designs uploaded before this existed have no angle recorded, so the admin's
design list grows a **Re-measure** button: it re-reads the file already on disk,
measures the square again and updates the row — no hunting for the original
artwork and uploading it a second time. (`remeasureTemplate` in
`lib/tickets/templates.ts`.)

`qa/ticket-tilt.mjs` proves it end to end: an 8° design through the admin form →
a booked ticket → the QR decoded with jsQR, its top edge measured at 7.9°, its
centre within 0.5 px of the square's, and **zero** black pixels outside the tilted
square.

## The invoice's letterhead

Round 29 redrew the bill to the layout the school picked out: `INVOICE` large at
the top left, a navy block at the top right holding the crest and the shop's name,
the buyer on the left and the invoice number, date, payment and status on the
right, a navy bar over the item table, totals under the last row, terms and
payment on the left, the **QR where the signature would be**, and a navy footer
band carrying the phone, email, website and Facebook page — with **Automated
receipt.** in black on the paper just above it.

The band is the reason this needed a test. A bill is printed, so anything drawn
under the band — a page number, a reference line, a tagline — ends up in the
photocopier's dead margin. `qa/invoice-design.mjs` buys a real order, downloads
the PDF, rasterises page one and checks the paper itself: the navy corner, the
gold rule under the title, the table bar found by scanning rather than assumed (its
height moves with the address), the QR decoded back to *this* order, the band
reaching both bottom corners with nothing under it, the ribbon rising out of it,
and the contact line printed in white inside it. 18/18.

Three things the first drafts got wrong and a screenshot caught:

1. the row hairlines were drawn *below* each row, which put a rule through the
   top of the next row's figures — they are now drawn above the row they open,
   nine points clear of the text;
2. the crest is navy line art on transparent, so it vanished on a navy block
   until it was given a white disc to sit in;
3. the ribbon's gold edge and the band's gold hairline crossed each other; the
   hairline was drawn first and the ribbon over it. The school then asked for no
   ribbon at all — the band now carries one plain line, `Automated receipt.`, in
   black above it, and the band itself holds only the contact row and the page
   number.

## The same paper for the ticket bill

The receipt a booking produces is now printed on the same letterhead as the shop
invoice: the pieces that make it a *school document* — corner block, gold rule,
navy table bar, the QR where the signature goes, the footer band with the contact
line and `Automated receipt.` — were pulled out of `lib/orders/invoice.ts` into
`lib/pdf/sheet.ts`. What each document keeps is only what is true of it: the
invoice has items and an amount due, the receipt has an event, tiers and one line
per code.

`qa/letterhead-check.mjs` holds the pixel assertions; `qa/invoice-design.mjs` and
`qa/receipt-design.mjs` run it against a real PDF each. The receipt script also
reads the text layer (in a child process — `pdf-to-img` and `pdfjs-dist` are
different builds of pdf.js and cannot share one) and checks that every ticket's
code appears exactly once, under the tiers and above the money.

Two bugs the screenshots caught on the way:

1. at eight codes the list reached the foot and the totals were drawn *over* the
   QR; the list now breaks to a continuation page instead — a code is never
   dropped to make the total fit;
2. the continuation page's rules were drawn on page one, because the code held a
   `page` variable from before the break. Every draw now goes through `pen.page`.

## Re-run

```bash
QA_MODULES=/tmp/qaenv/node_modules QA_LIBS=/tmp/al/lib QA_STUB_IMAGES=1 \
  BASE=http://127.0.0.1:3000 node qa/ticket-tilt.mjs     # 8/8
QA_MODULES=/tmp/qaenv/node_modules QA_LIBS=/tmp/al/lib \
  BASE=http://127.0.0.1:3000 node qa/invoice-design.mjs  # 18/18
QA_MODULES=/tmp/qaenv/node_modules QA_LIBS=/tmp/al/lib \
  BASE=http://localhost:3000 node qa/receipt-design.mjs  # 25/25
```

Green on the production build: `ticket-tilt` 8/8, `square-rule` 13/13,
`ticket-codes` 16/16, `per-ticket` 19/19, `seat-cap` 9/9, `booking-delete` 11/11,
`email-log` 13/13, `orders` 33/33, `admin-palette` 27/27, `invoice-design` 18/18,
`receipt-design` 25/25.
