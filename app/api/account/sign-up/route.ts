import { NextResponse } from "next/server";
import { createCustomer, startCustomerSession } from "@/lib/customers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/account/sign-up — one account per email, signed in on success. */
export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const result = await createCustomer(body);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });

  await startCustomerSession(result.customer.id);
  return NextResponse.json({
    ok: true,
    customer: {
      name: result.customer.name,
      email: result.customer.email,
      phone: result.customer.phone,
    },
  });
}
