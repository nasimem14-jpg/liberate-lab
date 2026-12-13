import { NextRequest } from "next/server";
import { authenticate, startCheckout } from "../../../../lib/billing/service";
import { billingContext, send, sessionToken } from "../../../../lib/billing/http";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const ctx = billingContext();
  if (!ctx) return send({ status: 404, body: { error: "No disponible." } });
  const user = await authenticate(ctx, sessionToken(request));
  if (!user) return send({ status: 401, body: { code: "LOGIN_REQUIRED", error: "Inicia sesión para comprar." } });
  const body = await request.json().catch(() => null);
  return send(await startCheckout(ctx, user, body?.plan));
}
