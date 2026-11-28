import { cache } from "react";
import { cookies } from "next/headers";
import {
  createHmac,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { databaseDown, query, transaction } from "./db";
import { errorMessage } from "./errors";
import {
  normaliseEmail,
  profileSchema,
  signInSchema,
  signUpSchema,
  type Customer,
  type CustomerIdentity,
  type ProfileInput,
} from "./customers/shared";

/**
 * Customer accounts: the row, the password and the cookie.
 *
 * The shop used to have no logins on purpose — a parent buying a cap should not
 * have to remember a password to find out where it is. That was the right call
 * while the only thing behind a login was a tracking form. It stopped being the
 * right call when the shop gained orders, tickets, favourites and a payment slip
 * uploader: all four belong to one person, and none of them can be kept safe in
 * a browser that anyone in the house can open.
 *
 * So: an account. One row, one scrypt hash, one signed cookie. There is no
 * session table — the cookie carries the customer id and an expiry and is signed
 * with the server's secret, the same shape as the admin's session and for the
 * same reason: this is a school shop, not a bank, and a session table is one
 * more thing to clean up.
 *
 * What is deliberately *not* here: email verification, password reset by email,
 * "remember me", OAuth. Each is a real feature with a real failure mode, and the
 * office can reset a password by hand. Adding them silently would be pretending
 * the shop has a support desk it does not have.
 */

const COOKIE = "thomian_customer";
const MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // a term's worth of shopping

const scrypt = promisify(scryptCallback) as (
  password: string,
  salt: Buffer,
  keylen: number
) => Promise<Buffer>;

/** Same cost a 2020s machine handles in about 60 ms. Bump the N when it does not. */
const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;

/**
 * A password hash that carries its own parameters.
 *
 * `scrypt$16384$8$1$<salt>$<hash>`. Storing the parameters with the hash is what
 * lets them be raised later: old rows keep verifying at their old cost, and the
 * only thing that changes on the next sign-in is the cost of the new hashes.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password.normalize("NFKC"), salt, KEY_LENGTH);
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("base64url")}$${key.toString(
    "base64url"
  )}`;
}

/** Constant-time, and false — never an exception — for anything malformed. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  try {
    const [algo, , , , saltText, hashText] = stored.split("$");
    if (algo !== "scrypt" || !saltText || !hashText) return false;
    const expected = Buffer.from(hashText, "base64url");
    const actual = await scrypt(password.normalize("NFKC"), Buffer.from(saltText, "base64url"), expected.length);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

/**
 * A hash to check against when no account exists.
 *
 * Without it, "no such email" answers in a millisecond and "wrong password"
 * answers in sixty, which is a free account-enumeration oracle for anybody who
 * can post to the form. Computed once per process.
 */
let decoyHash: Promise<string> | undefined;
function decoy(): Promise<string> {
  decoyHash ??= hashPassword(randomBytes(24).toString("hex"));
  return decoyHash;
}

/* ------------------------------------------------------------------ *
 *  The cookie
 * ------------------------------------------------------------------ */

function secret(): string {
  return (
    process.env.CUSTOMER_SECRET ??
    process.env.TICKET_SECRET ??
    process.env.ADMIN_SECRET ??
    "dev-only-customer-secret-change-me"
  );
}

function sign(payload: string): string {
  return createHmac("sha256", secret()).update(`customer:${payload}`).digest("base64url");
}

function same(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) {
    timingSafeEqual(ab, ab);
    return false;
  }
  return timingSafeEqual(ab, bb);
}

