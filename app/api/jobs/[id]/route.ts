import { NextRequest, NextResponse } from "next/server";
import { getStore } from "../../../../lib/audit/db";
import { failure, getAudit, noDatabase, type Reply } from "../../../../lib/audit/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const send = (reply: Reply) => NextResponse.json(reply.body, { status: reply.status });

export async function GET(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const store = getStore();
  if (!store) return send(noDatabase);
  try {
    return send(await getAudit(store, (await context.params).id));
  } catch (error) {
    return send(failure(error));
  }
}
