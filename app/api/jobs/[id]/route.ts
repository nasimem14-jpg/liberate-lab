import { NextRequest, NextResponse } from "next/server";
import { getStore } from "../../../../lib/audit/db";
import { failure, getAudit, noDatabase, notFound, type Reply } from "../../../../lib/audit/service";
import { gate, send as sendAny } from "../../../../lib/billing/http";
import { ownsJob } from "../../../../lib/billing/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const send = (reply: Reply) => NextResponse.json(reply.body, { status: reply.status });

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const access = await gate(request);
  if ("reply" in access) return sendAny(access.reply);

  const store = getStore();
  if (!store) return send(noDatabase);
  try {
    const { id } = await context.params;
    // Con cobros activados, cada auditoría solo la puede ver quien la creó.
    if (!ownsJob(access.user, await store.getJob(id).catch(() => null))) return send(notFound);
    return send(await getAudit(store, id));
  } catch (error) {
    return send(failure(error));
  }
}
