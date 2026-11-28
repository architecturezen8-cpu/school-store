import { NextResponse } from "next/server";
import { currentCustomer, favouriteSlugs, toggleFavourite } from "@/lib/customers";
import { errorMessage } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/favourites — the slugs this account has saved. */
export async function GET() {
  const customer = await currentCustomer();
  if (!customer) return NextResponse.json({ signedIn: false, slugs: [] });
  return NextResponse.json({ signedIn: true, slugs: await favouriteSlugs(customer.id) });
}

/** POST /api/favourites — { slug }, and the answer is whether it is saved now. */
export async function POST(req: Request) {
  const customer = await currentCustomer();
  if (!customer) {
    return NextResponse.json(
      {
        error:
          "Sign in to save favourites — they are kept with your account, not in this browser.",
        needsSignIn: true,
      },
      { status: 401 }
    );
  }

  let body: { slug?: string };
  try {
    body = (await req.json()) as { slug?: string };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    const result = await toggleFavourite(customer.id, String(body.slug ?? ""));
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return NextResponse.json({ error: errorMessage(err) }, { status: 400 });
  }
}
