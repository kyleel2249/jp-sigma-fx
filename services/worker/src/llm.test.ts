import test from "node:test";
import assert from "node:assert/strict";
import { buildLlmPrompt, configuredProviders, providerOrder } from "./llm.js";

test("provider configuration never reports providers without both key and model", () => {
  assert.deepEqual(configuredProviders({ OPENAI_API_KEY: "secret", OPENAI_MODEL: "gpt-model", GROK_API_KEY: "secret" }), [
    { provider: "OPENAI", model: "gpt-model" },
  ]);
});

test("provider order honors primary and configured fallback order", () => {
  const env = {
    OPENAI_API_KEY: "a", OPENAI_MODEL: "m1",
    GEMINI_API_KEY: "b", GEMINI_MODEL: "m2",
    GROK_API_KEY: "c", GROK_MODEL: "m3",
    LLM_PRIMARY_PROVIDER: "GROK", LLM_FALLBACK_PROVIDERS: "OPENAI,GEMINI",
  };
  assert.deepEqual(providerOrder(env), ["GROK", "OPENAI", "GEMINI"]);
});

test("analysis prompt explicitly prevents trade execution and risk override", () => {
  const prompt = buildLlmPrompt({
    task: "MARKET_REVIEW", symbol: "BTCUSDT", venue: "BINANCE",
    market: { price: "90000", bid: "89999", ask: "90001", eventTime: "2026-11-28T00:00:00Z", ageMs: 100 },
    account: { mode: "DEMO", tradingEnabled: false, emergencyStop: false, riskLimits: {} },
  });
  assert.match(prompt, /Never place, modify, or close orders/);
  assert.match(prompt, /cannot be overridden/);
  assert.match(prompt, /BTCUSDT/);
});


test("LLM calls stay disabled unless explicitly enabled", async () => {
  const { analyzeWithLlm } = await import("./llm.js");
  await assert.rejects(() => analyzeWithLlm({ LLM_ENABLED: "false" }, {
    task: "MARKET_REVIEW", symbol: "BTCUSDT", venue: "BINANCE",
    market: { price: "1", bid: null, ask: null, eventTime: "2026-11-28T00:00:00Z", ageMs: 1 },
    account: { mode: "DEMO", tradingEnabled: false, emergencyStop: false, riskLimits: {} },
  }), /LLM_DISABLED/);
});

test("provider failures fall back to the next configured provider", async () => {
  const { analyzeWithLlm } = await import("./llm.js");
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("api.openai.com")) return new Response(JSON.stringify({ error: "unavailable" }), { status: 503 });
    return Response.json({ candidates: [{ content: { parts: [{ text: "Neutral; wait for confirmation." }] } }] });
  }) as typeof fetch;
  try {
    const result = await analyzeWithLlm({
      LLM_ENABLED: "true",
      LLM_PRIMARY_PROVIDER: "OPENAI",
      LLM_FALLBACK_PROVIDERS: "GEMINI",
      OPENAI_API_KEY: "test-openai", OPENAI_MODEL: "test-openai-model",
      GEMINI_API_KEY: "test-gemini", GEMINI_MODEL: "test-gemini-model",
    }, {
      task: "MARKET_REVIEW", symbol: "BTCUSDT", venue: "BINANCE",
      market: { price: "90000", bid: null, ask: null, eventTime: "2026-11-28T00:00:00Z", ageMs: 1 },
      account: { mode: "DEMO", tradingEnabled: false, emergencyStop: false, riskLimits: {} },
    });
    assert.equal(result.provider, "GEMINI");
    assert.equal(result.fallbackUsed, true);
    assert.match(result.answer, /Neutral/);
    assert.equal(calls.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
