export type LlmProvider = "OPENAI" | "GEMINI" | "CLAUDE" | "GROK";
export type LlmTask = "MARKET_REVIEW" | "STRATEGY_REVIEW" | "RISK_REVIEW";

export interface LlmEnv {
  LLM_ENABLED?: string;
  LLM_PRIMARY_PROVIDER?: string;
  LLM_FALLBACK_PROVIDERS?: string;
  LLM_DAILY_REQUEST_LIMIT?: string;
  LLM_TIMEOUT_MS?: string;
  OPENAI_API_KEY?: string;
  OPENAI_MODEL?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  ANTHROPIC_API_KEY?: string;
  ANTHROPIC_MODEL?: string;
  GROK_API_KEY?: string;
  GROK_MODEL?: string;
}

export interface LlmInput {
  task: LlmTask;
  symbol: string;
  venue: "BINANCE" | "BITGET";
  market: { price: string; bid: string | null; ask: string | null; eventTime: string; ageMs: number };
  account: { mode: string; tradingEnabled: boolean; emergencyStop: boolean; riskLimits: Record<string, unknown> };
  question?: string;
}

export interface LlmResult {
  provider: LlmProvider;
  model: string;
  answer: string;
  fallbackUsed: boolean;
  usage?: { inputTokens?: number; outputTokens?: number };
}

const PROVIDERS: LlmProvider[] = ["OPENAI", "GEMINI", "CLAUDE", "GROK"];
const CONFIG: Record<LlmProvider, { key: keyof LlmEnv; model: keyof LlmEnv }> = {
  OPENAI: { key: "OPENAI_API_KEY", model: "OPENAI_MODEL" },
  GEMINI: { key: "GEMINI_API_KEY", model: "GEMINI_MODEL" },
  CLAUDE: { key: "ANTHROPIC_API_KEY", model: "ANTHROPIC_MODEL" },
  GROK: { key: "GROK_API_KEY", model: "GROK_MODEL" },
};

export function configuredProviders(env: LlmEnv): Array<{ provider: LlmProvider; model: string }> {
  return PROVIDERS.flatMap((provider) => {
    const config = CONFIG[provider];
    const key = env[config.key];
    const model = env[config.model];
    return typeof key === "string" && key.length > 0 && typeof model === "string" && model.length > 0
      ? [{ provider, model }]
      : [];
  });
}

export function providerOrder(env: LlmEnv): LlmProvider[] {
  const primary = PROVIDERS.includes((env.LLM_PRIMARY_PROVIDER ?? "OPENAI").toUpperCase() as LlmProvider)
    ? (env.LLM_PRIMARY_PROVIDER ?? "OPENAI").toUpperCase() as LlmProvider
    : "OPENAI";
  const configured = configuredProviders(env).map((item) => item.provider);
  const requestedFallbacks = (env.LLM_FALLBACK_PROVIDERS ?? "GEMINI,CLAUDE,GROK,OPENAI")
    .split(",").map((value) => value.trim().toUpperCase()).filter((value): value is LlmProvider =>
      PROVIDERS.includes(value as LlmProvider));
  return [primary, ...requestedFallbacks, ...configured].filter((provider, index, all) =>
    configured.includes(provider) && all.indexOf(provider) === index);
}

export function buildLlmPrompt(input: LlmInput): string {
  const question = (input.question ?? "Review the supplied market and account context.").slice(0, 1200);
  return [
    "Provide cautious, evidence-based trading analysis for JP SIGMA FX.",
    "You are an analysis-only assistant. Never place, modify, or close orders; never claim that an order was executed.",
    "The deterministic backend risk engine and emergency stop are authoritative and cannot be overridden.",
    "Use only the supplied data. Explicitly identify missing or stale data and uncertainty. Do not invent indicators, candles, news, volume, funding, or order-book depth.",
    "Write the answer in natural, plain language for a trader. Use short paragraphs and clear headings such as Market picture, Directional bias, What would change the view, and Risk warnings.",
    "Never return JSON, YAML, XML, code, a serialized object, or a machine-readable schema. Do not wrap the answer in a code block. Avoid unexplained jargon and explain technical terms briefly.",
    "State the directional bias and confidence in ordinary sentences. Separate observed facts from interpretation. Explicitly mention data source limitations and timestamps where relevant.",
    "Do not provide a guaranteed outcome or a position size. This is educational decision support, not financial advice.",
    "Task: " + input.task,
    "Instrument: " + input.symbol + " perpetual on " + input.venue,
    "Market snapshot: " + JSON.stringify(input.market),
    "Account controls and risk limits: " + JSON.stringify(input.account),
    "User question: " + question,
  ].join("\n\n");
}

