import { NextRequest, NextResponse } from "next/server";
import { crawlWebsite, validateUrl } from "../../../../../lib/audit/crawl";
import { getStore } from "../../../../../lib/audit/db";
import { openAiComplete } from "../../../../../lib/audit/openai";
import { failure, noDatabase, runAudit, type Reply } from "../../../../../lib/audit/service";

export const runtime = "nodejs";
export const maxDuration = 60;

const send = (reply: Reply) => NextResponse.json(reply.body, { status: reply.status });

export async function POST(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ code: "OPENAI_CONFIG", error: "Falta OPENAI_API_KEY." }, { status: 500 });
  }
  const store = getStore();
  if (!store) return send(noDatabase);

  try {
    return send(
      await runAudit((await context.params).id, {
        store,
        crawl: url => crawlWebsite(validateUrl(url)),
        complete: model => openAiComplete(apiKey, model)
      })
    );
  } catch (error) {
    return send(failure(error));
  }
}
