import test from "node:test";
import assert from "node:assert/strict";
import { DATA_PROVIDERS, DataProviderError, getDataProviderStatus, fetchProviderData } from "./data-connectors.js";

test("provider registry includes every requested data source", () => {
  const names = DATA_PROVIDERS.map((provider) => provider.name);
  for (const name of [
    "FRED", "ALPACA", "FMP", "TOKENOMIST", "ALPHAVANTAGE", "FINNHUB",
    "QUIVER", "INFURA", "COINMARKETCAP", "COINGECKO", "COINMARKETCAL", "LIQUID_TRADE",
  ]) assert.ok(names.includes(name as never), name);
});

test("provider status never exposes secret values and marks unconfigured providers", () => {
  const status = getDataProviderStatus({ FINNHUB_API_KEY: "top-secret" });
  const finnhub = status.find((item) => item.provider === "FINNHUB");
  assert.equal(finnhub?.status, "CONFIGURED");
  assert.equal(JSON.stringify(status).includes("top-secret"), false);
  assert.equal(status.find((item) => item.provider === "FRED")?.status, "NOT_CONFIGURED");
});

test("Liquid.trade remains safely disconnected without a read-only OAuth scope", async () => {
  const status = getDataProviderStatus({});
  const liquid = status.find((item) => item.provider === "LIQUID_TRADE");
  assert.equal(liquid?.status, "SAFE_MANUAL_SETUP");
  await assert.rejects(
    fetchProviderData({}, "LIQUID_TRADE", "market", new URLSearchParams()),
    (error: unknown) => error instanceof DataProviderError && error.code === "READ_ONLY_OAUTH_NOT_AVAILABLE",
  );
});

test("provider fetch rejects missing credentials and unknown resources before network access", async () => {
  await assert.rejects(
    fetchProviderData({}, "FRED", "series", new URLSearchParams()),
    (error: unknown) => error instanceof DataProviderError && error.code === "PROVIDER_NOT_CONFIGURED",
  );
  await assert.rejects(
    fetchProviderData({ FINNHUB_API_KEY: "configured" }, "FINNHUB", "orders", new URLSearchParams()),
    (error: unknown) => error instanceof DataProviderError && error.code === "UNSUPPORTED_RESOURCE",
  );
});

test("provider and symbol input validation rejects arbitrary host or malformed symbols", async () => {
  await assert.rejects(
    fetchProviderData({ FINNHUB_API_KEY: "configured" }, "FINNHUB", "quote", new URLSearchParams("symbol=https%3A%2F%2Fevil.example")),
    (error: unknown) => error instanceof DataProviderError && error.code === "INVALID_SYMBOL",
  );
  await assert.rejects(
    fetchProviderData({}, "UNKNOWN", "quote", new URLSearchParams()),
    (error: unknown) => error instanceof DataProviderError && error.code === "UNKNOWN_PROVIDER",
  );
});

test("date filters reject malformed dates before any provider network request", async () => {
  await assert.rejects(
    fetchProviderData(
      { TOKENOMIST_API_KEY: "configured" },
      "TOKENOMIST",
      "upcoming_unlocks",
      new URLSearchParams("start=2026-99-99"),
    ),
    (error: unknown) => error instanceof DataProviderError && error.code === "INVALID_DATE",
  );
  await assert.rejects(
    fetchProviderData(
      { COINMARKETCAL_API_KEY: "configured" },
      "COINMARKETCAL",
      "events",
      new URLSearchParams("from=not-a-date"),
    ),
    (error: unknown) => error instanceof DataProviderError && error.code === "INVALID_DATE",
  );
});
