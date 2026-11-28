# Customer accounts

Until this round the store deliberately had none. An order was opened by a
signed link, tickets were sent to an address, and nothing asked a parent to make
a password for a polo shirt. The office has since been asked the same question
in three different ways — *"can I see what I bought last term?"*, *"I lost the
email"*, *"where is my order?"* — and the honest answer was "send us your
reference". So there are accounts now, and the shop will not sell to anyone
without one.

What has **not** changed: there is still no payment gateway, the office still
has no customer database screen of its own beyond the account pages, and the
storefront is still readable with the account system switched off (the shop,
the products, the events all load; only buying is gated).

---

## 1. The model

One table. `customers`:

| column | notes |
| --- | --- |
| `id` | `uuid`, the only identifier anything else stores |
| `email` | the login. Unique **case-insensitively** (`customers_email_key` on `lower(email)`) |
| `name`, `phone` | the profile, prefilled into checkout |
| `password_hash` | `scrypt$N$r$p$salt$hash`, see below |
| `address_line`, `city`, `district`, `postal` | the delivery address, kept so the second order is shorter than the first |
| `created_at`, `updated_at` | |

Two columns point at it: `orders.customer_id` and `bookings.customer_id`, both
`on delete set null` — deleting an account must not delete the school's sales
history, and an order must not become unreadable because a parent closed their
account. `customer_favourites (customer_id, slug)` is the wishlist, keyed to the
product **slug** so a saved item survives a price change and a product rename.

The schema block is appended to `db/schema.sql` and is idempotent (`create table
if not exists`, `add column if not exists`), so the schema bar on `/admin`
repairs an older database in place. The same statements are the Supabase
migration `customer_accounts_and_favourites`.

### Passwords

`scrypt`, `N = 16384, r = 8, p = 1`, 64-byte key, 16-byte random salt, stored as
a single string so a future change of parameters can be read per-row:

```
scrypt$16384$8$1$<salt base64>$<key base64>
```

Verification is `timingSafeEqual`. A sign-in for an address that does not exist
still runs a scrypt against a **decoy** hash, so "no such account" and "wrong
password" take the same time and return the same sentence — *"That email and
password do not match an account."* There is no password-strength theatre: the
rule is eight characters (`PASSWORD_MIN`), stated on the form, and nothing more.

### What there is not

No email verification, no reset-by-email, no OAuth, no second factor, no
"remember this device". Each of those needs a mail path this school can depend
on (see the SMTP note in `DEPLOY.md`) and an office that can answer a phone. So:

- a typo'd address makes an account nobody can log back into;
- the office fixes it — `Admin → nothing`, but a password reset is a one-line
  SQL statement, printed below, and the same for an address change.

```sql
-- the office resets a password: run signUp's hash locally, paste it in
update customers set password_hash = 'scrypt$16384$8$1$…$…', updated_at = now()
 where lower(email) = lower('parent@example.lk');
```

A password-reset flow is the obvious next round's work, and it wants a signed
link (`HMAC("reset:" + customer + ":" + expiry)`) — the same trick the order
links already use.

---

## 2. The cookie

`thomian_customer`, `httpOnly`, `sameSite=lax`, `secure` when the request is
https, `path=/`, 30 days.

```
<uuid>.<expiry unix seconds>.<HMAC-SHA256("customer:" + uuid + "." + expiry)>
```

Signed with `CUSTOMER_SECRET`, falling back to `TICKET_SECRET`, then
`ADMIN_SECRET`, then a development key that is logged as a warning. There is no
session table: the signature *is* the session, so a database read is not on the
path of every page render, and rotating `CUSTOMER_SECRET` signs everybody out
at once. It is not the admin cookie and it grants nothing in `/admin`.

`currentCustomer()` in `lib/customers.ts` is the only reader. It is
`server-only` — no client component may import it, which is why the browser-safe
half of the types (`ACCOUNT_TABS`, `STATUS_TONE`, `REASON_NOTE`,
`PASSWORD_MIN`) lives in `lib/customers/shared.ts`.

---

## 3. The routes

| Route | Does |
| --- | --- |
| `POST /api/account/sign-up` | name, email, phone, password → account, sets the cookie, **claims history** (below) |
| `POST /api/account/sign-in` | email, password → cookie |
| `POST /api/account/sign-out` | clears the cookie |
| `PATCH /api/account/profile` | name, phone, address (the email is deliberately not editable here) |
| `POST /api/account/password` | current + new password, re-hashes, keeps the session |
| `PUT /api/favourites` | toggle one slug on or off |
| `POST /api/orders` | **401 `{ needsSignIn: true }`** without a session |
| `POST /api/bookings` | the same 401 |
| `POST /api/account/claim-orders` | re-run the claim after the fact (used by the sign-in page when an older account buys with a different address) |

