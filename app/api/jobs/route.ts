import { NextRequest, NextResponse } from "next/server";
import { validateUrl } from "../../../lib/audit/crawl";
import { getStore } from "../../../lib/audit/db";
import { defaultModel } from "../../../lib/audit/openai";
import { createAudit, failure, noDatabase, type Reply } from "../../../lib/audit/service";
import { gate, send as sendAny } from "../../../lib/billing/http";
import { createPaidAudit } from "../../../lib/billing/service";

export const runtime = "nodejs";

const send = (reply: Reply) => NextResponse.json(reply.body, { status: reply.status });

export async function POST(request: NextRequest) {
  const access = await gate(request);
  if ("reply" in access) return sendAny(access.reply);

  const store = getStore();
  if (!store) return send(noDatabase);

  const body = await request.json().catch(() => null);
  if (typeof body?.url !== "string" || !body.url.trim()) {
    return NextResponse.json({ error: "Introduce la URL que quieres analizar." }, { status: 400 });
  }

  let target: URL;
  try {
    target = validateUrl(body.url.trim());
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "URL no válida." }, { status: 400 });
  }

  try {
    const reply = access.ctx
      ? await createPaidAudit(access.ctx, access.user!, target.toString(), defaultModel())
      : await createAudit(store, target.toString(), defaultModel());
    return send(reply);
  } catch (error) {
    return send(failure(error));
  }
}
