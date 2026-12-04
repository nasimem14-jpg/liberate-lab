import { NextRequest, NextResponse } from "next/server";
import { validateUrl } from "../../../lib/audit/crawl";
import { getStore } from "../../../lib/audit/db";
import { defaultModel } from "../../../lib/audit/openai";
import { createAudit, failure, noDatabase, type Reply } from "../../../lib/audit/service";

export const runtime = "nodejs";

const send = (reply: Reply) => NextResponse.json(reply.body, { status: reply.status });

export async function POST(request: NextRequest) {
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
    return send(await createAudit(store, target.toString(), defaultModel()));
  } catch (error) {
    return send(failure(error));
  }
}
