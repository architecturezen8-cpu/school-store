import { NextResponse } from "next/server";
import { changePassword, currentCustomer } from "@/lib/customers";
import { passwordChangeSchema } from "@/lib/customers/shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/account/password — current password first, then the new one twice. */
export async function POST(req: Request) {
  const customer = await currentCustomer();
  if (!customer) return NextResponse.json({ error: "Sign in first." }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const parsed = passwordChangeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Please check the form." },
      { status: 400 }
    );
  }

  const result = await changePassword(customer.id, parsed.data);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
  return NextResponse.json({ ok: true });
}
