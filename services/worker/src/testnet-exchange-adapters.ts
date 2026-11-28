import type { ExchangeVenue, LiveExchangeEnv } from "./live-exchange.js";
import { hmacSha256Base64, hmacSha256Hex, testnetBaseUrl } from "./testnet-execution.js";

export interface TestnetOrderInput {
  venue: ExchangeVenue;
  symbol: "XAUTUSDT" | "BTCUSDT" | "SOPHUSDT";
  side: "BUY" | "SELL";
  quantity: string;
  referencePrice: string;
  stopPrice: string;
  takeProfitPrice: string;
  clientOrderId: string;
  marginMode?: "isolated" | "crossed";
}

export interface TestnetOrderResult {
  venue: ExchangeVenue;
  symbol: string;
  clientOrderId: string;
  exchangeOrderId: string;
  accepted: true;
  protection: { stopLoss: "ATTACHED" | "EXCHANGE_CONFIRMED"; takeProfit: "ATTACHED" | "EXCHANGE_CONFIRMED" };
}

export class TestnetAdapterError extends Error {
  constructor(public code: string, message: string, public uncertain = false) {
    super(message);
  }
}

type Fetcher = typeof fetch;
const ALLOWED = new Set(["XAUTUSDT", "BTCUSDT", "SOPHUSDT"]);

function positive(value: string): boolean {
  return typeof value === "string" && /^(0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value) && Number(value) > 0;
}
function validProtection(input: TestnetOrderInput): boolean {
  if (![input.quantity,input.referencePrice,input.stopPrice,input.takeProfitPrice].every(positive)) return false;
  const ref = Number(input.referencePrice), sl = Number(input.stopPrice), tp = Number(input.takeProfitPrice);
  return input.side === "BUY" ? sl < ref && tp > ref : sl > ref && tp < ref;
}
function jsonRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
async function readJson(response: Response): Promise<Record<string, unknown>> {
  try { return jsonRecord(await response.json()); } catch { throw new TestnetAdapterError("INVALID_EXCHANGE_RESPONSE", "The exchange returned an unreadable response.", true); }
}
function requiredString(value: unknown, code = "EXCHANGE_REJECTED"): string {
  if (typeof value !== "string" || !value) throw new TestnetAdapterError(code, "The exchange response did not contain the required order identifier.", true);
  return value;
}

async function binanceRequest(
  env: LiveExchangeEnv, path: string, method: "GET" | "POST", params: Record<string,string>, fetcher: Fetcher,
): Promise<Record<string, unknown>> {
  const key = env.BINANCE_FUTURES_API_KEY;
  const secret = env.BINANCE_FUTURES_API_SECRET;
  if (!key || !secret) throw new TestnetAdapterError("EXCHANGE_CREDENTIALS_NOT_CONFIGURED", "Binance testnet credentials are missing.");
  const query = new URLSearchParams({ ...params, recvWindow: "5000", timestamp: String(Date.now()) }).toString();
  const signature = await hmacSha256Hex(secret, query);
  let response: Response;
  try {
    response = await fetcher(testnetBaseUrl("BINANCE", "TESTNET") + path + "?" + query + "&signature=" + signature, {
      method, headers: { "X-MBX-APIKEY": key }, signal: AbortSignal.timeout(8_000),
    });
  } catch {
    throw new TestnetAdapterError("EXCHANGE_SUBMISSION_UNKNOWN", "The Binance request outcome is uncertain; reconcile by client order ID before retrying.", true);
  }
  const data = await readJson(response);
  if (!response.ok || (typeof data.code === "number" && data.code < 0)) {
    throw new TestnetAdapterError("EXCHANGE_REJECTED", "Binance rejected the testnet order or protection request.");
  }
  return data;
}

