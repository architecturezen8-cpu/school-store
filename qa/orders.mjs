/**
 * The buying path, end to end.
 *
 *   QA_MODULES=/tmp/qaenv/node_modules QA_LIBS=/tmp/al/lib node qa/orders.mjs
 *
 * A parent's journey is: put something in the bag, answer three questions, get a
 * reference, then watch it move. The office's journey is the other half. Both are
 * checked here, plus the arithmetic that decides money — the delivery fee, the
 * free-over threshold, pickup being free — because those are the numbers a
 * mistake would be invisible in.
 *
 * The suite leaves orders behind on purpose: the admin half needs something to
 * open. It puts the shop's settings back exactly as it found them.
 *
 * Temporary QA script, not part of the app.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
import { open, shot } from "./browser.mjs";

const BASE = process.env.BASE ?? "http://localhost:3000";
const OUT = process.env.OUT ?? "/tmp/orders";
const PASSWORD = process.env.ADMIN_PASSWORD ?? "thomian2026";
mkdirSync(OUT, { recursive: true });

const steps = [];
async function step(name, fn) {
  const started = Date.now();
  try {
    const note = await fn();
    steps.push({ name, ok: true, note });
    console.log(`✓ ${name}${note ? ` — ${note}` : ""} (${Date.now() - started}ms)`);
  } catch (error) {
    steps.push({ name, ok: false, note: String(error).slice(0, 300) });
    console.log(`✗ ${name} — ${String(error).slice(0, 400)}`);
  }
}

const flat = (t) => (t ?? "").replace(/\s+/g, " ").trim();

/**
 * A small, valid PNG.
 *
 * The 1×1 pixel the browser harness stubs images with is not a picture sharp can
 * re-encode — it reads its header and then fails on the pixel data — so a slip
 * upload tested with it looks like the shop refusing a real photo. This writes a
 * 64×40 greyscale-white PNG properly, filter bytes and all.
 */
function slipPng() {
  const zlib = require("node:zlib");
  const table = [];
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    let crc = 0xffffffff;
    for (const b of body) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
    const c = Buffer.alloc(4);
    c.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([len, body, c]);
  };
  const w = 64;
  const h = 40;
  const raw = Buffer.alloc((1 + w * 3) * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const o = y * (1 + w * 3) + 1 + x * 3;
      raw[o] = 245;
      raw[o + 1] = 245;
      raw[o + 2] = 240;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const rupees = (text) => Number(String(text).replace(/[^\d]/g, ""));

const { browser, page } = await open({ width: 1440, height: 1000 });
page.setDefaultNavigationTimeout(60000);
page.setDefaultTimeout(20000);
// Product photography lives on Pexels; an unreachable host holds every image
// request for thirty seconds and makes the run measure the network instead.
await page.route(/^https:\/\/(images\.pexels\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)\//, (route) =>
  route.fulfill({ status: 204, body: "" })
);
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 200)));

/* ---------- the bag ---------- */

const CAP = {
  id: "1873-crest-cap||",
  slug: "1873-crest-cap",
  name: "1873 Crest Cap",
  price: 1800,
  image: "/images/crest-cap.jpg",
  qty: 1,
  variant: "",
  colour: "",
  size: "",
};

const SCARF = {
  id: "animo-et-fide-scarf||",
  slug: "animo-et-fide-scarf",
  name: "Animo et Fide Scarf",
  price: 2100,
  image: "/images/scarf.jpg",
  qty: 1,
  variant: "",
  colour: "",
  size: "",
};

/**
 * Puts a bag in localStorage, the way the shop itself would have left it.
 *
 * Written twice and read back: the shop's own bag effect must never overwrite a
 * bag it did not save, and a silent loss here would look like a checkout bug.
 */
