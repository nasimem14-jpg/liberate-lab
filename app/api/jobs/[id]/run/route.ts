import { NextRequest, NextResponse } from "next/server";
import { crawlWebsite, validateUrl } from "../../../../../lib/audit/crawl";
import { getStore } from "../../../../../lib/audit/db";
import { openAiComplete } from "../../../../../lib/audit/openai";
import { failure, noDatabase, notFound, runAudit, type Reply } from "../../../../../lib/audit/service";
import { gate, send as sendAny } from "../../../../../lib/billing/http";
import { ownsJob } from "../../../../../lib/billing/service";

export const runtime = "nodejs";
export const maxDuration = 60;

const send = (reply: Reply) => NextResponse.json(reply.body, { status: reply.status });

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const access = await gate(request);
  if ("reply" in access) return sendAny(access.reply);

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ code: "OPENAI_CONFIG", error: "Falta OPENAI_API_KEY." }, { status: 500 });
  }
  const store = getStore();
  if (!store) return send(noDatabase);

  try {
    const { id } = await context.params;
    if (!ownsJob(access.user, await store.getJob(id).catch(() => null))) return send(notFound);
    const billing = access.ctx;
    return send(
      await runAudit(id, {
        store,
        // Si la web no se puede analizar, se devuelve la auditoría gastada.
        onFailed: billing ? async jobId => void (await billing.store.refundFailedJob(jobId)) : undefined,
        crawl: url => crawlWebsite(validateUrl(url)),
        complete: model => openAiComplete(apiKey, model)
      })
    );
  } catch (error) {
    return send(failure(error));
  }
}
