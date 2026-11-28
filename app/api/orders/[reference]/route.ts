import { NextResponse } from "next/server";
import { getOrder, orderTimeline, orderBelongsTo } from "@/lib/orders";
import { verifyOrderSignature, signOrder } from "@/lib/orders/sign";
import { currentCustomer } from "@/lib/customers";
import { hasDatabase } from "@/lib/db";
import { errorMessage } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/orders/STC-01042?t=<signature>   — the buyer, from their email link
 * GET /api/orders/STC-01042                  — the owner, from their account
 *
 * Two doors, and neither is a reference on its own. The old version accepted
 * `?email=` and answered to anyone who could guess a five-digit reference and
 * type an address into it; the order carries a name, a phone number and a
 * street address, so that was a lookup tool for the wrong people. Tracking now
 * belongs to the account (see ACCOUNTS.md), and the only anonymous way in is
 * the signature the confirmation email carries.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ reference: string }> }
) {
  if (!hasDatabase()) {
    return NextResponse.json(
      { error: "Order tracking needs the store database (not configured)." },
      { status: 503 }
    );
  }

  const { reference: raw } = await params;
  const reference = raw.trim().toUpperCase();
  const signature = new URL(req.url).searchParams.get("t") ?? "";
  if (!(await allowed(reference, signature))) {
    return NextResponse.json(
      { error: "Sign in to track this order.", needsSignIn: true },
      { status: 403 }
    );
  }

  try {
    const order = await getOrder(reference);
    if (!order) return NextResponse.json({ error: "No order with that reference." }, { status: 404 });

    const timeline = await orderTimeline(order.reference);
    // The token lets the buyer step from the track page to the order's own page.
    return NextResponse.json({
      order: { ...order, timeline },
      token: signOrder(order.reference),
    });
  } catch (err) {
    console.error("[api/orders/:ref] failed:", errorMessage(err));
    return NextResponse.json({ error: "Could not look up that order." }, { status: 500 });
  }
}

async function allowed(reference: string, signature: string): Promise<boolean> {
  if (signature && verifyOrderSignature(reference, signature)) return true;
  const customer = await currentCustomer();
  if (!customer) return false;
  return orderBelongsTo(reference, customer);
}
