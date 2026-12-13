import { NextRequest } from "next/server";
import { billingContext, send } from "../../../../lib/billing/http";
import { register } from "../../../../lib/billing/service";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const ctx = billingContext();
  if (!ctx) return send({ status: 404, body: { error: "No disponible." } });
  const body = await request.json().catch(() => null);
  try {
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
    return send(await register(ctx, body?.email, body?.password, ip));
  } catch (error) {
    console.error("auth/register:", String(error));
    return send({ status: 500, body: { error: "No se pudo completar. Inténtalo más tarde." } });
  }
}
