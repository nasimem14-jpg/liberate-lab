import OpenAI from "openai";
import type { Complete } from "./agent";

let cached: { apiKey: string; client: OpenAI } | null = null;

function getClient(apiKey: string): OpenAI {
  // Un único cliente por proceso. Los reintentos los gestiona withRetry.
  if (cached?.apiKey !== apiKey) cached = { apiKey, client: new OpenAI({ apiKey, maxRetries: 0 }) };
  return cached.client;
}

export function openAiComplete(apiKey: string, model: string): Complete {
  return async (system, user, timeoutMs) => {
    const request = getClient(apiKey).chat.completions.create(
      {
        model,
        temperature: 0.1,
        max_completion_tokens: 1600,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: system },
          { role: "user", content: user }
        ]
      },
      { timeout: timeoutMs }
    );
    const data = await request.catch((error: unknown) => {
      // Marca explícita: el nombre de la clase puede perderse al compilar.
      if (error instanceof OpenAI.APIConnectionError) Object.assign(error, { code: "ETIMEDOUT" });
      throw error;
    });
    const content = data.choices?.[0]?.message?.content;
    if (typeof content !== "string") throw new SyntaxError("La IA no devolvió contenido.");
    return content;
  };
}

export const defaultModel = () => process.env.OPENAI_MODEL || "gpt-5.4-mini";