export async function startCustomerSession(id: string): Promise<void> {
  const expires = Date.now() + MAX_AGE_SECONDS * 1000;
  const payload = `${id}.${expires}`;
  const store = await cookies();
  store.set(COOKIE, `${payload}.${sign(payload)}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE_SECONDS,
  });
}

export async function endCustomerSession(): Promise<void> {
  const store = await cookies();
  store.delete(COOKIE);
}

/** The customer id the request is carrying, or "" when it carries none. */
export async function customerIdFromCookie(): Promise<string> {
  const store = await cookies();
  const raw = store.get(COOKIE)?.value;
  if (!raw) return "";
  const lastDot = raw.lastIndexOf(".");
  if (lastDot < 0) return "";
  const payload = raw.slice(0, lastDot);
  const signature = raw.slice(lastDot + 1);
  if (!same(signature, sign(payload))) return "";
  const [id, expiry] = payload.split(".");
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return "";
  const expires = Number(expiry);
  if (!Number.isFinite(expires) || expires <= Date.now()) return "";
  return id;
}

/* ------------------------------------------------------------------ *
 *  Reading a customer
 * ------------------------------------------------------------------ */

type CustomerRow = {
  id: string;
  email: string;
  name: string;
  phone: string;
  password_hash?: string;
  address_line: string;
  city: string;
  district: string;
  postal: string;
  created_at: string;
};

const COLUMNS = `id, email, name, phone, address_line, city, district, postal, created_at`;

function toCustomer(r: CustomerRow): Customer {
  return {
    id: r.id,
    email: r.email,
    name: r.name,
    phone: r.phone,
    addressLine: r.address_line,
    city: r.city,
    district: r.district,
    postal: r.postal,
    createdAt: r.created_at,
  };
}

export function identityOf(customer: Customer): CustomerIdentity {
  return {
    name: customer.name,
    email: customer.email,
    phone: customer.phone,
    addressLine: customer.addressLine,
    city: customer.city,
    district: customer.district,
    postal: customer.postal,
  };
}

/**
 * The signed-in customer, read once per request.
 *
 * `cache()` matters here: the layout asks for the account to draw the navbar, the
 * checkout page asks to prefill three fields, and the order page asks to decide
 * whether the reader owns the order. Without it that is four cookie parses and
 * four round trips for one page.
 */
export const currentCustomer = cache(async (): Promise<Customer | null> => {
  if (databaseDown()) return null;
  const id = await customerIdFromCookie();
  if (!id) return null;
  try {
    const rows = await query<CustomerRow>(`select ${COLUMNS} from customers where id = $1`, [id]);
    return rows[0] ? toCustomer(rows[0]) : null;
  } catch {
    // A database that is one migration behind must not take the storefront down;
    // the visitor simply sees the signed-out shop.
    return null;
  }
});

export async function getCustomerById(id: string): Promise<Customer | null> {
  if (databaseDown()) return null;
  const rows = await query<CustomerRow>(`select ${COLUMNS} from customers where id = $1`, [id]);
  return rows[0] ? toCustomer(rows[0]) : null;
}

/* ------------------------------------------------------------------ *
 *  Signing up, signing in
 * ------------------------------------------------------------------ */

export type SignUpResult =
  | { ok: true; customer: Customer }
  | { ok: false; error: string };

export async function createCustomer(input: unknown): Promise<SignUpResult> {
  const parsed = signUpSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Please check the form." };
  }
  const { name, phone, password } = parsed.data;
  const email = normaliseEmail(parsed.data.email);

  try {
    const existing = await query<{ id: string }>(
      "select id from customers where lower(email) = $1",
      [email]
    );
    if (existing.length) {
      return {
        ok: false,
        error: "There is already an account for that email. Sign in instead — your past orders are waiting.",
      };
    }

    const passwordHash = await hashPassword(password);
    const rows = await query<CustomerRow>(
      `insert into customers (email, name, phone, password_hash)
       values ($1, $2, $3, $4)
       returning ${COLUMNS}`,
      [email, name, phone, passwordHash]
    );
    const customer = toCustomer(rows[0]);

    /*
      The history an account inherits.

      A parent who bought a blazer in January and signs up in June has the
      receipt in their inbox and no reason to expect the shop to have forgotten
      it. Orders and ticket sales placed with this address before there were
      accounts are attached now, once, and never stolen from another account —
      the `customer_id is null` guard means a second account on the same email
      cannot re-claim them.
    */
    await query(
      "update orders set customer_id = $1 where customer_id is null and lower(email) = $2",
      [customer.id, email]
    );
    await query(
      "update bookings set customer_id = $1 where customer_id is null and lower(email) = $2",
      [customer.id, email]
    );

    return { ok: true, customer };
  } catch (err) {
    const message = errorMessage(err);
    if (/customers_email_key|duplicate key/i.test(message)) {
      return { ok: false, error: "There is already an account for that email. Sign in instead." };
    }
    console.error("[customers] sign-up failed:", message);
    return { ok: false, error: "The account could not be created just now. Please try again." };
  }
}

export type SignInResult = { ok: true; customer: Customer } | { ok: false; error: string };

export async function signIn(input: unknown): Promise<SignInResult> {
  const parsed = signInSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: "Enter your email and password." };
  }
  const email = normaliseEmail(parsed.data.email);
  try {
    const rows = await query<CustomerRow>(
      `select ${COLUMNS}, password_hash from customers where lower(email) = $1`,
      [email]
    );
    const row = rows[0];
    if (!row) {
      await verifyPassword(parsed.data.password, await decoy());
      return { ok: false, error: "That email and password do not match an account." };
    }
    const good = await verifyPassword(parsed.data.password, row.password_hash ?? "");
    if (!good) return { ok: false, error: "That email and password do not match an account." };
    return { ok: true, customer: toCustomer(row) };
  } catch (err) {
    console.error("[customers] sign-in failed:", errorMessage(err));
    return { ok: false, error: "Signing in is not possible just now. Please try again." };
  }
}

/* ------------------------------------------------------------------ *
 *  The profile
 * ------------------------------------------------------------------ */

export type UpdateResult = { ok: true } | { ok: false; error: string };

export async function updateProfile(id: string, input: unknown): Promise<UpdateResult> {
  const parsed = profileSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Please check the form." };
  }
  const p: ProfileInput = parsed.data;
  try {
    await query(
      `update customers
          set name = $2, phone = $3, address_line = $4, city = $5, district = $6,
              postal = $7, updated_at = now()
        where id = $1`,
      [id, p.name, p.phone ?? "", p.addressLine ?? "", p.city ?? "", p.district ?? "", p.postal ?? ""]
    );
    return { ok: true };
  } catch (err) {
    console.error("[customers] profile update failed:", errorMessage(err));
    return { ok: false, error: "Your details could not be saved." };
  }
}

export async function changePassword(
  id: string,
  input: { current: string; next: string }
): Promise<UpdateResult> {
  if ((input.next ?? "").length < 8) {
    return { ok: false, error: "Use at least 8 characters for the new password." };
  }
  try {
    const rows = await query<{ password_hash: string }>(
      "select password_hash from customers where id = $1",
      [id]
    );
    const row = rows[0];
    if (!row) return { ok: false, error: "That account no longer exists." };
    if (!(await verifyPassword(input.current, row.password_hash))) {
      return { ok: false, error: "The current password is not right." };
    }
    await query("update customers set password_hash = $2, updated_at = now() where id = $1", [
      id,
      await hashPassword(input.next),
    ]);
    return { ok: true };
  } catch (err) {
    console.error("[customers] password change failed:", errorMessage(err));
    return { ok: false, error: "The password could not be changed." };
  }
}

/* ------------------------------------------------------------------ *
 *  Favourites
 * ------------------------------------------------------------------ */

export type FavouriteProduct = {
  slug: string;
  name: string;
  price: number;
  image: string;
  category: string;
  active: boolean;
};

export async function favouriteSlugs(customerId: string): Promise<string[]> {
  if (!customerId || databaseDown()) return [];
  try {
    const rows = await query<{ slug: string }>(
      "select slug from customer_favourites where customer_id = $1 order by created_at desc",
      [customerId]
    );
    return rows.map((r) => r.slug);
  } catch {
    return [];
  }
}

export async function favouriteProducts(customerId: string): Promise<FavouriteProduct[]> {
  if (!customerId || databaseDown()) return [];
  try {
    const rows = await query<{
      slug: string;
      name: string;
      price: number;
      image: string;
      category: string;
      active: boolean;
    }>(
      `select p.slug, p.name, p.price, p.image, p.category, p.active
         from customer_favourites f
         join products p on p.slug = f.slug
        where f.customer_id = $1
        order by f.created_at desc`,
      [customerId]
    );
    return rows.map((r) => ({ ...r, price: Number(r.price) }));
  } catch {
    return [];
  }
}

/** Adds or takes away, and says which it did. */
export async function toggleFavourite(
  customerId: string,
  slug: string
): Promise<{ saved: boolean }> {
  const clean = (slug ?? "").trim();
  if (!clean) throw new Error("Which product?");
  return transaction(async (c) => {
    const { rows: exists } = await c.query<{ slug: string }>(
      "select slug from products where slug = $1 and active",
      [clean]
    );
    if (!exists.length) throw new Error("That product is not on the shelf.");
    const { rows: already } = await c.query<{ slug: string }>(
      "select slug from customer_favourites where customer_id = $1 and slug = $2",
      [customerId, clean]
    );
    if (already.length) {
      await c.query("delete from customer_favourites where customer_id = $1 and slug = $2", [
        customerId,
        clean,
      ]);
      return { saved: false };
    }
    await c.query("insert into customer_favourites (customer_id, slug) values ($1, $2)", [
      customerId,
      clean,
    ]);
    return { saved: true };
  });
}

/* ------------------------------------------------------------------ *
 *  Ticket sales that belong to this account
 * ------------------------------------------------------------------ */

export type CustomerBooking = {
  reference: string;
  event: string;
  eventTitle: string;
  eventDate: string;
  venue: string;
  city: string;
  image: string;
  name: string;
  total: number;
  status: string;
  createdAt: string;
  seats: number;
  tiers: { id: string; name: string; price: number; qty: number }[];
  /** Every ticket's opaque token, in seat order — one page per person. */
  tokens: string[];
  codes: string[];
  admitted: number;
};

/** Every confirmed sale made with this account, newest first. */
export async function customerBookings(customer: Customer): Promise<CustomerBooking[]> {
  if (databaseDown()) return [];
  try {
    const rows = await query<{
      id: string;
      reference: string;
      event: string;
      name: string;
      total: number;
      status: string;
      created_at: string;
      event_title: string;
      starts_at: string;
      venue: string;
      city: string;
      image: string;
    }>(
      `select b.id, b.reference, b.event, b.name, b.total, b.status, b.created_at,
              e.title as event_title, e.starts_at, e.venue, e.city, e.image
         from bookings b
         join events e on e.slug = b.event
        where b.customer_id = $1 or lower(b.email) = lower($2)
        order by b.created_at desc
        limit 100`,
      [customer.id, customer.email]
    );
    if (!rows.length) return [];

    const ids = rows.map((r) => r.id);
    const items = await query<{ booking: string; tier: string; qty: number; name: string; price: number }>(
      `select bi.booking, bi.tier, bi.qty, tt.name, tt.price
         from booking_items bi
         join ticket_tiers tt on tt.id = bi.tier
        where bi.booking = any($1)
        order by tt.position, tt.name`,
      [ids]
    );
    const tickets = await query<{
      booking: string;
      token: string;
      code: string;
      seq: number;
      admitted_at: string | null;
    }>(
      `select booking, token, code, seq, admitted_at
         from booking_tickets where booking = any($1) order by seq`,
      [ids]
    );

    return rows.map((r) => {
      const tiers = items
        .filter((i) => i.booking === r.id)
        .map((i) => ({ id: i.tier, name: i.name, price: Number(i.price), qty: Number(i.qty) }));
      const mine = tickets.filter((t) => t.booking === r.id);
      return {
        reference: r.reference,
        event: r.event,
        eventTitle: r.event_title,
        eventDate: r.starts_at,
        venue: r.venue,
        city: r.city,
        image: r.image,
        name: r.name,
        total: Number(r.total),
        status: r.status,
        createdAt: r.created_at,
        seats: mine.length || tiers.reduce((n, t) => n + t.qty, 0),
        tiers,
        tokens: mine.map((t) => t.token).filter(Boolean),
        codes: mine.map((t) => t.code).filter(Boolean),
        admitted: mine.filter((t) => t.admitted_at).length,
      };
    });
  } catch (err) {
    console.error("[customers] bookings failed:", errorMessage(err));
    return [];
  }
}
