import { NextResponse } from "next/server";
import { getOrder, orderBelongsTo } from "@/lib/orders";
import { invoiceForOrder } from "@/lib/orders/invoice-service";
import { verifyOrderSignature } from "@/lib/orders/sign";
import { currentCustomer } from "@/lib/customers";
import { errorMessage } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /order/<reference>/invoice?t=<signature>
 *
 * The buyer's copy of the bill. Two ways in, both narrow: the signed link from
 * the confirmation email, or a signed-in account that owns the order. A bare
 * reference — which is short and guessable on purpose — opens nothing.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ reference: string }> }
) {
  const { reference } = await params;
  const ref = decodeURIComponent(reference);
  const token = new URL(req.url).searchParams.get("t") ?? "";

  const customer = await currentCustomer();
  const allowed =
    verifyOrderSignature(ref, token) ||
    (customer ? await orderBelongsTo(ref, customer) : false);

  if (!allowed) {
    return NextResponse.json(
      { error: "Sign in, or open this invoice from the link in your email." },
      { status: 403 }
    );
  }

  const order = await getOrder(ref);
  if (!order) return NextResponse.json({ error: "No such order." }, { status: 404 });

  try {
    const { bytes, filename } = await invoiceForOrder(order);
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "content-type": "application/pdf",
        "content-length": String(bytes.length),
        "content-disposition": `inline; filename="${filename}"`,
        "cache-control": "no-store",
      },
    });
  } catch (err) {
    console.error("[orders] invoice failed:", errorMessage(err));
    return NextResponse.json({ error: "The invoice could not be drawn." }, { status: 500 });
  }
}
