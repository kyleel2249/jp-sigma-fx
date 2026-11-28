import test from "node:test";
import assert from "node:assert/strict";
import { submitTestnetMarketOrder, TestnetAdapterError } from "./testnet-exchange-adapters.js";

const binanceEnv = {
  LIVE_EXCHANGE_ENVIRONMENT: "TESTNET",
  BINANCE_FUTURES_API_KEY: "test-key",
  BINANCE_FUTURES_API_SECRET: "test-secret",
};
const bitgetEnv = {
  LIVE_EXCHANGE_ENVIRONMENT: "TESTNET",
  BITGET_FUTURES_API_KEY: "test-key",
  BITGET_FUTURES_API_SECRET: "test-secret",
  BITGET_FUTURES_PASSPHRASE: "test-pass",
};
const order = {
  venue: "BINANCE" as const, symbol: "BTCUSDT" as const, side: "BUY" as const,
  quantity: "0.001", referencePrice: "65000", stopPrice: "64000",
  takeProfitPrice: "67000", clientOrderId: "JPSownerBTC000001",
};

test("rejects malformed risk protection before making any exchange request", async () => {
  let calls = 0;
  await assert.rejects(() => submitTestnetMarketOrder(binanceEnv, { ...order, stopPrice: "66000" }, async () => {
    calls++;
    return Response.json({});
  }), (error: unknown) => error instanceof TestnetAdapterError && error.code === "INVALID_ORDER_PROTECTION");
  assert.equal(calls, 0);
});

test("production environment is always locked", async () => {
  await assert.rejects(() => submitTestnetMarketOrder({ ...binanceEnv, LIVE_EXCHANGE_ENVIRONMENT: "PRODUCTION" }, order, async () => Response.json({})),
    (error: unknown) => error instanceof TestnetAdapterError && error.code === "PRODUCTION_LOCKED");
});

test("Binance adapter requires one-way mode and attaches both conditional exits on testnet", async () => {
  const requests: Array<{ url: string; method: string }> = [];
  const result = await submitTestnetMarketOrder(binanceEnv, order, async (input, init) => {
    const url = String(input);
    requests.push({ url, method: init?.method ?? "GET" });
    if (url.includes("/positionSide/dual")) return Response.json({ dualSidePosition: false });
    if (url.includes("/fapi/v1/order?")) return Response.json({ orderId: 12345, status: "FILLED" });
    if (url.includes("/fapi/v1/algoOrder?")) {
      const params = new URL(url).searchParams;
      const isStop = params.get("type") === "STOP_MARKET";
      return Response.json({
        algoId: isStop ? 99 : 100, algoStatus: "NEW",
        clientAlgoId: params.get("clientAlgoId"), symbol: "BTCUSDT", side: "SELL",
        orderType: params.get("type"), triggerPrice: params.get("triggerPrice"),
        algoType: "CONDITIONAL", positionSide: "BOTH",
      });
    }
    return new Response("unexpected request", { status: 404 });
  });
  assert.equal(result.exchangeOrderId, "12345");
  assert.deepEqual(result.protection, { stopLoss: "ATTACHED", takeProfit: "ATTACHED" });
  assert.equal(requests.length, 4);
  assert.ok(requests.every((request) => request.url.startsWith("https://testnet.binancefuture.com/")));
  assert.ok(requests.slice(2).every((request) => request.url.includes("algoType=CONDITIONAL")));
});

test("Binance adapter rejects hedge mode without changing account settings", async () => {
  let calls = 0;
  await assert.rejects(() => submitTestnetMarketOrder(binanceEnv, order, async () => {
    calls++;
    return Response.json({ dualSidePosition: true });
  }), (error: unknown) => error instanceof TestnetAdapterError && error.code === "UNSUPPORTED_POSITION_MODE");
  assert.equal(calls, 1);
});

