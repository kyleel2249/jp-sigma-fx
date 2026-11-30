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
  try {
    const value: unknown = await response.json();
    if (Array.isArray(value)) return { items: value };
    return jsonRecord(value);
  } catch { throw new TestnetAdapterError("INVALID_EXCHANGE_RESPONSE", "The exchange returned an unreadable response.", true); }
}
function requiredString(value: unknown, code = "EXCHANGE_REJECTED"): string {
  if (typeof value !== "string" || !value) throw new TestnetAdapterError(code, "The exchange response did not contain the required order identifier.", true);
  return value;
}

async function binanceRequest(
  env: LiveExchangeEnv, path: string, method: "GET" | "POST" | "DELETE", params: Record<string,string>, fetcher: Fetcher,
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
  if (input.venue !== "BITGET") throw new TestnetAdapterError("UNSUPPORTED_EXCHANGE", "Only Bitget is supported.");
  if (!ALLOWED.has(input.symbol)) throw new TestnetAdapterError("UNSUPPORTED_SYMBOL", "This contract has not been individually approved for testnet execution.");
  if (!/^[A-Za-z0-9_-]{8,36}$/.test(input.clientOrderId)) throw new TestnetAdapterError("INVALID_CLIENT_ORDER_ID", "The client order ID is invalid.");
  if (!validProtection(input)) throw new TestnetAdapterError("INVALID_ORDER_PROTECTION", "Quantity, reference price, stop-loss and take-profit must be valid, and both exits must be on the correct side of the reference price.");
  return input.venue === "BINANCE"
    ? submitBinance(env, input, fetcher)
    : submitBitget(env, input, fetcher);
}


function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(jsonRecord) : [];
}
function samePrice(actual: unknown, expected: string): boolean {
  return typeof actual === "string" || typeof actual === "number" ? Number(actual) === Number(expected) : false;
}

/** Read back exchange-side state; an acknowledgement alone is never sufficient. */
export async function verifyTestnetProtection(
  env: LiveExchangeEnv, input: TestnetOrderInput, fetcher: Fetcher = fetch,
): Promise<{ positionOpen: true; stopLossConfirmed: true; takeProfitConfirmed: true }> {
  if (env.LIVE_EXCHANGE_ENVIRONMENT === "PRODUCTION") throw new TestnetAdapterError("PRODUCTION_LOCKED", "Production reconciliation is disabled.");
  if (input.venue !== "BITGET") throw new TestnetAdapterError("UNSUPPORTED_EXCHANGE", "Only Bitget is supported.");
  if (input.venue === "BINANCE") {
    const [positions, algorithms] = await Promise.all([
      binanceRequest(env, "/fapi/v2/positionRisk", "GET", { symbol: input.symbol }, fetcher),
      binanceRequest(env, "/fapi/v1/openAlgoOrders", "GET", { symbol: input.symbol }, fetcher),
    ]);
    const position = records(positions.items).find((item) => item.symbol === input.symbol && Number(item.positionAmt) !== 0);
    if (!position) throw new TestnetAdapterError("POSITION_NOT_FOUND", "Binance has no open position matching the submitted testnet order.", true);
    const exitSide = input.side === "BUY" ? "SELL" : "BUY";
    const orders = records(algorithms.items);
    const stopId = input.clientOrderId.slice(0, 33) + "SL";
    const takeProfitId = input.clientOrderId.slice(0, 33) + "TP";
    const matches = (id: string, type: string, price: string) => orders.some((item) =>
      item.clientAlgoId === id && item.symbol === input.symbol && item.side === exitSide &&
      item.positionSide === "BOTH" && item.algoStatus === "NEW" &&
      item.algoType === "CONDITIONAL" && item.orderType === type && samePrice(item.triggerPrice, price));
    if (!matches(stopId, "STOP_MARKET", input.stopPrice) || !matches(takeProfitId, "TAKE_PROFIT_MARKET", input.takeProfitPrice)) {
      throw new TestnetAdapterError("PROTECTION_NOT_CONFIRMED", "Binance position exists but persisted stop-loss and take-profit orders could not both be verified.", true);
    }
    return { positionOpen: true, stopLossConfirmed: true, takeProfitConfirmed: true };
  }
  const result = await bitgetRequest(env, "/api/v2/mix/position/single-position", "GET", null,
    "productType=USDT-FUTURES&symbol=" + encodeURIComponent(input.symbol) + "&marginCoin=USDT", fetcher);
  const position = jsonRecord(result.data);
  if (Number(position.total ?? position.available ?? 0) <= 0) throw new TestnetAdapterError("POSITION_NOT_FOUND", "Bitget has no open position matching the submitted testnet order.", true);
  if (!samePrice(position.stopLoss, input.stopPrice) || !samePrice(position.takeProfit, input.takeProfitPrice) ||
      !position.stopLossId || !position.takeProfitId) {
    throw new TestnetAdapterError("PROTECTION_NOT_CONFIRMED", "Bitget position exists but persisted stop-loss and take-profit values and IDs could not both be verified.", true);
  }
  return { positionOpen: true, stopLossConfirmed: true, takeProfitConfirmed: true };
}