All of them answer with the same shape of JSON `{ ok, … }` or `{ error }`, and
none of them leaks whether an address exists.

### Claiming history

Signing up with an address the school already has orders for **attaches them**,
inside one transaction: `update orders set customer_id = $1 where customer_id is
null and lower(email) = lower($2)`. It is what makes the first login feel like
the shop knows you — the blazer from March is already in the list. It is
deliberately limited to rows with `customer_id is null`, so a second account
cannot take an order that already belongs to somebody, and it never runs on
sign-in, only on sign-up (plus the explicit endpoint above).

The trade-off is honest: **whoever controls the email controls the history**.
That is the same trust the order links already put in the inbox, and the office
can see exactly which account owns an order on the order's page.

---

## 4. Where the gate is

Four places, all server-side. The browser never decides:

1. **`/checkout`** — a server component. No customer → `redirect("/account/sign-in?next=/checkout&reason=buy")`. The bag lives in `localStorage`, so the round trip loses nothing.
2. **`POST /api/orders`** and **`POST /api/bookings`** — `401 { needsSignIn: true }` before validation, and the buyer's email/phone is taken from the account, not the body.
3. **`/account`** — the whole page is behind the cookie; `/account/sign-in` is the only public door.
4. **`/order/[reference]`** and **`/order/[reference]/invoice`** — the signed link from the email, *or* the owning account. A bare reference gets the sign-in card, not the order.

### "Track my order"

The navbar, the footer and the checkout's success dialog all send the same
event. The handler asks the server whether there is a session:

- **signed in** → `/account?tab=orders` scrolled to `#track`, with the order
  list, each card's status, and the timeline inside;
- **not signed in** → a **sign-in popup** (`TrackOrderModal`) — the reason line
  says why ("Orders live in your account"), and the form posts to the sign-in
  route with `next=/account?tab=orders#track`, so the person lands exactly where
  they were trying to go. Escape and a click outside close it; focus is trapped
  and returned, the same as the search overlay.

`/order` itself no longer asks for a reference and an email — it redirects to
the account list or to sign-in, which is one door instead of two.

---

## 5. The account page — `/account?tab=…`

Four tabs, the count on each, and the URL carries the tab so a link can point at
one. Nothing on the page is a placeholder: no fake points, no invented loyalty
tier.

**Orders** (`?tab=orders`, anchor `#track`) — newest first. Each card is the
reference, the date, the total, the items as thumbnails with quantities, a
status chip (`STATUS_TONE` keeps the colour in one place), and a one-line
subtitle that says how it is arriving — **"Delivery"** or **"Collect at
school"**. The chosen card expands to its `order_events` timeline, the address,
the payment state, and three buttons: *View order*, *Invoice PDF*, and
*Buy again* (which loads the same lines into the bag, skipping anything that has
sold out since).

**Tickets** (`?tab=tickets`) — every booking with the event, the date, the tier
and the seats, each ticket's code, and a link to the ticket page for the QR.
Tickets bought before the account existed are claimed the same way orders are.

**Favourites** (`?tab=favourites`) — the heart on a product or a shop card is a
`PUT /api/favourites`. Signed in, the heart fills immediately (optimistic) and
rolls back with a toast if the write fails; signed out, it opens the same
sign-in popup with `reason=favourite`, and the product it was pointing at is
still there when the person comes back. The list shows live prices, so a sale
or a price rise is visible, and a saved product that has been deleted disappears
rather than 404ing.

**Profile** (`?tab=profile`) — name, phone, address, and the password form,
side by side with a summary of the account (email, member since, orders,
tickets). Saving the address is what makes the next checkout prefilled.

---

## 6. The email and the invoice

Both live in `ORDERS.md` §6, because they are part of buying. The one line that
belongs here: the mail goes to the **account's** address, always, and the
invoice attached to it is the same document the account's *Invoice PDF* button
serves — one builder, `invoiceForOrder`, two doors.

---

## 7. Testing it

```
QA_MODULES=/tmp/qaenv/node_modules QA_LIBS=/tmp/al/lib QA_STUB_IMAGES=1 \
  BASE=http://127.0.0.1:3000 node qa/orders.mjs
```

33 steps, the first third of which is the account itself: a stranger clicks
"Track my order" and gets a dialog rather than a page; `/checkout` sends them to
sign-in; a new account is created through the real form; the checkout comes back
with the email already filled and read-only; the account opens with no orders;
a heart saves to the favourites tab; a second browser context proves the page
and the invoice PDF are closed to a stranger; the buyer signs back in and finds
the order and the invoice.

`qa/browser.mjs` exports `signUpCustomer(page, tag)` for the other suites —
every script that buys something now starts by making an account, because an
anonymous `POST /api/orders` is correctly a 401.
