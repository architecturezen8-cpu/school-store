import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/admin/auth";
import { getOrder } from "@/lib/orders";
import { invoiceForOrder } from "@/lib/orders/invoice-service";
import { errorMessage } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /admin/orders/<reference>/invoice
 *
 * The office's copy, behind the admin cookie. Same document the buyer received,
 * printed from the same code — which is the only way the two can be trusted to
 * agree to the rupee.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ reference: string }> }
) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "Sign in to the admin first." }, { status: 401 });
  }
  const { reference } = await params;
  const order = await getOrder(decodeURIComponent(reference));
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
    console.error("[admin] invoice failed:", errorMessage(err));
    return NextResponse.json({ error: "The invoice could not be drawn." }, { status: 500 });
  }
}