async function bitgetRequest(
  env: LiveExchangeEnv, path: string, method: "GET" | "POST", body: Record<string, unknown> | null,
  query: string, fetcher: Fetcher,
): Promise<Record<string, unknown>> {
  const key = env.BITGET_FUTURES_API_KEY;
  const secret = env.BITGET_FUTURES_API_SECRET;
  const passphrase = env.BITGET_FUTURES_PASSPHRASE;
  if (!key || !secret || !passphrase) throw new TestnetAdapterError("EXCHANGE_CREDENTIALS_NOT_CONFIGURED", "Bitget testnet credentials are missing.");
  const timestamp = String(Date.now());
  const bodyText = body ? JSON.stringify(body) : "";
  const requestPath = path + (query ? "?" + query : "");
  const signature = await hmacSha256Base64(secret, timestamp + method + requestPath + bodyText);
  let response: Response;
  try {
    response = await fetcher("https://api.bitget.com" + requestPath, {
      method,
      headers: {
        "ACCESS-KEY": key, "ACCESS-SIGN": signature, "ACCESS-TIMESTAMP": timestamp,
        "ACCESS-PASSPHRASE": passphrase, "Content-Type": "application/json", locale: "en-US",
        paptrading: "1",
      },
      ...(body ? { body: bodyText } : {}),
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    throw new TestnetAdapterError("EXCHANGE_SUBMISSION_UNKNOWN", "The Bitget request outcome is uncertain; reconcile by client order ID before retrying.", true);
  }
  const data = await readJson(response);
  if (!response.ok || data.code !== "00000") {
    throw new TestnetAdapterError("EXCHANGE_REJECTED", "Bitget rejected the testnet order or protection request.");
  }
  return data;
}

function assertBinanceProtection(
  response: Record<string, unknown>,
  expected: { clientAlgoId: string; symbol: string; side: string; orderType: string; triggerPrice: string },
): void {
  const algoId = response.algoId;
  const validId = (typeof algoId === "number" && Number.isSafeInteger(algoId) && algoId > 0)
    || (typeof algoId === "string" && /^[1-9][0-9]*$/.test(algoId));
  if (
    !validId
    || response.algoStatus !== "NEW"
    || response.clientAlgoId !== expected.clientAlgoId
    || response.symbol !== expected.symbol
    || response.side !== expected.side
    || response.orderType !== expected.orderType
    || response.triggerPrice !== expected.triggerPrice
    || response.algoType !== "CONDITIONAL"
    || response.positionSide !== "BOTH"
  ) {
    throw new TestnetAdapterError("PROTECTION_NOT_CONFIRMED", "Binance did not return a matching, newly accepted conditional protective order.", true);
  }
}

async function submitBinance(env: LiveExchangeEnv, input: TestnetOrderInput, fetcher: Fetcher): Promise<TestnetOrderResult> {
  const mode = await binanceRequest(env, "/fapi/v1/positionSide/dual", "GET", {}, fetcher);
  if (mode.dualSidePosition !== false) throw new TestnetAdapterError("UNSUPPORTED_POSITION_MODE", "Binance must be explicitly configured in One-way Mode. The adapter will not change account settings.");
  const order = await binanceRequest(env, "/fapi/v1/order", "POST", {
    symbol: input.symbol, side: input.side, type: "MARKET", quantity: input.quantity,
    newClientOrderId: input.clientOrderId, newOrderRespType: "RESULT",
  }, fetcher);
  const exchangeOrderId = String(order.orderId ?? "");
  if (!exchangeOrderId || !["FILLED","PARTIALLY_FILLED"].includes(String(order.status))) {
    throw new TestnetAdapterError("ORDER_NOT_CONFIRMED", "Binance did not confirm a market fill. Reconcile the order before taking further action.", true);
  }
  const exitSide = input.side === "BUY" ? "SELL" : "BUY";
  const common = {
    algoType: "CONDITIONAL", symbol: input.symbol, side: exitSide, positionSide: "BOTH",
    type: "STOP_MARKET", triggerPrice: input.stopPrice, closePosition: "true",
    workingType: "MARK_PRICE", clientAlgoId: (input.clientOrderId + "SL").slice(0,36),
  };
  try {
    const stopClientAlgoId = (input.clientOrderId.slice(0, 33) + "SL").slice(0, 36);
    const takeProfitClientAlgoId = (input.clientOrderId.slice(0, 33) + "TP").slice(0, 36);
    const stop = await binanceRequest(env, "/fapi/v1/algoOrder", "POST", {
      ...common, clientAlgoId: stopClientAlgoId,
    }, fetcher);
    assertBinanceProtection(stop, {
      clientAlgoId: stopClientAlgoId, symbol: input.symbol, side: exitSide,
      orderType: "STOP_MARKET", triggerPrice: input.stopPrice,
    });
    const takeProfit = await binanceRequest(env, "/fapi/v1/algoOrder", "POST", {
      ...common, type: "TAKE_PROFIT_MARKET", triggerPrice: input.takeProfitPrice,
      clientAlgoId: takeProfitClientAlgoId,
    }, fetcher);
    assertBinanceProtection(takeProfit, {
      clientAlgoId: takeProfitClientAlgoId, symbol: input.symbol, side: exitSide,
      orderType: "TAKE_PROFIT_MARKET", triggerPrice: input.takeProfitPrice,
    });
  } catch {
    throw new TestnetAdapterError("PROTECTION_NOT_CONFIRMED", "The entry was accepted but both protective exits were not confirmed. The position requires immediate reconciliation and emergency close.", true);
  }
  return { venue:"BINANCE", symbol:input.symbol, clientOrderId:input.clientOrderId, exchangeOrderId, accepted:true,
    protection:{ stopLoss:"ATTACHED", takeProfit:"ATTACHED" } };
}

async function submitBitget(env: LiveExchangeEnv, input: TestnetOrderInput, fetcher: Fetcher): Promise<TestnetOrderResult> {
  const accounts = await bitgetRequest(env, "/api/v2/mix/account/accounts", "GET", null, "productType=USDT-FUTURES", fetcher);
  const list = Array.isArray(accounts.data) ? accounts.data as Record<string,unknown>[] : [];
  const account = list.find((item) => item.marginCoin === "USDT");
  if (!account || account.posMode !== "one_way_mode" || !["isolated","crossed"].includes(String(account.marginMode))) {
    throw new TestnetAdapterError("UNSUPPORTED_POSITION_MODE", "Bitget must report One-way Mode for the USDT futures account. The adapter will not change account settings.");
  }
  const body = {
    symbol: input.symbol, productType: "USDT-FUTURES", marginMode: String(account.marginMode),
    marginCoin: "USDT", size: input.quantity, side: input.side.toLowerCase(), orderType: "market",
    clientOid: input.clientOrderId, presetStopLossPrice: input.stopPrice,
    presetStopSurplusPrice: input.takeProfitPrice,
  };
  const result = await bitgetRequest(env, "/api/v2/mix/order/place-order", "POST", body, "", fetcher);
  const data = jsonRecord(result.data);
  const exchangeOrderId = requiredString(data.orderId ?? data.clientOid, "ORDER_NOT_CONFIRMED");
  return { venue:"BITGET", symbol:input.symbol, clientOrderId:input.clientOrderId, exchangeOrderId, accepted:true,
    protection:{ stopLoss:"ATTACHED", takeProfit:"ATTACHED" } };
}

export async function submitTestnetMarketOrder(
  env: LiveExchangeEnv, input: TestnetOrderInput, fetcher: Fetcher = fetch,
): Promise<TestnetOrderResult> {
  if (env.LIVE_EXCHANGE_ENVIRONMENT === "PRODUCTION") throw new TestnetAdapterError("PRODUCTION_LOCKED", "Production order execution is disabled.");
  if (!ALLOWED.has(input.symbol)) throw new TestnetAdapterError("UNSUPPORTED_SYMBOL", "This contract has not been individually approved for testnet execution.");
  if (!/^[A-Za-z0-9_-]{8,36}$/.test(input.clientOrderId)) throw new TestnetAdapterError("INVALID_CLIENT_ORDER_ID", "The client order ID is invalid.");
  if (!validProtection(input)) throw new TestnetAdapterError("INVALID_ORDER_PROTECTION", "Quantity, reference price, stop-loss and take-profit must be valid, and both exits must be on the correct side of the reference price.");
  return input.venue === "BINANCE"
    ? submitBinance(env, input, fetcher)
    : submitBitget(env, input, fetcher);
}
