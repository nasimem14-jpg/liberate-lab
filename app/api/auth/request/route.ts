import { NextRequest } from "next/server";
import { billingContext, send } from "../../../../lib/billing/http";
import { requestLogin } from "../../../../lib/billing/service";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const ctx = billingContext();
  if (!ctx) return send({ status: 404, body: { error: "No disponible." } });
  const body = await request.json().catch(() => null);
  try {
    return send(await requestLogin(ctx, body?.email));
  } catch (error) {
    console.error("auth/request:", String(error));
    return send({ status: 500, body: { error: "No se pudo enviar el enlace. Inténtalo más tarde." } });
  }
}
