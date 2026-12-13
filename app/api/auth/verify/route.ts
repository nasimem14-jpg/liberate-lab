import { NextRequest } from "next/server";
import { billingContext, send } from "../../../../lib/billing/http";
import { verifyLogin } from "../../../../lib/billing/service";

export const runtime = "nodejs";

// Se verifica con POST (no con el GET del enlace) para que los escáneres de correo no gasten el enlace.
export async function POST(request: NextRequest) {
  const ctx = billingContext();
  if (!ctx) return send({ status: 404, body: { error: "No disponible." } });
  const body = await request.json().catch(() => null);
  try {
    return send(await verifyLogin(ctx, body?.token));
  } catch (error) {
    console.error("auth/verify:", String(error));
    return send({ status: 500, body: { error: "No se pudo iniciar sesión. Inténtalo de nuevo." } });
  }
}
