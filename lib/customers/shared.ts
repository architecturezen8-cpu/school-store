/**
 * The parts of an account a browser is allowed to know.
 *
 * Same rule as `lib/orders/shared.ts`: no database import, ever. The sign-in
 * form is a client component and the account menu is a client component, and the
 * moment either of them imports `lib/customers.ts` the bundler drags `pg`, `pg`'s
 * ESM dance and `next/headers` into the browser bundle. Vocabulary, validation
 * and formatting live here; queries and cookies live next door.
 */

import { z } from "zod";

export type Customer = {
  id: string;
  email: string;
  name: string;
  phone: string;
  addressLine: string;
  city: string;
  district: string;
  postal: string;
  createdAt: string;
};

/** What the navbar, the checkout and the ticket form are told about a buyer. */
export type CustomerIdentity = {
  name: string;
  email: string;
  phone: string;
  addressLine: string;
  city: string;
  district: string;
  postal: string;
};

export const PASSWORD_MIN = 8;

/** Emails are the account key, so they are compared — never *stored* — verbatim. */
export function normaliseEmail(raw: string): string {
  return (raw ?? "").trim().toLowerCase();
}

/** "Nimal Perera" → "Nimal". What the account header and emails say hello with. */
export function firstName(name: string): string {
  return (name ?? "").trim().split(/\s+/)[0] ?? "";
}

/** `nimal@example.lk` → `n••••@example.lk`, for "signed in as" lines. */
export function maskEmail(email: string): string {
  const [user, domain] = (email ?? "").split("@");
  if (!domain) return email ?? "";
  const head = user.slice(0, 1);
  return `${head}${"•".repeat(Math.max(3, Math.min(6, user.length - 1)))}@${domain}`;
}

/** The form's own count, before zod sees it. */
export function passwordProblem(password: string): string | null {
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (/^\d+$/.test(password)) return "Use letters as well as numbers.";
  return null;
}

const email = z.string().trim().email("That does not look like an email address.").max(200);

export const signUpSchema = z
  .object({
    name: z.string().trim().min(2, "Please enter your full name.").max(120),
    email,
    phone: z.string().trim().min(7, "Please enter a phone number.").max(40),
    password: z.string().min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`).max(200),
    confirm: z.string().optional().default(""),
  })
  .refine((v) => !v.confirm || v.confirm === v.password, {
    path: ["confirm"],
    message: "The two passwords do not match.",
  });

export type SignUpInput = z.infer<typeof signUpSchema>;

export const signInSchema = z.object({
  email,
  password: z.string().min(1, "Enter your password.").max(200),
});

export type SignInInput = z.infer<typeof signInSchema>;

export const profileSchema = z.object({
  name: z.string().trim().min(2, "Please enter your full name.").max(120),
  phone: z.string().trim().max(40).optional().default(""),
  addressLine: z.string().trim().max(200).optional().default(""),
  city: z.string().trim().max(80).optional().default(""),
  district: z.string().trim().max(60).optional().default(""),
  postal: z.string().trim().max(20).optional().default(""),
});

export type ProfileInput = z.infer<typeof profileSchema>;

export const passwordChangeSchema = z.object({
  current: z.string().min(1, "Enter your current password.").max(200),
  next: z.string().min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`).max(200),
});

export type PasswordChangeInput = z.infer<typeof passwordChangeSchema>;

/** The four parts of the account, in the order the page shows them. */
export const ACCOUNT_TABS = ["orders", "tickets", "favourites", "profile"] as const;
export type AccountTab = (typeof ACCOUNT_TABS)[number];

export function isAccountTab(value: string | undefined): value is AccountTab {
  return Boolean(value && (ACCOUNT_TABS as readonly string[]).includes(value));
}

export const TAB_LABEL: Record<AccountTab, string> = {
  orders: "My orders",
  tickets: "My tickets",
  favourites: "Favourites",
  profile: "My details",
};

/** A status as a colour pair, shared by the account page and the order cards. */
export const STATUS_TONE: Record<string, "gold" | "green" | "blue" | "red" | "grey"> = {
  pending: "gold",
  paid: "blue",
  packed: "blue",
  ready: "green",
  shipped: "blue",
  delivered: "green",
  collected: "green",
  cancelled: "red",
};

/**
 * Why a visitor is being asked to sign in, in the shop's own words.
 *
 * One map, because the same reason is shown on the sign-in page and in the
 * tracking dialog, and two copies of "orders live in your account" is how the
 * shop ends up saying it two slightly different ways.
 */
export const REASON_NOTE: Record<string, string> = {
  buy: "The shop keeps your orders, tickets and favourites in your account, so a purchase needs a sign-in first.",
  tickets: "Tickets are issued to your account — that is how they reach your phone and how the gate can check them.",
  favourite: "Favourites are saved to your account, not to this browser.",
  track: "Orders are tracked from your account. Sign in and the shop will show you every one of them.",
  account: "Sign in to see your orders, tickets and saved items.",
};
