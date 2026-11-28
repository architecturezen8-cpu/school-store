import { NextResponse } from "next/server";
import { endCustomerSession } from "@/lib/customers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/account/sign-out — deletes the cookie; nothing else to revoke. */
export async function POST() {
  await endCustomerSession();
  return NextResponse.json({ ok: true });
}
