import { NextResponse, after } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createOrder, createOrderSchema } from "@/lib/orders";
import { hasDatabase } from "@/lib/db";
import { errorMessage } from "@/lib/errors";
import { signOrder } from "@/lib/orders/sign";
import { sendOrderEmail } from "@/lib/orders/email";
import { currentCustomer } from "@/lib/customers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/orders — place an order. Prices are resolved server-side. */
export async function POST(req: Request) {
  if (!hasDatabase()) {
    return NextResponse.json(
      { error: "The store database is not configured yet, so orders cannot be placed." },
      { status: 503 }
    );
  }

  /*
    No account, no order.

    This is the line that makes the rest of it true: the checkout page redirects
    politely, but a POST straight to this endpoint used to be enough to place an
    order with somebody else's email address. The session decides whose order it
    is, and the address on it is the account's — never the posted one.
  */
  const customer = await currentCustomer();
  if (!customer) {
    return NextResponse.json(
      {
        error:
          "Sign in to place an order — orders, invoices and tracking live in your account.",
        needsSignIn: true,
      },
      { status: 401 }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = createOrderSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Please check the form.", issues: z.treeifyError(parsed.error) },
      { status: 400 }
    );
  }

  try {
    const order = await createOrder(
      {
        ...parsed.data,
        email: customer.email,
        name: parsed.data.name.trim() || customer.name,
      },
      { customerId: customer.id }
    );

    /*
      A sale changes the shelf, and the shop's pages are cached for minutes.

      Without this, the size that just sold out goes on saying "Add" until the
      revalidate window rolls over — the buyer is told no and the website still
      offers it. Cheap to do, wrong to skip.
    */
    revalidatePath("/shop");
    revalidatePath("/account");
    for (const slug of new Set(order.items.map((i) => i.slug))) {
      revalidatePath(`/product/${slug}`);
    }

    /**
     * The confirmation goes out after the answer, exactly like a ticket email.
     *
     * The order is committed by then, and a mail server that is slow (or down)
     * must not turn a placed order into a spinner. `after()` runs once the
     * response is on the wire; the email log holds what became of it, and the
     * office can send it again from the order's page.
     */
    after(async () => {
      try {
        const result = await sendOrderEmail(order.reference, "placed");
        if (!result.sent) {
          console.error("[api/orders] confirmation email:", result.reason, result.error ?? "");
        }
      } catch (err) {
        console.error("[api/orders] confirmation email failed:", errorMessage(err));
      }
    });

    return NextResponse.json(
      {
        order,
        // The browser keeps this to open its own order page and to upload a
        // slip: the reference is public, the signature is not.
        token: signOrder(order.reference),
        email: { queued: Boolean(process.env.RESEND_API_KEY || process.env.SMTP_HOST) },
      },
      { status: 201 }
    );
  } catch (err) {
    const message = errorMessage(err);
    // A shelf that ran out between the page and the payment is not a server
    // fault: 409 says "the shop is fine, this line is not available", which is
    // what the checkout's message says too.
    const status = /Unknown product|needs a street address/.test(message)
      ? 400
      : /sold out|left — please reduce/.test(message)
        ? 409
        : 500;
    console.error("[api/orders] failed:", message);
    return NextResponse.json({ error: message }, { status });
  }
}
