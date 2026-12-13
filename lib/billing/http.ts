import { NextRequest, NextResponse } from "next/server";
import { getQuery } from "../audit/db";
import type { Reply } from "../audit/service";
import { billingMode } from "./config";
import { authenticate, type BillingReply, type Ctx } from "./service";
import { createBillingStore, type Account } from "./store";
import { SESSION_COOKIE } from "./tokens";

export const sessionToken = (request: NextRequest) => request.cookies.get(SESSION_COOKIE)?.value;

export function send(reply: BillingReply | Reply): NextResponse {
  const response = NextResponse.json(reply.body, { status: reply.status, headers: { "Cache-Control": "no-store" } });
  const cookie = (reply as BillingReply).cookie;
  if (cookie) {
    response.cookies.set(SESSION_COOKIE, cookie.value, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: cookie.maxAge
    });
  }
  return response;
}

export function billingContext(): Ctx | null {
  const mode = billingMode();
  const query = mode.mode === "on" ? getQuery() : null;
  return mode.mode === "on" && query ? { cfg: mode.config, store: createBillingStore(query), fetch } : null;
}

export type Gate = { reply: Reply } | { ctx: Ctx | null; user: Account | null };

/**
 * Control de acceso de las rutas de auditoría.
 * - Cobros desactivados: todo funciona como antes.
 * - Cobros activados y bien configurados: hace falta sesión.
 * - Cobros activados pero mal configurados: se bloquea (nunca se regalan auditorías por un error de configuración).
 */
export async function gate(request: NextRequest): Promise<Gate> {
  const mode = billingMode();
  if (mode.mode === "off") return { ctx: null, user: null };
  if (mode.mode === "misconfigured") {
    console.error("Cobros mal configurados. Falta o es inválido:", mode.missing.join(", "));
    return { reply: { status: 503, body: { code: "BILLING_CONFIG", error: "El servicio no está disponible ahora mismo. Inténtalo más tarde." } } };
  }
  const ctx = billingContext()!;
  const user = await authenticate(ctx, sessionToken(request));
  if (!user) {
    return { reply: { status: 401, body: { code: "LOGIN_REQUIRED", error: "Inicia sesión con tu email para analizar tu web." } } };
  }
  return { ctx, user };
}