function extractText(data: any): string {
  if (typeof data?.output_text === "string") return data.output_text.trim();
  const output: string[] = [];
  for (const item of Array.isArray(data?.output) ? data.output : []) {
    for (const part of Array.isArray(item?.content) ? item.content : []) {
      if (typeof part?.text === "string") output.push(part.text);
    }
  }
  if (output.length) return output.join("\n").trim();
  const choices = data?.choices;
  if (Array.isArray(choices) && typeof choices[0]?.message?.content === "string") return choices[0].message.content.trim();
  const candidates = data?.candidates;
  if (Array.isArray(candidates)) {
    return candidates.flatMap((candidate: any) => candidate?.content?.parts ?? [])
      .map((part: any) => typeof part?.text === "string" ? part.text : "").filter(Boolean).join("\n").trim();
  }
  if (Array.isArray(data?.content)) {
    return data.content.filter((part: any) => part?.type === "text" && typeof part.text === "string")
      .map((part: any) => part.text).join("\n").trim();
  }
  return "";
}

async function callProvider(provider: LlmProvider, model: string, apiKey: string, prompt: string, timeoutMs: number) {
  let url: string;
  let headers: Record<string, string>;
  let body: Record<string, unknown>;
  if (provider === "OPENAI" || provider === "GROK") {
    url = provider === "OPENAI" ? "https://api.openai.com/v1/responses" : "https://api.x.ai/v1/responses";
    headers = { authorization: "Bearer " + apiKey, "content-type": "application/json" };
    body = { model, instructions: "You are an analysis-only trading assistant. Never execute trades or override deterministic risk controls.", input: prompt, max_output_tokens: 700, store: false };
  } else if (provider === "GEMINI") {
    url = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent";
    headers = { "x-goog-api-key": apiKey, "content-type": "application/json" };
    body = { contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: 700, temperature: 0.2 } };
  } else {
    url = "https://api.anthropic.com/v1/messages";
    headers = { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" };
    body = { model, max_tokens: 700, temperature: 0.2, system: "You are an analysis-only trading assistant. Never execute trades or override deterministic risk controls.", messages: [{ role: "user", content: prompt }] };
  }

  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const raw = await response.text();
  if (!response.ok) throw new Error("PROVIDER_HTTP_" + response.status);
  let data: any;
  try { data = JSON.parse(raw); } catch { throw new Error("PROVIDER_INVALID_RESPONSE"); }
  const answer = extractText(data);
  if (!answer) throw new Error("PROVIDER_EMPTY_RESPONSE");
  const usage = data?.usage ?? data?.usageMetadata ?? {};
  return {
    answer: answer.slice(0, 12_000),
    usage: {
      ...(Number.isFinite(usage.input_tokens ?? usage.prompt_tokens ?? usage.promptTokenCount)
        ? { inputTokens: Number(usage.input_tokens ?? usage.prompt_tokens ?? usage.promptTokenCount) } : {}),
      ...(Number.isFinite(usage.output_tokens ?? usage.completion_tokens ?? usage.candidatesTokenCount)
        ? { outputTokens: Number(usage.output_tokens ?? usage.completion_tokens ?? usage.candidatesTokenCount) } : {}),
    },
  };
}

export async function analyzeWithLlm(env: LlmEnv, input: LlmInput): Promise<LlmResult> {
  if (env.LLM_ENABLED !== "true") throw new Error("LLM_DISABLED");
  const configured = new Map(configuredProviders(env).map((item) => [item.provider, item.model]));
  const order = providerOrder(env);
  if (!order.length) throw new Error("LLM_NOT_CONFIGURED");
  const timeoutMs = Math.max(2_000, Math.min(25_000, Number(env.LLM_TIMEOUT_MS) || 15_000));
  const prompt = buildLlmPrompt(input);
  let lastError = "LLM_UNAVAILABLE";
  for (const provider of order) {
    const config = CONFIG[provider];
    const apiKey = env[config.key];
    const model = configured.get(provider);
    if (typeof apiKey !== "string" || !model) continue;
    try {
      const result = await callProvider(provider, model, apiKey, prompt, timeoutMs);
      return { provider, model, ...result, fallbackUsed: provider !== order[0] };
    } catch (error) {
      lastError = error instanceof Error ? error.message : "LLM_PROVIDER_FAILED";
    }
  }
  throw new Error(lastError);
}
