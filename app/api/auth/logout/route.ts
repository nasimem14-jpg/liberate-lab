import { NextRequest } from "next/server";
import { billingContext, send, sessionToken } from "../../../../lib/billing/http";
import { logout } from "../../../../lib/billing/service";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const ctx = billingContext();
  if (!ctx) return send({ status: 404, body: { error: "No disponible." } });
  return send(await logout(ctx, sessionToken(request)));
}
