import { NextResponse } from "next/server";
import {
  currentCustomer,
  favouriteSlugs,
  identityOf,
  updateProfile,
} from "@/lib/customers";
import { profileSchema } from "@/lib/customers/shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/account — who is signed in, for a client that needs to ask. */
export async function GET() {
  const customer = await currentCustomer();
  if (!customer) return NextResponse.json({ signedIn: false }, { headers: { "cache-control": "no-store" } });
  return NextResponse.json(
    {
      signedIn: true,
      customer: identityOf(customer),
      favourites: await favouriteSlugs(customer.id),
    },
    { headers: { "cache-control": "no-store" } }
  );
}

/** PATCH /api/account — the details the courier needs. */
export async function PATCH(req: Request) {
  const customer = await currentCustomer();
  if (!customer) {
    return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const parsed = profileSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Please check the form." },
      { status: 400 }
    );
  }
  const result = await updateProfile(customer.id, parsed.data);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 });
  return NextResponse.json({ ok: true });
}
