import { NextRequest, NextResponse } from "next/server";
import { AGENTS } from "../../../lib/agents";
import { callAgent, errorResult, type Complete } from "../../../lib/audit/agent";
import { crawlWebsite, validateUrl, type PageEvidence } from "../../../lib/audit/crawl";
import { defaultModel, openAiComplete } from "../../../lib/audit/openai";
import { runPool } from "../../../lib/audit/pool";
import { evidenceSummary } from "../../../lib/audit/service";
import { billingMode } from "../../../lib/billing/config";
import { AGENT_CONCURRENCY, BATCH_SIZE, type AgentResult } from "../../../lib/audit/types";

export const runtime = "nodejs";
export const maxDuration = 60;

async function runAgents(complete: Complete, evidence: PageEvidence[], batchIndex: number, deadline: number) {
  const batch = AGENTS.slice(batchIndex * BATCH_SIZE, (batchIndex + 1) * BATCH_SIZE);
  const results: AgentResult[] = [];

  await runPool(batch, AGENT_CONCURRENCY, async agent => {
    try {
      results.push(await callAgent(agent, evidence, complete, deadline));
    } catch (error) {
      results.push(errorResult(agent, error));
    }
  });

  return results.sort((a, b) => a.id - b.id);
}

export async function POST(request: NextRequest) {
  // Con cobros activados esta ruta sin cuenta quedaría como puerta trasera gratuita: se cierra.
  if (billingMode().mode !== "off") {
    return NextResponse.json({ code: "LOGIN_REQUIRED", error: "Inicia sesión para analizar tu web." }, { status: 403 });
  }

  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    return NextResponse.json(
      {
        error:
          "Falta OPENAI_API_KEY. Añádela en Vercel → Settings → Environment Variables y vuelve a desplegar."
      },
      { status: 500 }
    );
  }

  const body = await request.json().catch(() => null);

  if (typeof body?.url !== "string" || !body.url.trim()) {
    return NextResponse.json(
      { error: "Introduce la URL que quieres analizar." },
      { status: 400 }
    );
  }

  let target: URL;

  try {
    target = validateUrl(body.url.trim());
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "URL no válida."
      },
      { status: 400 }
    );
  }

  const batchIndex = Number(body.batchIndex ?? 0);

  const totalBatches = Math.ceil(AGENTS.length / BATCH_SIZE);

  if (!Number.isInteger(batchIndex) || batchIndex < 0 || batchIndex >= totalBatches) {
    return NextResponse.json(
      { error: "Lote de agentes no válido." },
      { status: 400 }
    );
  }

  const model = defaultModel();
  const started = Date.now();

  try {
    const evidence = await crawlWebsite(target);

    const results = await runAgents(
      openAiComplete(apiKey, model),
      evidence,
      batchIndex,
      started + 52000
    );

    const completed = results.filter(
      result => result.status === "completed"
    ).length;

    return NextResponse.json({
      batchIndex,
      totalBatches,
      totalAgents: AGENTS.length,
      model,
      durationSeconds: Math.round((Date.now() - started) / 1000),

      auditMeta: {
        pagesExamined: evidence.length,
        completedAgents: completed,
        failedAgents: results.length - completed,
        evidenceBased: true,
        limitations: [
          "Solo se han examinado páginas HTML públicas.",
          "No se han probado interacciones, formularios ni zonas privadas.",
          "El análisis no sustituye pruebas reales de navegador, seguridad o rendimiento."
        ]
      },

      evidenceSummary: evidenceSummary(evidence),

      results
    });
  } catch (error) {
    return NextResponse.json(
      {
        error: `No se pudo completar el análisis: ${String(error).slice(0, 350)}`
      },
      { status: 500 }
    );
  }
}