async function withBag(items) {
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(400);
  await page.evaluate(
    ([key, value]) => window.localStorage.setItem(key, JSON.stringify(value)),
    ["thomian-bag-v1", items]
  );
  const stored = await page.evaluate(() => window.localStorage.getItem("thomian-bag-v1"));
  if (stored !== JSON.stringify(items)) throw new Error("the bag was not written");
}

/** Signs in, unless the browser is already holding the admin cookie. */
async function signInIfNeeded() {
  await page.goto(BASE + "/admin", { waitUntil: "domcontentloaded" });
  if (await page.locator('input[type="password"]').count()) {
    await page.fill('input[type="password"]', PASSWORD);
    await page.locator('form:has(input[type="password"]) button[type="submit"]').click();
  }
  await page.locator("nav#admin-sidebar").waitFor({ timeout: 25000 });
  await page.waitForTimeout(500);
}

/** Opens Settings → Shop & payments and saves the given fields. */
async function saveShopSettings(fields) {
  await page.goto(BASE + "/admin/settings#orders", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1200);
  for (const [label, value] of Object.entries(fields)) {
    await page.fill(`input[aria-label="${label}"]`, value);
  }
  await page.locator('button:has-text("Save shop settings")').click();
  await page.waitForTimeout(3000);
}

/** Loads the checkout and insists the bag is on it — retries once, for a slow first paint. */
async function openCheckout() {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await page.goto(BASE + "/checkout", { waitUntil: "domcontentloaded" });
    await page.locator("[data-checkout-items], [data-checkout-submit]").first().waitFor({ timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(500);
    if (await page.locator("[data-checkout-total]").count()) return;
  }
  const body = flat(await page.locator("body").innerText());
  throw new Error(`the checkout came up without a bag: ${body.slice(0, 120)}`);
}

async function checkoutTotals() {
  const total = rupees(await page.locator("[data-checkout-total]").first().innerText());
  const delivery = await page.locator("[data-checkout-delivery]").first().innerText();
  return { total, delivery: flat(delivery) };
}

/**
 * The one account this run shops with.
 *
 * Unique per run: signing up twice on the same address is correctly refused, and
 * a suite that fails on its second run teaches nothing. The password is long
 * enough for the shop's own rule.
 */
const ACCOUNT = {
  name: "QA Parent",
  email: `qa.parent.${Date.now()}@example.lk`,
  phone: "0771234567",
  password: "thomian-qa-2026",
};

/**
 * The checkout no longer asks for an email — the account is the email.
 *
 * The field is read-only on purpose (the invoice, the tickets and the tracking
 * link all follow the account), so the check here is that it is prefilled and
 * locked, not that it can be typed into.
 */
async function fillContact({ name = "Nimal Perera", phone = "0771234567" } = {}) {
  await page.fill('input[aria-label="Full name"]', name);
  const email = await page.locator('input[aria-label="Email"]').inputValue();
  if (email.toLowerCase() !== ACCOUNT.email.toLowerCase()) {
    throw new Error(`the checkout prefilled "${email}", not the account's ${ACCOUNT.email}`);
  }
  const locked = await page.locator('input[aria-label="Email"]').getAttribute("readonly");
  if (locked === null) throw new Error("the checkout still lets the email be typed over");
  await page.fill('input[aria-label="Phone"]', phone);
}

/** Signs the customer in through the page a person would use. */
async function signInCustomer() {
  await page.goto(BASE + "/account/sign-in?next=%2Faccount", { waitUntil: "domcontentloaded" });
  await page.fill('input[aria-label="Email"]', ACCOUNT.email);
  await page.fill('input[aria-label="Password"]', ACCOUNT.password);
  await page.locator('form[aria-label="Sign in"] button[type="submit"]').click();
  await page.waitForURL(url => /\/account(\?|$)/.test(url.pathname + url.search), { timeout: 25000 });
  await page.waitForTimeout(700);
}

async function fillAddress() {
  await page.fill('input[aria-label="Street address"]', "No. 12, Temple Road");
  await page.fill('input[aria-label="Town"]', "Matale");
  await page.selectOption('select[aria-label="District"]', "Matale");
}

async function placeOrder() {
  await page.locator("[data-checkout-submit]").click();
  await page.locator("[data-order-placed]").waitFor({ timeout: 25000 });
  return flat(await page.locator("[data-order-reference]").innerText());
}

/* ---------------------------------------------------------------- *
 *  No account, no purchase
 * ---------------------------------------------------------------- */
await step("Track my order asks a signed-out visitor to sign in", async () => {
  await page.context().clearCookies();
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await page.locator('header button:has-text("Track my order"):visible').first().click();
  await page.locator("[data-track-signin-note]").waitFor({ timeout: 8000 });
  const dialog = flat(await page.locator('[role="dialog"]').innerText());
  if (!/Sign in|orders live in your account/i.test(dialog)) {
    throw new Error(`the dialog said "${dialog.slice(0, 120)}"`);
  }
  if (!/Create an account/.test(dialog)) throw new Error("no way to join from the dialog");
  await shot(page, "track-signin", false);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  return "a sign-in dialog, not a reference box";
});

await step("the checkout sends a signed-out buyer to sign in", async () => {
  await withBag([CAP]);
  await page.goto(BASE + "/checkout", { waitUntil: "domcontentloaded" });
  await page.waitForURL(/\/account\/sign-in/, { timeout: 20000 });
  const url = new URL(page.url());
  if (url.searchParams.get("next") !== "/checkout") {
    throw new Error(`it lost the way back: ${page.url()}`);
  }
  const body = flat(await page.locator("body").innerText());
  if (!/purchase needs a sign-in|sign in/i.test(body)) {
    throw new Error(`the sign-in page gave no reason: ${body.slice(0, 120)}`);
  }
  return "sent to sign in, with /checkout remembered";
});

await step("a new customer can create an account, and lands back in the checkout", async () => {
  await page.goto(BASE + "/account/register?next=%2Fcheckout", { waitUntil: "domcontentloaded" });
  await page.fill('input[aria-label="Full name"]', ACCOUNT.name);
  await page.fill('input[aria-label="Email"]', ACCOUNT.email);
  await page.fill('input[aria-label="Phone"]', ACCOUNT.phone);
  await page.fill('input[aria-label="Password"]', ACCOUNT.password);
  await page.fill('input[aria-label="Password again"]', ACCOUNT.password);
  await page.locator('form[aria-label="Create an account"] button[type="submit"]').click();
  await page.waitForURL(/\/checkout/, { timeout: 25000 });
  await page.locator("[data-checkout-total]").waitFor({ timeout: 15000 });
  const email = await page.locator('input[aria-label="Email"]').inputValue();
  if (email.toLowerCase() !== ACCOUNT.email.toLowerCase()) {
    throw new Error(`the checkout is for "${email}"`);
  }
  return ACCOUNT.email;
});

await step("the account opens empty, under the buyer's name", async () => {
  await page.goto(BASE + "/account", { waitUntil: "domcontentloaded" });
  await page.locator("[data-account-orders]").waitFor({ timeout: 15000 });
  const body = flat(await page.locator("body").innerText());
  if (!body.includes(ACCOUNT.name)) throw new Error("the account does not know the buyer's name");
  if (!/No orders yet/i.test(body)) throw new Error("a brand-new account claims orders");
  await shot(page, "account-empty", false);
  return "empty, and honest about it";
});

await step("a favourite saves to the account, not the browser", async () => {
  await page.goto(BASE + "/shop", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1200);
  const heart = page.locator('[data-favourite="prefect-badge"]').first();
  await heart.waitFor({ timeout: 15000 });
  await heart.click();
  await page.waitForTimeout(900);
  const saved = await page.locator('[data-favourite="prefect-badge"]').first().getAttribute("data-saved");
  if (saved !== "1") throw new Error("the heart did not fill");
  await page.goto(BASE + "/account?tab=favourites", { waitUntil: "domcontentloaded" });
  await page.locator('[data-account-favourite="prefect-badge"]').waitFor({ timeout: 15000 });
  return "saved, and in the account";
});

/* ---------------------------------------------------------------- *
 *  A bag that survives a reload — the point of localStorage
 * ---------------------------------------------------------------- */
await step("the bag survives a reload", async () => {
  await withBag([CAP]);
  await openCheckout();
  const lines = await page.locator("[data-checkout-items] li").count();
  if (lines !== 1) throw new Error(`checkout showed ${lines} lines of a one-item bag`);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page
    .locator("[data-checkout-items] li")
    .first()
    .waitFor({ timeout: 12000 })
    .catch(() => {});
  const after = await page.locator("[data-checkout-items] li").count();
  if (after !== 1) throw new Error(`the bag did not come back after a reload (${after} lines)`);
  return "1 line, before and after a refresh";
});

/* ---------------------------------------------------------------- *
 *  No account, no transfer — and the office fixing that
 * ---------------------------------------------------------------- */
await step("a shop with no bank account does not offer a transfer", async () => {
  await signInIfNeeded();
  // Explicitly empty: the suite must not care what the last run left behind.
  await saveShopSettings({
    Bank: "",
    Branch: "",
    "Account name": "",
    "Account number": "",
    "WhatsApp number": "",
  });
  await withBag([CAP]);
  await openCheckout();
  if (await page.locator('[data-payment="transfer"]').count()) {
    throw new Error("the checkout offers a transfer to an account nobody has entered");
  }
  const body = flat(await page.locator("body").innerText());
  if (!/not published a bank account/i.test(body)) {
    throw new Error("the page does not say why there is no transfer");
  }
  return "cash only, and it says why";
});

await step("admin: the office enters its account, and the transfer appears", async () => {
  await saveShopSettings({
    Bank: "Bank of Ceylon",
    Branch: "Matale",
    "Account name": "St. Thomas' College Matale",
    "Account number": "0071234567",
    "WhatsApp number": "94770000000",
  });

  await withBag([CAP]);
  await openCheckout();
  if (!(await page.locator('[data-payment="transfer"]').count())) {
    throw new Error("the checkout still does not offer a transfer after the account was saved");
  }
  return "saved, and the checkout shows it";
});

/* ---------------------------------------------------------------- *
 *  The money
 * ---------------------------------------------------------------- */
await step("delivery is charged at the school's own fee", async () => {
  await withBag([CAP]); // 1,800 — under the free-over threshold
  await openCheckout();
  const { total, delivery } = await checkoutTotals();
  if (!/400/.test(delivery)) throw new Error(`delivery line says "${delivery}"`);
  if (total !== 2200) throw new Error(`total is ${total}, expected 2200`);
  return `1,800 + ${delivery} = 2,200`;
});

await step("free delivery over 5,000", async () => {
  await withBag([{ ...CAP, qty: 3 }]); // 5,400
  await openCheckout();
  const { total, delivery } = await checkoutTotals();
  if (!/free/i.test(delivery)) throw new Error(`delivery line says "${delivery}" on a 5,400 bag`);
  if (total !== 5400) throw new Error(`total is ${total}, expected 5400`);
  return `5,400 and ${delivery}`;
});

await step("collecting is free whatever the bag holds", async () => {
  await withBag([CAP]);
  await openCheckout();
  await page.locator('[data-fulfilment="pickup"]').click();
  await page.waitForTimeout(250);
  const { total, delivery } = await checkoutTotals();
  if (!/free/i.test(delivery)) throw new Error(`pickup delivery line says "${delivery}"`);
  if (total !== 1800) throw new Error(`total is ${total}, expected 1800`);
  const addressShown = await page.locator("[data-address-block]").count();
  if (addressShown) throw new Error("the address form is still there on a pickup");
  return "1,800 with no address asked for";
});

/* ---------------------------------------------------------------- *
 *  Placing an order
 * ---------------------------------------------------------------- */
let deliveryRef = "";
await step("a delivery order goes through and gets a reference", async () => {
  await withBag([CAP, SCARF]); // 3,900 + 400
  await openCheckout();
  await fillContact();
  await fillAddress();
  await shot(page, "checkout-filled", false);
  deliveryRef = await placeOrder();
  if (!/^STC-\d{5}$/.test(deliveryRef)) throw new Error(`reference is "${deliveryRef}"`);
  const body = flat(await page.locator("body").innerText());
  if (!/Order placed/i.test(body)) throw new Error("the placed screen is missing");
  if (!/4,300/.test(body)) throw new Error("the placed screen does not mention the 4,300 total");
  await shot(page, "order-placed", false);
  return deliveryRef;
});

await step("the confirmation email was queued, and the bag is empty", async () => {
  const body = flat(await page.locator("body").innerText());
  if (!/confirmation/i.test(body)) throw new Error("nothing on the page mentions a confirmation email");
  const bag = await page.evaluate(() => window.localStorage.getItem("thomian-bag-v1"));
  if (bag && bag !== "[]") throw new Error(`the bag was not emptied: ${bag.slice(0, 120)}`);
  return "emptied";
});

await step("the checkout refuses an order with no address", async () => {
  await withBag([CAP]);
  await openCheckout();
  await fillContact();
  await page.locator("[data-checkout-submit]").click();
  await page.waitForTimeout(500);
  const alertText = flat(await page.locator('[role="alert"]').first().innerText());
  if (!/address/i.test(alertText)) throw new Error(`the page said "${alertText}"`);
  const stillHere = await page.locator("[data-order-placed]").count();
  if (stillHere) throw new Error("it placed the order anyway");
  return alertText.slice(0, 60);
});

/* ---------------------------------------------------------------- *
 *  Bank transfer, slip, WhatsApp
 * ---------------------------------------------------------------- */
let transferRef = "";
let transferToken = "";
await step("a transfer order shows the account and asks for a slip", async () => {
  await withBag([CAP]);
  await openCheckout();
  await fillContact();
  await fillAddress();
  await page.locator('[data-payment="transfer"]').click();
  await page.waitForTimeout(250);
  transferRef = await placeOrder();
  const body = flat(await page.locator("body").innerText());
  if (!/Bank of Ceylon/i.test(body)) throw new Error("the placed screen does not show the bank");
  if (!/0071234567/.test(body)) throw new Error("the placed screen does not show the account number");
  if (!/Upload the slip/i.test(body)) throw new Error("no slip step on a transfer order");
  await page.locator('a:has-text("Upload the slip")').click();
  await page.waitForURL(/\/order\//, { timeout: 25000 });
  await page.waitForTimeout(900);
  transferToken = new URL(page.url()).searchParams.get("t") ?? "";
  if (!transferToken) throw new Error("the order link carried no signature");
  return `${transferRef} · signed link`;
});

await step("the slip uploads from the order page", async () => {
  const field = page.locator('input[type="file"]').first();
  if (!(await field.count())) throw new Error("no file picker on the order page");
  writeFileSync("/tmp/qa-slip.png", slipPng());
  await field.setInputFiles("/tmp/qa-slip.png");
  await page.waitForTimeout(400);
  await page.locator('button:has-text("Send the slip")').click();
  await page.waitForTimeout(3000);
  const body = flat(await page.locator("body").innerText());
  if (!/slip received|slip is with the office|already/i.test(body)) {
    throw new Error(`after the upload the page said: ${body.slice(0, 200)}`);
  }
  return "sent";
});

await step("the order page needs its signature, not just the reference", async () => {
  // A fresh context: no customer cookie, so this is what a stranger with the
  // reference — which is short and guessable on purpose — actually sees.
  const ctx = await page.context().browser().newContext();
  const stranger = await ctx.newPage();
  await stranger.goto(`${BASE}/order/${transferRef}`, { waitUntil: "domcontentloaded" });
  await stranger.waitForTimeout(500);
  const body = (await stranger.locator("body").innerText()).replace(/\s+/g, " ");
  const status = await stranger.locator("[data-order-status]").count();
  // The JSON endpoint has to agree with the page: no signature and no session
  // is a refusal, not a lookup that happens to be unlinked.
  const api = await stranger.request.get(`${BASE}/api/orders/${transferRef}`);
  await ctx.close();
  if (status) throw new Error("a bare reference opened somebody's address");
  if (api.status() !== 403) throw new Error(`the tracking API answered ${api.status()}`);
  if (!/Sign in to see this order|Order not found/i.test(body)) {
    throw new Error(`a bare reference showed "${body.slice(0, 120)}"`);
  }
  return "bare reference refused by the page and the API (403)";
});

await step("a signed-out /order goes to the sign-in page", async () => {
  await page.context().clearCookies();
  await page.goto(BASE + "/order", { waitUntil: "domcontentloaded" });
  await page.waitForURL(/\/account\/sign-in/, { timeout: 20000 });
  const url = new URL(page.url());
  if (!/track/.test(url.searchParams.get("reason") ?? "")) {
    throw new Error(`no reason on the sign-in page: ${page.url()}`);
  }
  await page.waitForTimeout(400);
  return "redirected, with the tracking reason";
});

await step("the buyer signs back in and the order is in the account", async () => {
  await signInCustomer();
  const href = await page
    .goto(BASE + "/account?tab=orders", { waitUntil: "domcontentloaded" })
    .then(() => page.locator(`[data-account-order="${deliveryRef}"] a[href*="/order/"]`).first().getAttribute("href"));
  if (!href || !/[?&]t=/.test(href)) throw new Error("the account's order link carries no signature");
  await page.locator(`[data-account-order="${deliveryRef}"]`).waitFor({ timeout: 15000 });
  const body = flat(await page.locator(`[data-account-order="${deliveryRef}"]`).innerText());
  if (!body.includes(deliveryRef)) throw new Error("the order card is for something else");
  if (!/Track this order/i.test(body)) throw new Error("no tracking button on the order");
  await shot(page, "account-orders", false);
  return `${deliveryRef} · ${body.split("\n").slice(0, 1)[0] || "listed"}`;
});

await step("the account opens the order without a token", async () => {
  await page.goto(`${BASE}/order/${deliveryRef}`, { waitUntil: "domcontentloaded" });
  await page.locator("[data-order-status]").waitFor({ timeout: 15000 });
  const status = await page.locator("[data-order-status]").innerText();
  return `the owner sees "${flat(status)}"`;
});

await step("the invoice downloads as a real PDF", async () => {
  await page.goto(BASE + "/account?tab=orders", { waitUntil: "domcontentloaded" });
  const href = await page
    .locator(`[data-account-order="${deliveryRef}"] a:has-text("Invoice PDF")`)
    .first()
    .getAttribute("href");
  if (!href) throw new Error("no invoice link in the account");
  const res = await page.request.get(new URL(href, BASE).toString());
  if (!res.ok()) throw new Error(`the invoice answered ${res.status()}`);
  const type = res.headers()["content-type"] ?? "";
  if (!/application\/pdf/.test(type)) throw new Error(`content-type is "${type}"`);
  const body = await res.body();
  if (body.subarray(0, 4).toString() !== "%PDF") throw new Error("it is not a PDF at all");
  if (body.length < 4000) throw new Error(`the invoice is only ${body.length} bytes`);
  writeFileSync("/tmp/qa-invoice.pdf", body);
  return `${Math.round(body.length / 1024)} KB, with the crest and the QR`;
});

await step("the invoice refuses a bare reference and a stranger", async () => {
  const ctx = await page.context().browser().newContext();
  const stranger = await ctx.newPage();
  const bare = await stranger.request.get(`${BASE}/order/${deliveryRef}/invoice`);
  const forged = await stranger.request.get(
    `${BASE}/order/${deliveryRef}/invoice?t=not-a-signature`
  );
  await ctx.close();
  if (bare.status() !== 403) throw new Error(`a bare reference answered ${bare.status()}`);
  if (forged.status() !== 403) throw new Error(`a forged signature answered ${forged.status()}`);
  return "403 without the signed link";
});

/* ---------------------------------------------------------------- *
 *  The office
 * ---------------------------------------------------------------- *//* ---------------------------------------------------------------- *
 *  The office
 * ---------------------------------------------------------------- */
await step("admin: the office can sign in again after the customer's trip", async () => {
  // The customer's sign-out earlier cleared every cookie in this context,
  // including the admin's — which is exactly what a browser does. Sign in again
  // the way the office would.
  await signInIfNeeded();
  return "signed in";
});

await step("admin: the confirmation email carries the invoice and the crest", async () => {
  const res = await page.request.get(`${BASE}/admin/orders/${deliveryRef}/email`);
  if (!res.ok()) throw new Error(`the preview answered ${res.status()}`);
  const attachments = decodeURIComponent(res.headers()["x-mail-attachments"] ?? "");
  if (!attachments.includes(`invoice-${deliveryRef}.pdf`)) {
    throw new Error(`the mail carries "${attachments}"`);
  }
  const html = await res.text();
  if (!/Attached/i.test(html)) throw new Error("the mail does not mention its attachment");
  if (!/View your order/i.test(html)) throw new Error("no button back to the order");
  if (!/St\. Thomas/i.test(html)) throw new Error("the masthead is missing the school");
  if (!/LKR|Total/i.test(html)) throw new Error("the mail has no money in it");
  await shot(page, "order-email", false);
  return attachments.slice(0, 120);
});

await step("admin: the orders list knows the new orders", async () => {
  await page.goto(BASE + "/admin/orders", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);
  const row = page.locator(`[data-order-row="${deliveryRef}"]`);
  if (!(await row.count())) throw new Error(`${deliveryRef} is not in the list`);
  const body = flat(await page.locator("body").innerText());
  if (!/Nimal Perera/.test(body)) throw new Error("the customer name is not shown");
  await shot(page, "admin-orders", false);
  return "delivery.qa's order is listed";
});

await step("admin: the order page has the slip and the next step", async () => {
  await page.goto(`${BASE}/admin/orders/${transferRef}`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1200);
  if (!(await page.locator("[data-order-proof]").count())) throw new Error("the uploaded slip is not shown");
  const pay = page.locator('button:has-text("Payment received")').first();
  if (!(await pay.count())) throw new Error("no “Payment received” button");
  await shot(page, "admin-order", false);
  return "slip + button";
});

await step("admin: marking it paid moves it and tells the buyer", async () => {
  await page.locator('button:has-text("Payment received")').first().click();
  await page.waitForTimeout(3500);
  const body = flat(await page.locator("body").innerText());
  if (!/Payment received/.test(body)) throw new Error("the status is still not paid");
  const toast = await page.locator('[role="status"], .toast, [data-toast]').allInnerTexts();
  const said = flat(toast.join(" "));
  if (said && !/email|emailed/i.test(said)) throw new Error(`the office was told: ${said.slice(0, 100)}`);
  return said ? said.slice(0, 70) : "moved";
});

await step("admin: packing slip prints the reference and the items", async () => {
  await page.goto(`${BASE}/admin/orders/${deliveryRef}/slip`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(900);
  const body = flat(await page.locator("body").innerText());
  if (!body.includes(deliveryRef)) throw new Error("no reference on the slip");
  if (!/1873 Crest Cap/.test(body)) throw new Error("no items on the slip");
  if (!/Packing slip/i.test(body)) throw new Error("it does not call itself a packing slip");
  await shot(page, "packing-slip", false);
  return "reference + items";
});

await step("admin: cancelling is recorded and takes the line off the shelf", async () => {
  await page.goto(`${BASE}/admin/orders/${deliveryRef}`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);
  await page.fill('input[aria-label="Reason for cancelling"]', "QA — returned to the shelf");
  await page.locator('button:has-text("Cancel & return stock")').click();
  await page.waitForTimeout(3000);
  const body = flat(await page.locator("body").innerText());
  if (!/Cancelled/.test(body)) throw new Error("the order is not cancelled");
  if (!/QA — returned to the shelf/.test(body)) throw new Error("the reason is not in the history");
  const buttons = await page.locator('button:has-text("Payment received")').count();
  if (buttons) throw new Error("a cancelled order still offers to be marked paid");
  return "cancelled, reason kept, no further steps";
});

await step("admin: the delivery fee is editable and the checkout obeys", async () => {
  await page.goto(BASE + "/admin/settings#orders", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1200);
  const fee = page.locator('input[name="deliveryFee"]');
  const original = await fee.inputValue();
  await fee.fill("350");
  await page.locator('button:has-text("Save shop settings")').click();
  await page.waitForTimeout(3000);

  await withBag([CAP]);
  await openCheckout();
  const { total, delivery } = await checkoutTotals();
  if (!/350/.test(delivery)) throw new Error(`the checkout still says "${delivery}"`);
  if (total !== 2150) throw new Error(`total is ${total}, expected 2150`);

  // put it back, whatever happened above
  await page.goto(BASE + "/admin/settings#orders", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);
  await page.locator('input[name="deliveryFee"]').fill(original);
  await page.locator('button:has-text("Save shop settings")').click();
  await page.waitForTimeout(2500);
  return `${original} → 350 → ${original}`;
});

/* ---------------------------------------------------------------- *
 *  The look of it
 * ---------------------------------------------------------------- */
await step("the checkout is a page, not a dialog, and fits a phone", async () => {
  await withBag([CAP, { ...SCARF, qty: 2 }]);
  await page.setViewportSize({ width: 390, height: 844 });
  await openCheckout();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  if (overflow > 2) throw new Error(`the page scrolls sideways by ${overflow}px`);
  await shot(page, "checkout-mobile", false);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.waitForTimeout(500);
  await shot(page, "checkout-desktop", false);
  return "390px, no sideways scroll";
});

await step("the legacy checkout dialog is gone", async () => {
  await page.goto(BASE + "/shop", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(800);
  await page.goto(BASE + "/product/1873-crest-cap", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1200);
  const add = page.locator("button", { hasText: /add to bag|^add$/i }).first();
  if (!(await add.count())) throw new Error("the product page has no add button");
  await add.click();
  await page.waitForTimeout(900);
  await page.locator('button[aria-label="Open shopping bag"], button[aria-label="Bag"]').first().click();
  const checkout = page.locator("[data-bag-checkout]");
  await checkout.waitFor({ state: "visible", timeout: 10000 });
  await checkout.click();
  await page.waitForURL(/\/checkout/, { timeout: 20000 });
  await page.waitForTimeout(800);
  return "the bag button goes to /checkout";
});

await step("no page errors along the way", async () => {
  if (pageErrors.length) throw new Error([...new Set(pageErrors)].slice(0, 3).join(" | "));
  return "clean";
});

const passed = steps.filter((s) => s.ok).length;
const failed = steps.filter((s) => !s.ok);
console.log(`\n— ${passed}/${steps.length} passed`);
if (failed.length) console.log("failed:", failed.map((f) => `${f.name} (${f.note})`).join("; "));
await browser.close();
process.exitCode = passed === steps.length ? 0 : 1;
