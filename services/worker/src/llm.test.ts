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

