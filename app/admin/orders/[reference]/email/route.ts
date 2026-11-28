import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/admin/auth";
import { previewOrderEmail, type OrderMailKind } from "@/lib/orders/email";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /admin/orders/<reference>/email?kind=placed
 *
 * The buyer's own copy, rendered live from the same builder the send uses. It is
 * a preview, not a resend: nothing is mailed and nothing is logged.
 *
 * With no `kind`, it shows the mail for the order as it stands — a preview of a
 * packing notice that still says "waiting for payment" helps nobody. `kind=placed`
 * is the copy the buyer got at the till.
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ reference: string }> }
) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "Sign in to the admin first." }, { status: 401 });
  }

  const { reference } = await params;
  const asked = new URL(req.url).searchParams.get("kind");
  const kind = asked ? (asked as OrderMailKind) : null;
  const mail = await previewOrderEmail(decodeURIComponent(reference), kind);
  if (!mail) return NextResponse.json({ error: "No such order." }, { status: 404 });

  return new NextResponse(mail.html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-mail-subject": encodeURIComponent(mail.subject),
      "x-mail-attachments": encodeURIComponent(
        mail.attachments.map((a) => `${a.filename} (${a.contentType}, ${a.bytes}b)`).join(", ")
      ),
    },
  });
}
