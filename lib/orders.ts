import { query, transaction, databaseDown } from "./db";
import { comboKey } from "./stock-core";
import { getOrderSettings } from "./order-settings";
import { errorMessage } from "./errors";
import {
  STATUS_LABEL,
  canMove,
  createOrderSchema,
  deliveryFor,
  looksLikeOrderReference,
  type CreateOrderInput,
  type Fulfilment,
  type Order,
  type OrderEvent,
  type OrderItem,
  type OrderSettings,
  type OrderStatus,
  type PaymentMethod,
} from "./orders/shared";

/* ------------------------------------------------------------------ *
 *  Orders — create, track, move along, cancel, and read for both the
 *  buyer's order page and the office's screen.
 * ------------------------------------------------------------------ */

/**
 * Prices always come from the database, never from the client: the request only
 * says *what* and *how many*. Unknown or inactive slugs reject the whole order.
 * Delivery is decided here too — a browser that says "pickup" gets a free order,
 * a browser that claims "free delivery over 5,000" on a 900 rupee bag does not.
 */
export async function createOrder(
  input: CreateOrderInput,
  options: { customerId?: string } = {}
): Promise<Order> {
  const parsed = createOrderSchema.parse(input);

  if (parsed.fulfilment === "delivery") {
    if (!parsed.addressLine || !parsed.city || !parsed.district) {
      throw new Error("A delivery needs a street address, a town and a district.");
    }
  }

  const settings = await getOrderSettings();
  const slugs = [...new Set(parsed.items.map((i) => i.slug))];

  return transaction(async (c) => {
    const { rows: products } = await c.query<{
      slug: string;
      name: string;
      price: number;
    }>("select slug, name, price from products where slug = any($1) and active", [slugs]);

    const bySlug = new Map(products.map((p) => [p.slug, p]));
    const missing = slugs.filter((s) => !bySlug.has(s));
    if (missing.length) throw new Error(`Unknown product: ${missing.join(", ")}`);

    /**
     * The shelf, locked for the rest of the transaction.
     *
     * Two parents can have the last medium navy shirt in their bags at the same
     * time. Reading the stock without a lock and decrementing it later is how a
     * shop sells the same shirt twice; `for update` makes the second checkout wait
     * and then fail honestly.
     */
    const { rows: shelves } = await c.query<{
      slug: string;
      colour: string;
      size: string;
      qty: number;
    }>(
      // `order by` is not cosmetic: two carts holding the same two shirts in a
      // different order otherwise lock the rows in a different order and
      // deadlock. One agreed order and the second checkout simply waits.
      `select slug, colour, size, qty
         from product_stock
        where slug = any($1)
        order by slug, colour, size
          for update`,
      [slugs]
    );
    const shelf = new Map<string, Map<string, number>>();
    for (const r of shelves) {
      const cells = shelf.get(r.slug) ?? new Map<string, number>();
      cells.set(comboKey(r.colour, r.size), Number(r.qty));
      shelf.set(r.slug, cells);
    }

    const lines: OrderItem[] = parsed.items.map((i) => {
      const p = bySlug.get(i.slug)!;
      const colour = (i.colour ?? "").trim();
      const size = (i.size ?? "").trim();
      const cells = shelf.get(p.slug);
      // No rows at all: this product is not stock-counted, so nothing to check.
      if (cells) {
        const left = cells.get(comboKey(colour, size)) ?? 0;
        const label = [colour, size].filter(Boolean).join(" / ");
        if (left < i.qty) {
          throw new Error(
            left === 0
              ? `${p.name}${label ? ` (${label})` : ""} has just sold out.`
              : `Only ${left} of ${p.name}${label ? ` (${label})` : ""} left — please reduce the quantity.`
          );
        }
      }
      return {
        slug: p.slug,
        name: p.name,
        price: Number(p.price),
        qty: i.qty,
        variant: i.variant ?? [colour, size].filter(Boolean).join(" / "),
        colour,
        size,
      };
    });

    const subtotal = lines.reduce((sum, l) => sum + l.price * l.qty, 0);
    const delivery = deliveryFor(subtotal, parsed.fulfilment, settings);
    // A transfer that is never paid must not hold stock for ever; the clock
    // starts now and the sweep in `expireUnpaidOrders()` reads it.
    const holdUntil =
      parsed.payment === "transfer" && settings.holdHours > 0
        ? new Date(Date.now() + settings.holdHours * 3600_000).toISOString()
        : null;

    const { rows } = await c.query<{ id: string; reference: string; created_at: string }>(
      `insert into orders
         (name, email, phone, note, subtotal, delivery, total, fulfilment,
          payment_method, address_line, city, district, postal, hold_until, customer_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       returning id, reference, created_at`,
      [
        parsed.name,
        parsed.email,
        parsed.phone,
        parsed.note,
        subtotal,
        delivery,
        subtotal + delivery,
        parsed.fulfilment,
        parsed.payment,
        parsed.addressLine,
        parsed.city,
        parsed.district,
        parsed.postal,
        holdUntil,
        options.customerId ?? null,
      ]
    );
    const order = rows[0];

    for (const l of lines) {
      await c.query(
        `insert into order_items (order_id, slug, name, price, qty, variant, colour, size)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [order.id, l.slug, l.name, l.price, l.qty, l.variant, l.colour, l.size]
      );
      if (shelf.has(l.slug)) {
        /*
          Decrement only if there is still enough on the shelf.

          `greatest(0, qty - n)` was the old shape: it never went negative, but
          it also silently sold stock that was not there and left the sheet
          claiming a shirt had been sold that never existed. The `qty >= $4`
          guard makes the row itself the referee — the update either takes the
          stock or matches nothing — so a burst of checkouts cannot oversell
          even if the read above were stale. The transaction rolls back on the
          throw, so no order row survives either.
        */
        const { rows: taken } = await c.query<{ qty: number }>(
          `update product_stock
              set qty = qty - $4, updated_at = now()
            where slug = $1 and colour = $2 and size = $3 and qty >= $4
            returning qty`,
          [l.slug, l.colour, l.size, l.qty]
        );
        if (!taken.length) {
          const label = [l.colour, l.size].filter(Boolean).join(" / ");
          throw new Error(
            `${l.name}${label ? ` (${label})` : ""} has just sold out. Nothing was charged — please adjust the bag and try again.`
          );
        }
      }
    }
    await c.query(
      "insert into order_events (order_id, status, message) values ($1, 'pending', $2)",
      [
        order.id,
        parsed.payment === "transfer"
          ? "Order received — waiting for the bank transfer"
          : parsed.fulfilment === "pickup"
            ? "Order received — pay when you collect"
            : "Order received — pay on delivery",
      ]
    );

    return {
      reference: order.reference,
      email: parsed.email,
      name: parsed.name,
      phone: parsed.phone,
      status: "pending" as OrderStatus,
      subtotal,
      delivery,
      total: subtotal + delivery,
      createdAt: order.created_at,
      items: lines,
      fulfilment: parsed.fulfilment,
      payment: parsed.payment,
      addressLine: parsed.addressLine,
      city: parsed.city,
      district: parsed.district,
      postal: parsed.postal,
      note: parsed.note,
      proof: "",
      paidAt: null,
      paidVia: "",
      holdUntil,
    };
  });
}

/** A reference + email pair is required — knowing one reference is not enough. */
export async function trackOrder(reference: string, email: string): Promise<Order | null> {
  const order = await getOrder(reference);
  if (!order) return null;
  if (order.email.trim().toLowerCase() !== email.trim().toLowerCase()) return null;
  return order;
}

type OrderRow = {
  id: string;
  reference: string;
  email: string;
  name: string;
  phone: string;
  status: OrderStatus;
  subtotal: number;
  delivery: number;
  total: number;
  note: string;
  created_at: string;
  fulfilment: Fulfilment;
  payment_method: PaymentMethod;
  address_line: string;
  city: string;
  district: string;
  postal: string;
  proof: string;
  paid_at: string | null;
  paid_via: string;
  hold_until: string | null;
};

const ORDER_COLUMNS = `id, reference, email, name, phone, status, subtotal, delivery, total,
                       note, created_at, fulfilment, payment_method, address_line, city,
                       district, postal, proof, paid_at, paid_via, hold_until`;

function toOrder(r: OrderRow, items: OrderItem[]): Order {
  return {
    reference: r.reference,
    email: r.email,
    name: r.name,
    phone: r.phone,
    status: r.status,
    subtotal: Number(r.subtotal),
    delivery: Number(r.delivery),
    total: Number(r.total),
    createdAt: r.created_at,
    items,
    fulfilment: r.fulfilment,
    payment: r.payment_method,
    addressLine: r.address_line,
    city: r.city,
    district: r.district,
    postal: r.postal,
    note: r.note,
    proof: r.proof,
    paidAt: r.paid_at,
    paidVia: r.paid_via,
    holdUntil: r.hold_until,
  };
}

/** One order, by reference, with its lines. Null when there is no such order. */
export async function getOrder(reference: string): Promise<Order | null> {
  if (databaseDown()) return null;
  const rows = await query<OrderRow>(
    `select ${ORDER_COLUMNS} from orders where upper(reference) = upper($1)`,
    [reference.trim()]
  );
  const o = rows[0];
  if (!o) return null;
  const items = await query<OrderItem>(
    `select slug, name, price, qty, variant,
            coalesce(colour, '') as colour, coalesce(size, '') as size
       from order_items where order_id = $1 order by id`,
    [o.id]
  );
  return toOrder(
    o,
    items.map((i) => ({ ...i, price: Number(i.price), qty: Number(i.qty) }))
  );
}

/** Status timeline for the tracking view. */
export async function orderTimeline(reference: string): Promise<OrderEvent[]> {
  return query<OrderEvent>(
    `select e.status, e.message, e.created_at
       from order_events e join orders o on o.id = e.order_id
      where upper(o.reference) = upper($1) order by e.created_at`,
    [reference.trim()]
  );
}

/* ------------------------------------------------------------------ *
 *  One customer's own orders
 * ------------------------------------------------------------------ */

export type OrderWithTimeline = Order & { timeline: OrderEvent[] };

/**
 * Every order this account has placed, newest first, with its journey.
 *
 * The first load of `/account` used to be one query per order and one more for
 * each timeline — a parent with four years of uniform orders held the page open
 * while the shop asked the database forty questions. Three queries now, whatever
 * the number of orders: the rows, all their lines, all their events.
 *
 * The email clause is deliberate. Orders placed before accounts existed have no
 * `customer_id`, and they are still this person's orders: an account created
 * with an address that has shopped here inherits the history, and the guard on
 * writing `customer_id` (in `createCustomer`) is what stops two accounts on one
 * address sharing it.
 */
export async function listOrdersForCustomer(
  customerId: string,
  email: string,
  limit = 60
): Promise<OrderWithTimeline[]> {
  if (databaseDown() || !customerId) return [];
  const rows = await query<OrderRow & { id: string }>(
    `select ${ORDER_COLUMNS} from orders
      where customer_id = $1 or lower(email) = lower($2)
      order by created_at desc
      limit $3`,
    [customerId, email, Math.min(200, Math.max(1, limit))]
  );
  if (!rows.length) return [];

  const ids = rows.map((r) => r.id);
  const items = await query<OrderItem & { order_id: string }>(
    `select order_id, slug, name, price, qty, variant,
            coalesce(colour, '') as colour, coalesce(size, '') as size
       from order_items where order_id = any($1) order by id`,
    [ids]
  );
  const events = await query<OrderEvent & { order_id: string }>(
    `select order_id, status, message, created_at
       from order_events where order_id = any($1) order by created_at`,
    [ids]
  );

  return rows.map((r) => ({
    ...toOrder(
      r,
      items
        .filter((i) => i.order_id === r.id)
        .map((i) => ({ ...i, price: Number(i.price), qty: Number(i.qty) }))
    ),
    timeline: events
      .filter((e) => e.order_id === r.id)
      .map((e) => ({ status: e.status, message: e.message, created_at: e.created_at })),
  }));
}

/**
 * The photograph for each product on an order.
 *
 * The confirmation email and the invoice both carry pictures of what was bought —
 * a blazer is easier to recognise than its name — and both need the same answer.
 * One query, a Map, and a caller that degrades to words when an image is remote.
 */
export async function imagesForProducts(slugs: string[]): Promise<Map<string, string>> {
  if (databaseDown() || !slugs.length) return new Map();
  const rows = await query<{ slug: string; image: string }>(
    "select slug, image from products where slug = any($1)",
    [slugs]
  );
  return new Map(rows.map((r) => [r.slug, r.image ?? ""]));
}

/**
 * Does this order belong to this account?
 *
 * Used by the order page to decide whether a signed-in reader needs the signed
 * link from the email. It is intentionally narrow: the reference *and* the
 * account, matched on id or on the address the order was placed with. A random
 * reference still opens nothing.
 */
export async function orderBelongsTo(
  reference: string,
  customer: { id: string; email: string }
): Promise<boolean> {
  if (databaseDown()) return false;
  try {
    const rows = await query<{ ok: number }>(
      `select 1::int as ok from orders
        where upper(reference) = upper($1)
          and (customer_id = $2 or lower(email) = lower($3))
        limit 1`,
      [reference.trim(), customer.id, customer.email]
    );
    return rows.length > 0;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ *
 *  The office's side
 * ------------------------------------------------------------------ */

export type OrderSummary = Order & { itemCount: number };

/**
 * Every order for the list, newest first.
 *
 * Items are fetched in one query for the whole page, not one per order: the
 * orders screen shows two hundred rows on a Saturday and the first version of
 * this screen held the page open for four seconds doing it the obvious way.
 */
export async function listOrders(
  options: { status?: OrderStatus | "all"; limit?: number } = {}
): Promise<OrderSummary[]> {
  if (databaseDown()) return [];
  const limit = Math.min(500, Math.max(1, options.limit ?? 200));
  const status = options.status && options.status !== "all" ? options.status : null;
  const rows = await query<OrderRow>(
    `select ${ORDER_COLUMNS} from orders
      ${status ? "where status = $2" : ""}
      order by created_at desc
      limit $1`,
    status ? [limit, status] : [limit]
  );
  if (!rows.length) return [];

  const ids = rows.map((r) => r.id);
  const items = await query<OrderItem & { order_id: string }>(
    `select order_id, slug, name, price, qty, variant,
            coalesce(colour, '') as colour, coalesce(size, '') as size
       from order_items where order_id = any($1) order by id`,
    [ids]
  );
  const byOrder = new Map<string, OrderItem[]>();
  for (const i of items) {
    const list = byOrder.get(i.order_id) ?? [];
    list.push({ ...i, price: Number(i.price), qty: Number(i.qty) });
    byOrder.set(i.order_id, list);
  }

  return rows.map((r) => {
    const lines = byOrder.get(r.id) ?? [];
    return {
      ...toOrder(r, lines),
      itemCount: lines.reduce((n, l) => n + l.qty, 0),
    };
  });
}

export type OrderStats = {
  newOrders: number;
  toPack: number;
  onTheWay: number;
  done: number;
  heldStock: number;
  revenue: number;
};

/** The four numbers the orders screen leads with. */
export async function orderStats(): Promise<OrderStats> {
  if (databaseDown()) {
    return { newOrders: 0, toPack: 0, onTheWay: 0, done: 0, heldStock: 0, revenue: 0 };
  }
  const rows = await query<{
    new_orders: number;
    to_pack: number;
    on_the_way: number;
    done: number;
    held_stock: number;
    revenue: number;
  }>(
    `select
       count(*) filter (where status = 'pending')::int                              as new_orders,
       count(*) filter (where status = 'paid')::int                                as to_pack,
       count(*) filter (where status in ('packed','ready','shipped'))::int         as on_the_way,
       count(*) filter (where status in ('delivered','collected'))::int            as done,
       coalesce(sum(total) filter (where status in ('paid','packed','ready','shipped','delivered','collected')), 0)::int as revenue,
       0::int                                                                      as held_stock
       from orders`
  );
  const r = rows[0];
  return {
    newOrders: r?.new_orders ?? 0,
    toPack: r?.to_pack ?? 0,
    onTheWay: r?.on_the_way ?? 0,
    done: r?.done ?? 0,
    heldStock: r?.held_stock ?? 0,
    revenue: r?.revenue ?? 0,
  };
}

export type MoveResult =
  | { ok: true; order: Order }
  | { ok: false; error: string };

/**
 * Moves one order along, and does the side effects that the status implies.
 *
 * Cancelling is the interesting one: the seats of a cancelled order go back on
 * the shelf, because they were taken off it when the order was placed. Doing
 * that anywhere else means a stock sheet that drifts further from reality every
 * time somebody changes their mind.
 */
export async function setOrderStatus(
  reference: string,
  to: OrderStatus,
  options: { message?: string; paidVia?: string } = {}
): Promise<MoveResult> {
  if (databaseDown()) return { ok: false, error: "The database is not answering." };
  try {
    const moved = await transaction(async (c) => {
      const { rows } = await c.query<{ id: string; status: OrderStatus }>(
        "select id, status from orders where upper(reference) = upper($1) for update",
        [reference.trim()]
      );
      const row = rows[0];
      if (!row) return { ok: false as const, error: "No order with that reference." };
      if (!canMove(row.status, to)) {
        return {
          ok: false as const,
          error: `That order is “${STATUS_LABEL[row.status]}”, so it cannot become “${STATUS_LABEL[to]}”.`,
        };
      }

      if (to === "cancelled") {
        const { rows: ordered } = await c.query<{
          slug: string;
          colour: string;
          size: string;
          qty: number;
        }>(
          `select slug, coalesce(colour,'') as colour, coalesce(size,'') as size, qty
             from order_items where order_id = $1 order by id`,
          [row.id]
        );
        for (const i of ordered) {
          // Only counted products have a shelf row; an uncounted one is left be.
          await c.query(
            `update product_stock set qty = qty + $4, updated_at = now()
              where slug = $1 and colour = $2 and size = $3`,
            [i.slug, i.colour, i.size, Number(i.qty)]
          );
        }
      }

      await c.query(
        `update orders
            set status = $2,
                paid_at = case when $2 = 'paid' then coalesce(paid_at, now()) else paid_at end,
                paid_via = case when $2 = 'paid' then $3 else paid_via end,
                hold_until = case when $2 in ('paid','cancelled') then null else hold_until end,
                updated_at = now()
          where id = $1`,
        [row.id, to, options.paidVia ?? ""]
      );
      await c.query(
        "insert into order_events (order_id, status, message) values ($1, $2, $3)",
        [row.id, to, options.message ?? STATUS_LABEL[to]]
      );

      /*
        No `getOrder()` in here.

        The moved order is read from *inside* the transaction's own client, or
        not at all: the embedded database is one connection, so a plain query
        from inside a transaction waits for the transaction to finish — which
        waits for the query. That is the wedge that turned one "Payment
        received" press into a shop that answered nothing until it was
        restarted.
      */
      return { ok: true as const, id: row.id };
    });

    if (!moved.ok) return moved;
    const order = await getOrder(reference);
    if (!order) return { ok: false, error: "The order vanished mid-move." };
    return { ok: true, order };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

/** Records the transfer slip. The path is one this app wrote, never a URL typed in. */
export async function attachProof(reference: string, url: string): Promise<MoveResult> {
  if (databaseDown()) return { ok: false, error: "The database is not answering." };
  try {
    const rows = await query<{ id: string }>(
      "select id from orders where upper(reference) = upper($1)",
      [reference.trim()]
    );
    if (!rows[0]) return { ok: false, error: "No order with that reference." };
    await query(
      `update orders set proof = $2, updated_at = now() where id = $1`,
      [rows[0].id, url]
    );
    await query(
      "insert into order_events (order_id, status, message) values ($1, 'pending', $2)",
      [rows[0].id, "Bank transfer slip uploaded — the office will check it"]
    );
    const order = await getOrder(reference);
    if (!order) return { ok: false, error: "No order with that reference." };
    return { ok: true, order };
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
}

/**
 * Unpaid transfers past their hold are cancelled and their stock goes back.
 *
 * Called on the orders screen and on an order's own page rather than from a
 * cron: this shop has no scheduler, and a lazy sweep at the moment somebody looks
 * is honest enough — the alternative is stock held until the office notices a
 * parent never paid. Returns the references it cancelled.
 */
export async function expireUnpaidOrders(): Promise<string[]> {
  if (databaseDown()) return [];
  try {
    const rows = await query<{ reference: string }>(
      `select reference from orders
        where status = 'pending'
          and payment_method = 'transfer'
          and hold_until is not null
          and hold_until < now()
        order by created_at
        limit 50`
    );
    const cancelled: string[] = [];
    for (const r of rows) {
      const done = await setOrderStatus(r.reference, "cancelled", {
        message: "Cancelled automatically — the bank transfer did not arrive in time. Stock is back on the shelf.",
      });
      if (done.ok) cancelled.push(r.reference);
    }
    return cancelled;
  } catch (err) {
    console.error("[orders] could not expire unpaid orders:", errorMessage(err));
    return [];
  }
}

export * from "./orders/shared";
