import test from "node:test";
import assert from "node:assert/strict";
import {
  closePosition, interpretTradeResponse, isTradeSuccess, isValidMt5Symbol, makeMt5ClientId, mt5BaseUrl,
  mt5Configured, mt5MaxLots, mt5MaxSpreadBps, placeMarketOrder, spreadBps, validateProtection, validateVolume, Mt5Error,
} from "./mt5.js";

const spec = { minVolume: 0.01, maxVolume: 50, volumeStep: 0.01 };
const env = { MT5_API_TOKEN: "t", MT5_ACCOUNT_ID: "acc-1" };

test("configuration helpers", () => {
  assert.equal(mt5Configured({}), false);
  assert.equal(mt5Configured(env), true);
  assert.equal(mt5BaseUrl({}), "https://mt-client-api-v1.new-york.agiliumtrade.ai");
  assert.equal(mt5BaseUrl({ MT5_API_BASE_URL: "https://bridge.example.com/" }), "https://bridge.example.com");
  assert.throws(() => mt5BaseUrl({ MT5_API_BASE_URL: "http://insecure.example.com" }), (e: unknown) => e instanceof Mt5Error && e.code === "MT5_BASE_URL_INVALID");
  assert.equal(mt5MaxLots({}), 0.1);
  assert.equal(mt5MaxLots({ MT5_MAX_LOTS: "0.5" }), 0.5);
  assert.equal(mt5MaxLots({ MT5_MAX_LOTS: "-3" }), 0.1);
  assert.equal(mt5MaxLots({ MT5_MAX_LOTS: "9999" }), 100);
  assert.equal(mt5MaxSpreadBps({}), 30);
  assert.equal(mt5MaxSpreadBps({ MT5_MAX_SPREAD_BPS: "9999" }), 500);
});

test("symbol validation", () => {
  for (const ok of ["EURUSD", "XAUUSD", "EURUSD.m", "US30", "BTCUSD#"]) assert.equal(isValidMt5Symbol(ok), true, ok);
  for (const bad of ["", "EU", "EUR/USD", "EURUSD;DROP", "A".repeat(30), 5, null]) assert.equal(isValidMt5Symbol(bad), false, String(bad));
});

test("volume validation enforces broker limits, app cap and step", () => {
  assert.equal(validateVolume(0.05, spec, 0.1).ok, true);
  assert.deepEqual(validateVolume(0.001, spec, 0.1).ok ? null : (validateVolume(0.001, spec, 0.1) as { code: string }).code, "VOLUME_BELOW_MINIMUM");
  const above = validateVolume(60, spec, 100);
  assert.equal(above.ok === false && above.code, "VOLUME_ABOVE_MAXIMUM");
  const cap = validateVolume(0.5, spec, 0.1);
  assert.equal(cap.ok === false && cap.code, "VOLUME_ABOVE_APP_LIMIT");
  const step = validateVolume(0.015, spec, 0.1);
  assert.equal(step.ok === false && step.code, "VOLUME_STEP_INVALID");
  const bad = validateVolume(Number.NaN, spec, 0.1);
  assert.equal(bad.ok === false && bad.code, "INVALID_VOLUME");
  assert.equal(validateVolume(0.07, spec, 0.1).ok, true); // float step tolerance
});

test("protection requires a stop-loss on the correct side", () => {
  assert.equal(validateProtection("BUY", 1.1, 1.09, 1.12).ok, true);
  assert.equal(validateProtection("SELL", 1.1, 1.11, 1.08).ok, true);
  assert.equal(validateProtection("BUY", 1.1, 1.11, null).ok, false);
  assert.equal(validateProtection("SELL", 1.1, 1.09, null).ok, false);
  assert.equal(validateProtection("BUY", 1.1, 0, null).ok, false);
  assert.equal(validateProtection("BUY", 1.1, 1.09, 1.05).ok, false);
  assert.equal(validateProtection("SELL", 1.1, 1.11, 1.2).ok, false);
});

test("spread in basis points", () => {
  assert.ok(Math.abs(spreadBps(1.0999, 1.1001) - 1.818) < 0.01);
  assert.equal(spreadBps(0, 0), Number.POSITIVE_INFINITY);
});

test("client id is sanitised, stable and bounded", () => {
  assert.equal(makeMt5ClientId("abc-12345-xyz"), "JPabc12345xyz");
  assert.equal(makeMt5ClientId("a".repeat(60)).length, 24);
  assert.throws(() => makeMt5ClientId("short"), (e: unknown) => e instanceof Mt5Error && e.code === "INVALID_CLIENT_ORDER_ID");
});

