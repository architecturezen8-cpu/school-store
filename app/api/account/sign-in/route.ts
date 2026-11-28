import { NextResponse } from "next/server";
import { signIn, startCustomerSession } from "@/lib/customers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/account/sign-in — exchanges an email and password for a cookie. */
export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const result = await signIn(body);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 401 });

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
