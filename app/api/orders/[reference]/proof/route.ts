import { NextResponse } from "next/server";
import { hasDatabase } from "@/lib/db";
import { errorMessage } from "@/lib/errors";
import { attachProof, getOrder } from "@/lib/orders";
import { verifyOrderSignature } from "@/lib/orders/sign";
import { uploadProof } from "@/lib/uploads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/orders/STC-01042/proof — the buyer sends their bank slip.
 *
 * The signature in the form is what makes this safe: a reference alone is four
 * digits and a prefix, so anybody could otherwise attach a file to somebody
 * else's order. The file itself is an image, shrunk and stored like every other
 * upload on this site — a slip photographed at night on a kitchen table is
 * 4 MB, and the office has to open it on a phone.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ reference: string }> }
) {
  if (!hasDatabase()) {
    return NextResponse.json({ error: "The shop database is not configured." }, { status: 503 });
  }

  const { reference } = await params;
  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "Send the slip as a form upload." }, { status: 400 });

  const signature = String(form.get("t") ?? "");
  if (!verifyOrderSignature(reference, signature)) {
    return NextResponse.json({ error: "That link is not valid any more." }, { status: 403 });
  }

  const order = await getOrder(reference);
  if (!order) return NextResponse.json({ error: "No order with that reference." }, { status: 404 });
  if (order.status === "cancelled") {
    return NextResponse.json(
      { error: "This order was cancelled — the slip is not needed." },
      { status: 409 }
    );
  }

  const file = form.get("slip");
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json({ error: "Choose a photo or screenshot of the slip." }, { status: 400 });
  }

  try {
    const uploaded = await uploadProof(file);
    if (!uploaded.ok) return NextResponse.json({ error: uploaded.error }, { status: 400 });

    const saved = await attachProof(reference, uploaded.url);
    if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: 500 });

    return NextResponse.json({
      ok: true,
      proof: uploaded.url,
      status: saved.order.status,
    });
  } catch (err) {
    console.error("[api/orders/:ref/proof] failed:", errorMessage(err));
    return NextResponse.json({ error: "Could not save that file." }, { status: 500 });
  }
}
