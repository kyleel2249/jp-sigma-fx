import test from "node:test";
import assert from "node:assert/strict";
import { getCandles, isMt5Interval, normalizeCandles } from "./mt5-market.js";
import { Mt5Error } from "./mt5.js";

const env = { MT5_API_TOKEN: "t", MT5_ACCOUNT_ID: "acc-1" };

test("interval allow-list has no prototype leaks", () => {
  for (const ok of ["1m", "5m", "15m", "1h", "4h"]) assert.equal(isMt5Interval(ok), true);
  for (const bad of ["2m", "constructor", "__proto__", ""]) assert.equal(isMt5Interval(bad), false);
});

test("normalizeCandles sorts ascending, drops invalid rows and matches the exchange candle shape", () => {
  const rows = [
    { time: "2026-11-30T10:05:00.000Z", open: 1.1, high: 1.2, low: 1.0, close: 1.15, tickVolume: 40 },
    { time: "2026-11-30T10:00:00.000Z", open: 1.0, high: 1.1, low: 0.9, close: 1.05, volume: 12 },
    { time: "not-a-date", open: 1, high: 1, low: 1, close: 1 },
    { time: "2026-11-30T10:10:00.000Z", open: 0, high: 1, low: 1, close: 1 },
    null,
  ];
  const out = normalizeCandles(rows);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { time: Date.parse("2026-11-30T10:00:00.000Z"), open: "1", high: "1.1", low: "0.9", close: "1.05", volume: "12" });
  assert.equal(out[1]!.volume, "40");
  assert.deepEqual(normalizeCandles({}), []);
});

test("getCandles calls the market-data host with the auth token", async () => {
  const original = globalThis.fetch;
  let seen = "";
  let token = "";
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    seen = String(url);
    token = (init?.headers as Record<string, string>)["auth-token"] ?? "";
    return new Response(JSON.stringify([
      { time: "2026-11-30T10:00:00.000Z", open: 1, high: 2, low: 1, close: 2, tickVolume: 1 },
      { time: "2026-11-30T10:05:00.000Z", open: 2, high: 3, low: 2, close: 3, tickVolume: 1 },
    ]), { status: 200 });
  }) as typeof fetch;
  try {
    const candles = await getCandles(env, "EURUSD", "5m", 5);
    assert.equal(candles.length, 2);
    assert.equal(token, "t");
    assert.equal(seen, "https://mt-market-data-client-api-v1.new-york.agiliumtrade.ai/users/current/accounts/acc-1/historical-market-data/symbols/EURUSD/timeframes/5m/candles?limit=20");
  } finally { globalThis.fetch = original; }
});

test("getCandles errors are explicit", async () => {
  await assert.rejects(() => getCandles({}, "EURUSD", "5m", 60), (e: unknown) => e instanceof Mt5Error && e.code === "MT5_NOT_CONFIGURED");
  await assert.rejects(() => getCandles(env, "EURUSD", "7m", 60), (e: unknown) => e instanceof Mt5Error && e.code === "INVALID_INTERVAL");
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response("[]", { status: 200 })) as typeof fetch;
  try {
    await assert.rejects(() => getCandles(env, "EURUSD", "5m", 60), (e: unknown) => e instanceof Mt5Error && e.code === "MT5_CANDLES_INSUFFICIENT");
  } finally { globalThis.fetch = original; }
});
