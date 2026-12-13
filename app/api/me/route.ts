import { NextRequest } from "next/server";
import { billingMode } from "../../../lib/billing/config";
import { authenticate, me } from "../../../lib/billing/service";
import { billingContext, send, sessionToken } from "../../../lib/billing/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const mode = billingMode();
  if (mode.mode === "off") return send({ status: 200, body: { billingEnabled: false } });
  const ctx = billingContext();
  if (!ctx) return send({ status: 200, body: { billingEnabled: true, unavailable: true, user: null } });
  try {
    return send(await me(ctx, await authenticate(ctx, sessionToken(request))));
  } catch (error) {
    console.error("me:", String(error));
    return send({ status: 200, body: { billingEnabled: true, unavailable: true, user: null } });
  }
}
