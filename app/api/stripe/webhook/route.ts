import { NextRequest } from "next/server";
import { billingContext, send } from "../../../../lib/billing/http";
import { stripeWebhook } from "../../../../lib/billing/service";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const ctx = billingContext();
  if (!ctx) return send({ status: 404, body: { error: "No disponible." } });
  const payload = await request.text(); // El cuerpo sin tocar: la firma se calcula sobre él.
  try {
    return send(await stripeWebhook(ctx, payload, request.headers.get("stripe-signature")));
  } catch (error) {
    console.error("stripe/webhook:", String(error));
    return send({ status: 500, body: { error: "No se pudo procesar el aviso." } });
  }
}