test("trade response interpretation", () => {
  assert.equal(isTradeSuccess({ numericCode: 10009 }), true);
  assert.equal(isTradeSuccess({ stringCode: "TRADE_RETCODE_DONE" }), true);
  assert.equal(isTradeSuccess({ stringCode: "TRADE_RETCODE_NO_MONEY", numericCode: 10019 }), false);
  assert.deepEqual(interpretTradeResponse(200, { stringCode: "TRADE_RETCODE_DONE", orderId: "11", positionId: 22 }),
    { outcome: "FILLED", code: "TRADE_RETCODE_DONE", orderId: "11", positionId: "22" });
  const rejected = interpretTradeResponse(200, { stringCode: "TRADE_RETCODE_NO_MONEY", message: "No money" });
  assert.equal(rejected.outcome, "REJECTED");
  assert.equal(interpretTradeResponse(400, { message: "bad" }).outcome, "REJECTED");
  assert.equal(interpretTradeResponse(500, null).outcome, "UNKNOWN");
  assert.equal(interpretTradeResponse(504, null).outcome, "UNKNOWN");
  assert.equal(interpretTradeResponse(408, null).outcome, "UNKNOWN");
  // A success code on a non-2xx status must not be treated as filled.
  assert.equal(interpretTradeResponse(400, { stringCode: "TRADE_RETCODE_DONE" }).outcome, "REJECTED");
});

function withFetch<T>(impl: typeof fetch, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  return run().finally(() => { globalThis.fetch = original; });
}

test("placeMarketOrder sends the MetaApi trade payload with auth header", async () => {
  let seen: { url: string; init: RequestInit } | null = null;
  const outcome = await withFetch((async (url: string | URL | Request, init?: RequestInit) => {
    seen = { url: String(url), init: init ?? {} };
    return new Response(JSON.stringify({ numericCode: 10009, stringCode: "TRADE_RETCODE_DONE", orderId: "9", positionId: "9" }), { status: 200 });
  }) as typeof fetch, () => placeMarketOrder(env, { symbol: "EURUSD", side: "BUY", volume: 0.05, stopLoss: 1.09, takeProfit: 1.12, clientId: "JPabc12345xyz" }));
  assert.equal(outcome.outcome, "FILLED");
  assert.ok(seen);
  const call = seen as { url: string; init: RequestInit };
  assert.equal(call.url, "https://mt-client-api-v1.new-york.agiliumtrade.ai/users/current/accounts/acc-1/trade");
  assert.equal((call.init.headers as Record<string, string>)["auth-token"], "t");
  const sent = JSON.parse(String(call.init.body)) as Record<string, unknown>;
  assert.equal(sent.actionType, "ORDER_TYPE_BUY");
  assert.equal(sent.stopLoss, 1.09);
  assert.equal(sent.takeProfit, 1.12);
  assert.equal(sent.clientId, "JPabc12345xyz");
});

test("network failure and 5xx become UNKNOWN, never a silent retry", async () => {
  let calls = 0;
  const input = { symbol: "EURUSD", side: "SELL" as const, volume: 0.01, stopLoss: 1.2, takeProfit: null, clientId: "JPabc12345xyz" };
  const net = await withFetch((async () => { calls++; throw new Error("boom"); }) as typeof fetch, () => placeMarketOrder(env, input));
  assert.deepEqual(net, { outcome: "UNKNOWN", code: "MT5_UNREACHABLE" });
  const server = await withFetch((async () => { calls++; return new Response("{}", { status: 502 }); }) as typeof fetch, () => placeMarketOrder(env, input));
  assert.equal(server.outcome, "UNKNOWN");
  assert.equal(calls, 2);
});

test("unconfigured adapter refuses to trade", async () => {
  await assert.rejects(() => placeMarketOrder({}, { symbol: "EURUSD", side: "BUY", volume: 0.01, stopLoss: 1, takeProfit: null, clientId: "JPabc12345xyz" }),
    (e: unknown) => e instanceof Mt5Error && e.code === "MT5_NOT_CONFIGURED");
});

test("closePosition validates the id before any network call", () => {
  assert.throws(() => closePosition(env, "1; DROP"), (e: unknown) => e instanceof Mt5Error && e.code === "INVALID_POSITION_ID");
});