/** Testnet-only close. Success is returned only after a separate flat-position read. */
export async function emergencyCloseTestnetPosition(
  env: LiveExchangeEnv, venue: ExchangeVenue, symbol: TestnetOrderInput["symbol"], fetcher: Fetcher = fetch,
): Promise<{ venue: ExchangeVenue; symbol: string; flat: true }> {
  if (env.LIVE_EXCHANGE_ENVIRONMENT === "PRODUCTION") throw new TestnetAdapterError("PRODUCTION_LOCKED", "Production emergency close is disabled.");
  if (venue !== "BITGET") throw new TestnetAdapterError("UNSUPPORTED_EXCHANGE", "Only Bitget is supported.");
  if (venue === "BINANCE") {
    const mode = await binanceRequest(env, "/fapi/v1/positionSide/dual", "GET", {}, fetcher);
    if (mode.dualSidePosition !== false) throw new TestnetAdapterError("UNSUPPORTED_POSITION_MODE", "Emergency close requires Binance One-way Mode.");
    const snapshot = await binanceRequest(env, "/fapi/v2/positionRisk", "GET", { symbol }, fetcher);
    const positionRow = records(snapshot.items).find((item) => item.symbol === symbol);
    if (!positionRow || positionRow.positionAmt === undefined) throw new TestnetAdapterError("POSITION_STATE_UNKNOWN", "Binance did not return a verifiable position row.", true);
    const amount = Number(positionRow.positionAmt);
    if (!Number.isFinite(amount)) throw new TestnetAdapterError("POSITION_STATE_UNKNOWN", "Binance position quantity is unreadable.", true);
    if (amount !== 0) {
      await binanceRequest(env, "/fapi/v1/order", "POST", {
        symbol, side: amount > 0 ? "SELL" : "BUY", type: "MARKET", quantity: String(Math.abs(amount)),
        reduceOnly: "true", newOrderRespType: "RESULT",
        newClientOrderId: ("JPS-EMERGENCY-" + Date.now()).slice(0, 36),
      }, fetcher);
    }
    const after = await binanceRequest(env, "/fapi/v2/positionRisk", "GET", { symbol }, fetcher);
    const afterRow = records(after.items).find((item) => item.symbol === symbol);
    const remaining = Number(afterRow?.positionAmt);
    if (!afterRow || afterRow.positionAmt === undefined || !Number.isFinite(remaining) || remaining !== 0) {
      throw new TestnetAdapterError("EMERGENCY_CLOSE_UNCONFIRMED", "Binance has not confirmed that the position is flat.", true);
    }
    await binanceRequest(env, "/fapi/v1/algoOpenOrders", "DELETE", { symbol }, fetcher);
    return { venue, symbol, flat: true };
  }
  const query = "productType=USDT-FUTURES&symbol=" + encodeURIComponent(symbol) + "&marginCoin=USDT";
  const before = await bitgetRequest(env, "/api/v2/mix/position/single-position", "GET", null, query, fetcher);
  const beforePosition = jsonRecord(before.data);
  if (beforePosition.total === undefined || !Number.isFinite(Number(beforePosition.total)) || Number(beforePosition.total) < 0) {
    throw new TestnetAdapterError("POSITION_STATE_UNKNOWN", "Bitget did not return a verifiable position quantity.", true);
  }
  if (Number(beforePosition.total) > 0) {
    await bitgetRequest(env, "/api/v2/mix/order/close-positions", "POST", { productType: "USDT-FUTURES", symbol }, "", fetcher);
  }
  const after = await bitgetRequest(env, "/api/v2/mix/position/single-position", "GET", null, query, fetcher);
  const afterPosition = jsonRecord(after.data);
  if (afterPosition.total === undefined || !Number.isFinite(Number(afterPosition.total)) || Number(afterPosition.total) !== 0) {
    throw new TestnetAdapterError("EMERGENCY_CLOSE_UNCONFIRMED", "Bitget has not confirmed that the position is flat.", true);
  }
  return { venue, symbol, flat: true };
}