test("Bitget Classic Futures adapter requires one-way mode and attaches preset stop and take profit", async () => {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const result = await submitTestnetMarketOrder(bitgetEnv, { ...order, venue: "BITGET" }, async (input, init) => {
    const url = String(input);
    requests.push({ url, init });
    if (url.includes("/account/accounts")) return Response.json({ code: "00000", data: [{ marginCoin: "USDT", posMode: "one_way_mode", marginMode: "isolated" }] });
    if (url.includes("/order/place-order")) return Response.json({ code: "00000", data: { orderId: "bg-123", clientOid: "JPSownerBTC000001" } });
    return new Response("unexpected request", { status: 404 });
  });
  assert.equal(result.exchangeOrderId, "bg-123");
  assert.deepEqual(result.protection, { stopLoss: "ATTACHED", takeProfit: "ATTACHED" });
  const init = requests[1].init!;
  assert.equal((init.headers as Record<string,string>).paptrading, "1");
  const body = JSON.parse(String(init.body));
  assert.equal(body.presetStopLossPrice, "64000");
  assert.equal(body.presetStopSurplusPrice, "67000");
  assert.ok(requests.every((request) => request.url.startsWith("https://api.bitget.com/")));
});

test("Bitget adapter rejects an unknown or hedge position mode", async () => {
  await assert.rejects(() => submitTestnetMarketOrder(bitgetEnv, { ...order, venue: "BITGET" }, async () =>
    Response.json({ code: "00000", data: [{ marginCoin: "USDT", posMode: "hedge_mode" }] })),
    (error: unknown) => error instanceof TestnetAdapterError && error.code === "UNSUPPORTED_POSITION_MODE");
});

test("network failure is surfaced as uncertain and must not be blindly retried", async () => {
  await assert.rejects(() => submitTestnetMarketOrder(binanceEnv, order, async () => {
    throw new Error("socket timeout");
  }), (error: unknown) => error instanceof TestnetAdapterError && error.uncertain);
});

test("Binance adapter rejects a successful HTTP response without a confirmed protective algo order", async () => {
  let algoCalls = 0;
  await assert.rejects(() => submitTestnetMarketOrder(binanceEnv, order, async (input) => {
    const url = String(input);
    if (url.includes("/positionSide/dual")) return Response.json({ dualSidePosition: false });
    if (url.includes("/fapi/v1/order?")) return Response.json({ orderId: 12345, status: "FILLED" });
    if (url.includes("/fapi/v1/algoOrder?")) {
      algoCalls++;
      const params = new URL(url).searchParams;
      return Response.json({
        algoId: 99, algoStatus: "CANCELED",
        clientAlgoId: params.get("clientAlgoId"), symbol: "BTCUSDT", side: "SELL",
        orderType: params.get("type"), triggerPrice: params.get("triggerPrice"),
        algoType: "CONDITIONAL", positionSide: "BOTH",
      });
    }
    return new Response("unexpected request", { status: 404 });
  }), (error: unknown) => error instanceof TestnetAdapterError && error.code === "PROTECTION_NOT_CONFIRMED" && error.uncertain);
  assert.equal(algoCalls, 1);
});

test("Binance adapter rejects mismatched protective order details", async () => {
  await assert.rejects(() => submitTestnetMarketOrder(binanceEnv, order, async (input) => {
    const url = String(input);
    if (url.includes("/positionSide/dual")) return Response.json({ dualSidePosition: false });
    if (url.includes("/fapi/v1/order?")) return Response.json({ orderId: 12345, status: "FILLED" });
    if (url.includes("/fapi/v1/algoOrder?")) {
      const params = new URL(url).searchParams;
      return Response.json({
        algoId: 99, algoStatus: "NEW",
        clientAlgoId: params.get("clientAlgoId"), symbol: "ETHUSDT", side: "SELL",
        orderType: params.get("type"), triggerPrice: params.get("triggerPrice"),
        algoType: "CONDITIONAL", positionSide: "BOTH",
      });
    }
    return new Response("unexpected request", { status: 404 });
  }), (error: unknown) => error instanceof TestnetAdapterError && error.code === "PROTECTION_NOT_CONFIRMED" && error.uncertain);
});
