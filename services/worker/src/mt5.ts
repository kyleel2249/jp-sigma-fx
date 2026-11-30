// MetaTrader 5 adapter. Talks to a MetaApi-compatible REST API (MetaApi cloud, or a self-hosted bridge that
// exposes the same /users/current/accounts/{id}/... paths). A Cloudflare Worker cannot speak the MT5 terminal
// protocol directly, so a bridge is required. Credentials are Worker secrets and never leave the server.

export interface Mt5Env {
  MT5_API_BASE_URL?: string;
  MT5_API_TOKEN?: string;
  MT5_ACCOUNT_ID?: string;
  MT5_MAX_LOTS?: string;
  MT5_MAX_SPREAD_BPS?: string;
  MT5_PROVIDER?: string;
  MT5_MARKET_DATA_BASE_URL?: string;
  SELF_HOSTED_MT5_BASE_URL?: string;
  SELF_HOSTED_MT5_TOKEN?: string;
  SELF_HOSTED_MT5_ACCOUNT_ID?: string;
  MT5_ACTIVE_PROVIDER?: string;
}

export type Mt5Provider = "METAAPI" | "SELF_HOSTED";

export function normalizeMt5Provider(value: unknown): Mt5Provider | null {
  return value === "METAAPI" || value === "SELF_HOSTED" ? value : null;
}

export function defaultMt5Provider(env: Mt5Env): Mt5Provider {
  return normalizeMt5Provider(env.MT5_PROVIDER) ?? "METAAPI";
}

/** Resolve either credential set into the existing adapter contract without mixing account credentials. */
export function mt5ProviderEnv<T extends Mt5Env>(env: T, provider: Mt5Provider): T & Mt5Env {
  if (provider === "SELF_HOSTED") return {
    ...env,
    MT5_API_BASE_URL: env.SELF_HOSTED_MT5_BASE_URL,
    MT5_API_TOKEN: env.SELF_HOSTED_MT5_TOKEN,
    MT5_ACCOUNT_ID: env.SELF_HOSTED_MT5_ACCOUNT_ID,
    MT5_ACTIVE_PROVIDER: provider,
  } as T & Mt5Env;
  return { ...env, MT5_ACTIVE_PROVIDER: provider } as T & Mt5Env;
}

export function mt5ProviderConfigured(env: Mt5Env, provider: Mt5Provider): boolean {
  const resolved = mt5ProviderEnv(env, provider);
  return Boolean(resolved.MT5_API_TOKEN && resolved.MT5_ACCOUNT_ID && (provider !== "SELF_HOSTED" || resolved.MT5_API_BASE_URL));
}

export class Mt5Error extends Error {
  constructor(public code: string, message: string, public status = 502) {
    super(message);
  }
}

const DEFAULT_BASE_URL = "https://mt-client-api-v1.new-york.agiliumtrade.ai";
const DEFAULT_MARKET_DATA_BASE_URL = "https://mt-market-data-client-api-v1.new-york.agiliumtrade.ai";
const REQUEST_TIMEOUT_MS = 10_000;

export function mt5Configured(env: Mt5Env): boolean {
  return Boolean(env.MT5_API_TOKEN && env.MT5_ACCOUNT_ID && (env.MT5_ACTIVE_PROVIDER !== "SELF_HOSTED" || env.MT5_API_BASE_URL));
}

export function mt5BaseUrl(env: Mt5Env): string {
  const raw = (env.MT5_API_BASE_URL ?? DEFAULT_BASE_URL).trim().replace(/\/+$/, "");
  if (!/^https:\/\/[A-Za-z0-9.-]+(:\d{2,5})?(\/[A-Za-z0-9._~\/-]*)?$/.test(raw)) {
    throw new Mt5Error("MT5_BASE_URL_INVALID", "MT5_API_BASE_URL must be an https URL.", 503);
  }
  return raw;
}

/** Hard per-order lot cap enforced by this app regardless of broker limits. Default 0.10, max 100. */
export function mt5MaxLots(env: Mt5Env): number {
  const value = Number.parseFloat(env.MT5_MAX_LOTS ?? "");
  if (!Number.isFinite(value) || value <= 0) return 0.1;
  return Math.min(value, 100);
}

/** Maximum bid/ask spread (basis points of mid) allowed at order time. Default 30, range 1-500. */
export function mt5MaxSpreadBps(env: Mt5Env): number {
  const value = Number.parseFloat(env.MT5_MAX_SPREAD_BPS ?? "");
  if (!Number.isFinite(value) || value <= 0) return 30;
  return Math.min(Math.max(value, 1), 500);
}

export function isValidMt5Symbol(symbol: unknown): symbol is string {
  return typeof symbol === "string" && /^[A-Za-z0-9._#-]{3,24}$/.test(symbol);
}

function toNumber(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? n : null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

// ---------- pure validation helpers ----------

export interface Mt5SymbolSpec {
  symbol: string;
  minVolume: number;
  maxVolume: number;
  volumeStep: number;
  contractSize: number | null;
  tickSize: number | null;
  digits: number | null;
  profitCurrency: string | null;
  baseCurrency: string | null;
}

export type Check = { ok: true } | { ok: false; code: string; reason: string };

export function validateVolume(
  volume: number,
  spec: Pick<Mt5SymbolSpec, "minVolume" | "maxVolume" | "volumeStep">,
  maxLots: number,
): (Check & { ok: true; volume: number }) | { ok: false; code: string; reason: string } {
  if (!Number.isFinite(volume) || volume <= 0) return { ok: false, code: "INVALID_VOLUME", reason: "Volume must be a positive number of lots." };
  if (!(spec.volumeStep > 0)) return { ok: false, code: "SYMBOL_SPEC_INVALID", reason: "The broker returned an invalid volume step." };
  if (volume < spec.minVolume - 1e-9) return { ok: false, code: "VOLUME_BELOW_MINIMUM", reason: "Minimum volume for this symbol is " + spec.minVolume + " lots." };
  if (volume > spec.maxVolume + 1e-9) return { ok: false, code: "VOLUME_ABOVE_MAXIMUM", reason: "Maximum volume for this symbol is " + spec.maxVolume + " lots." };
  if (volume > maxLots + 1e-9) return { ok: false, code: "VOLUME_ABOVE_APP_LIMIT", reason: "The app's per-order limit is " + maxLots + " lots (MT5_MAX_LOTS)." };
  const steps = (volume - spec.minVolume) / spec.volumeStep;
  if (Math.abs(steps - Math.round(steps)) > 1e-6) return { ok: false, code: "VOLUME_STEP_INVALID", reason: "Volume must be a multiple of " + spec.volumeStep + " lots." };
  return { ok: true, volume: Number(volume.toFixed(8)) };
}

/** A stop-loss is mandatory. For BUY: stop < entry < take-profit. For SELL: take-profit < entry < stop. */
export function validateProtection(side: "BUY" | "SELL", entry: number, stopLoss: number, takeProfit: number | null): Check {
  if (!Number.isFinite(entry) || entry <= 0) return { ok: false, code: "NO_REFERENCE_PRICE", reason: "No valid reference price." };
  if (!Number.isFinite(stopLoss) || stopLoss <= 0) return { ok: false, code: "STOP_LOSS_REQUIRED", reason: "A valid stop-loss price is required." };
  if (side === "BUY" ? stopLoss >= entry : stopLoss <= entry) {
    return { ok: false, code: "STOP_ON_WRONG_SIDE", reason: "The stop-loss must be " + (side === "BUY" ? "below" : "above") + " the entry price." };
  }
  if (takeProfit !== null) {
    if (!Number.isFinite(takeProfit) || takeProfit <= 0) return { ok: false, code: "INVALID_TAKE_PROFIT", reason: "Take-profit must be a positive price." };
    if (side === "BUY" ? takeProfit <= entry : takeProfit >= entry) {
      return { ok: false, code: "TARGET_ON_WRONG_SIDE", reason: "The take-profit must be " + (side === "BUY" ? "above" : "below") + " the entry price." };
    }
  }
  return { ok: true };
}

export function spreadBps(bid: number, ask: number): number {
  const mid = (ask + bid) / 2;
  return mid > 0 ? ((ask - bid) / mid) * 10_000 : Number.POSITIVE_INFINITY;
}

export function makeMt5ClientId(clientOrderId: string): string {
  const cleaned = clientOrderId.replace(/[^A-Za-z0-9]/g, "");
  if (cleaned.length < 8) throw new Mt5Error("INVALID_CLIENT_ORDER_ID", "clientOrderId needs at least 8 letters or digits.", 400);
  return ("JP" + cleaned).slice(0, 24);
}

const SUCCESS_STRING_CODES = new Set(["TRADE_RETCODE_DONE", "TRADE_RETCODE_PLACED", "TRADE_RETCODE_DONE_PARTIAL"]);
const SUCCESS_NUMERIC_CODES = new Set([10008, 10009, 10010]);

export function isTradeSuccess(data: unknown): boolean {
  const record = asRecord(data);
  const numeric = toNumber(record.numericCode);
  if (numeric !== null && SUCCESS_NUMERIC_CODES.has(numeric)) return true;
  return typeof record.stringCode === "string" && SUCCESS_STRING_CODES.has(record.stringCode);
}

export type Mt5TradeOutcome =
  | { outcome: "FILLED"; code: string; orderId: string | null; positionId: string | null }
  | { outcome: "REJECTED"; code: string; message: string }
  | { outcome: "UNKNOWN"; code: string };

/** 2xx + success retcode = FILLED. 5xx/408/504 = result uncertain (UNKNOWN, never blindly retried). Otherwise REJECTED. */
export function interpretTradeResponse(status: number, data: unknown): Mt5TradeOutcome {
  if (status >= 500 || status === 408) return { outcome: "UNKNOWN", code: "HTTP_" + status };
  const record = asRecord(data);
  const stringCode = typeof record.stringCode === "string" ? record.stringCode : null;
  if (status >= 200 && status < 300 && isTradeSuccess(data)) {
    const orderId = record.orderId === undefined || record.orderId === null ? null : String(record.orderId);
    const positionId = record.positionId === undefined || record.positionId === null ? null : String(record.positionId);
    return { outcome: "FILLED", code: stringCode ?? "OK", orderId, positionId };
  }
  const message = typeof record.message === "string" ? record.message.slice(0, 160) : "The broker rejected the request.";
  return { outcome: "REJECTED", code: stringCode ?? "HTTP_" + status, message };
}

// ---------- HTTP ----------

async function request(env: Mt5Env, method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; data: unknown }> {
  if (!mt5Configured(env)) throw new Mt5Error("MT5_NOT_CONFIGURED", "MT5_API_TOKEN and MT5_ACCOUNT_ID are not configured as Worker secrets.", 503);
  const url = mt5BaseUrl(env) + "/users/current/accounts/" + encodeURIComponent(env.MT5_ACCOUNT_ID!) + path;
  const headers: Record<string, string> = { "auth-token": env.MT5_API_TOKEN!, accept: "application/json" };
  if (body !== undefined) headers["content-type"] = "application/json";
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Mt5Error("MT5_UNREACHABLE", "The MT5 bridge did not respond in time.", 504);
  }
  let data: unknown = null;
  try { data = await response.json(); } catch { data = null; }
  return { status: response.status, data };
}

async function readJson(env: Mt5Env, path: string): Promise<unknown> {
  const { status, data } = await request(env, "GET", path);
  if (status === 401 || status === 403) throw new Mt5Error("MT5_AUTH_FAILED", "The MT5 bridge rejected the API token.", 502);
  if (status === 404) throw new Mt5Error("MT5_NOT_FOUND", "The MT5 account or symbol was not found.", 404);
  if (status === 429) throw new Mt5Error("MT5_RATE_LIMITED", "The MT5 bridge is rate limiting requests.", 429);
  if (status < 200 || status >= 300) throw new Mt5Error("MT5_UPSTREAM_ERROR", "The MT5 bridge returned HTTP " + status + ".", 502);
  return data;
}

// ---------- read endpoints ----------

export interface Mt5Account {
  platform: string | null;
  broker: string | null;
  server: string | null;
  currency: string | null;
  balance: number;
  equity: number;
  freeMargin: number | null;
  leverage: number | null;
  tradeAllowed: boolean;
  investorMode: boolean;
  loginMasked: string | null;
}

export async function getAccountInformation(env: Mt5Env): Promise<Mt5Account> {
  const record = asRecord(await readJson(env, "/account-information"));
  const balance = toNumber(record.balance);
  const equity = toNumber(record.equity);
  if (balance === null || equity === null) throw new Mt5Error("MT5_ACCOUNT_INVALID", "The bridge returned incomplete account information.", 502);
  const login = record.login === undefined || record.login === null ? null : String(record.login);
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    platform: str(record.platform),
    broker: str(record.broker),
    server: str(record.server),
    currency: str(record.currency),
    balance,
    equity,
    freeMargin: toNumber(record.freeMargin),
    leverage: toNumber(record.leverage),
    tradeAllowed: record.tradeAllowed !== false,
    investorMode: record.investorMode === true,
    loginMasked: login && login.length > 3 ? "*".repeat(login.length - 3) + login.slice(-3) : login,
  };
}

export async function getSymbolSpecification(env: Mt5Env, symbol: string): Promise<Mt5SymbolSpec> {
  const record = asRecord(await readJson(env, "/symbols/" + encodeURIComponent(symbol) + "/specification"));
  const minVolume = toNumber(record.minVolume);
  const maxVolume = toNumber(record.maxVolume);
  const volumeStep = toNumber(record.volumeStep);
  if (minVolume === null || maxVolume === null || volumeStep === null) {
    throw new Mt5Error("SYMBOL_SPEC_INVALID", "The broker returned an incomplete specification for " + symbol + ".", 502);
  }
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    symbol,
    minVolume,
    maxVolume,
    volumeStep,
    contractSize: toNumber(record.contractSize),
    tickSize: toNumber(record.tickSize),
    digits: toNumber(record.digits),
    profitCurrency: str(record.profitCurrency),
    baseCurrency: str(record.baseCurrency),
  };
}

export interface Mt5Price { symbol: string; bid: number; ask: number; time: string | null; ageMs: number | null }

export async function getSymbolPrice(env: Mt5Env, symbol: string): Promise<Mt5Price> {
  const record = asRecord(await readJson(env, "/symbols/" + encodeURIComponent(symbol) + "/current-price?keepSubscription=true"));
  const bid = toNumber(record.bid);
  const ask = toNumber(record.ask);
  if (bid === null || ask === null || bid <= 0 || ask <= 0 || ask < bid) {
    throw new Mt5Error("MT5_PRICE_INVALID", "The bridge returned no valid quote for " + symbol + ".", 502);
  }
  const time = typeof record.time === "string" ? record.time : null;
  const parsed = time ? Date.parse(time) : Number.NaN;
  return { symbol, bid, ask, time, ageMs: Number.isFinite(parsed) ? Date.now() - parsed : null };
}

export interface Mt5Position {
  id: string;
  symbol: string;
  side: "BUY" | "SELL";
  volume: number;
  openPrice: number | null;
  currentPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  profit: number | null;
  clientId: string | null;
  time: string | null;
}

export async function getPositions(env: Mt5Env): Promise<Mt5Position[]> {
  const data = await readJson(env, "/positions");
  if (!Array.isArray(data)) throw new Mt5Error("MT5_POSITIONS_INVALID", "The bridge returned an invalid positions payload.", 502);
  const positions: Mt5Position[] = [];
  for (const item of data) {
    const r = asRecord(item);
    const volume = toNumber(r.volume);
    if (r.id === undefined || r.id === null || typeof r.symbol !== "string" || volume === null) continue;
    positions.push({
      id: String(r.id),
      symbol: r.symbol,
      side: r.type === "POSITION_TYPE_SELL" ? "SELL" : "BUY",
      volume,
      openPrice: toNumber(r.openPrice),
      currentPrice: toNumber(r.currentPrice),
      stopLoss: toNumber(r.stopLoss),
      takeProfit: toNumber(r.takeProfit),
      profit: toNumber(r.profit),
      clientId: typeof r.clientId === "string" ? r.clientId : null,
      time: typeof r.time === "string" ? r.time : null,
    });
  }
  return positions;
}

// ---------- broker-native market data ----------

export interface Mt5Candle {
  symbol: string;
  timeframe: string;
  time: string;
  brokerTime?: string;
  open: number;
  high: number;
  low: number;
  close: number;
  tickVolume?: number;
  volume?: number;
  spread?: number;
}

const ALLOWED_TIMEFRAMES = new Set(["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w", "1mn"]);

function marketDataBaseUrl(env: Mt5Env): string {
  if (env.MT5_ACTIVE_PROVIDER === "SELF_HOSTED") return mt5BaseUrl(env);
  let raw = (env.MT5_MARKET_DATA_BASE_URL ?? DEFAULT_MARKET_DATA_BASE_URL).trim();
  while (raw.endsWith("/")) raw = raw.slice(0, -1);
  let parsed: URL;
  try { parsed = new URL(raw); } catch { throw new Mt5Error("MT5_MARKET_DATA_URL_INVALID", "MT5_MARKET_DATA_BASE_URL must be an https URL.", 503); }
  if (parsed.protocol !== "https:" || !parsed.hostname) throw new Mt5Error("MT5_MARKET_DATA_URL_INVALID", "MT5_MARKET_DATA_BASE_URL must be an https URL.", 503);
  return raw;
}

async function readJsonAt(env: Mt5Env, baseUrl: string, path: string): Promise<unknown> {
  if (!mt5Configured(env)) throw new Mt5Error("MT5_NOT_CONFIGURED", "The selected MT5 provider is not configured.", 503);
  const base = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  let response: Response;
  try {
    response = await fetch(base + "/users/current/accounts/" + encodeURIComponent(env.MT5_ACCOUNT_ID!) + path, {
      method: "GET",
      headers: { "auth-token": env.MT5_API_TOKEN!, accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Mt5Error("MT5_UNREACHABLE", "The selected MT5 market-data endpoint did not respond.", 504);
  }
  let data: unknown = null;
  try { data = await response.json(); } catch { /* invalid upstream body */ }
  if (response.status === 401 || response.status === 403) throw new Mt5Error("MT5_AUTH_FAILED", "The MT5 provider rejected its API token.", 502);
  if (response.status === 404) throw new Mt5Error("MT5_NOT_FOUND", "The MT5 account, symbol or timeframe was not found.", 404);
  if (response.status === 429) throw new Mt5Error("MT5_RATE_LIMITED", "The MT5 provider is rate limiting requests.", 429);
  if (response.status < 200 || response.status >= 300) throw new Mt5Error("MT5_UPSTREAM_ERROR", "The MT5 provider returned HTTP " + response.status + ".", 502);
  return data;
}

export async function getSymbols(env: Mt5Env): Promise<string[]> {
  const data = await readJson(env, "/symbols");
  if (!Array.isArray(data)) throw new Mt5Error("MT5_SYMBOLS_INVALID", "The provider returned an invalid symbols list.", 502);
  return data.filter((symbol): symbol is string => typeof symbol === "string" && isValidMt5Symbol(symbol)).slice(0, 5000);
}

export async function getHistoricalCandles(env: Mt5Env, symbol: string, timeframe: string, limit = 100): Promise<Mt5Candle[]> {
  if (!isValidMt5Symbol(symbol)) throw new Mt5Error("INVALID_SYMBOL", "Invalid broker symbol.", 400);
  if (!ALLOWED_TIMEFRAMES.has(timeframe)) throw new Mt5Error("INVALID_TIMEFRAME", "Unsupported MT5 timeframe.", 400);
  const boundedLimit = Math.max(2, Math.min(Math.trunc(limit), 500));
  const path = "/historical-market-data/symbols/" + encodeURIComponent(symbol) + "/timeframes/" + timeframe + "/candles?limit=" + boundedLimit;
  const data = await readJsonAt(env, marketDataBaseUrl(env), path);
  if (!Array.isArray(data)) throw new Mt5Error("MT5_CANDLES_INVALID", "The provider returned an invalid candle series.", 502);
  return data.map((item): Mt5Candle | null => {
    const r = asRecord(item);
    const time = typeof r.time === "string" ? r.time : null;
    const open = toNumber(r.open), high = toNumber(r.high), low = toNumber(r.low), close = toNumber(r.close);
    if (!time || open === null || high === null || low === null || close === null || open <= 0 || high < low || low <= 0 || close <= 0) return null;
    return { symbol, timeframe, time, ...(typeof r.brokerTime === "string" ? { brokerTime: r.brokerTime } : {}), open, high, low, close,
      tickVolume: toNumber(r.tickVolume) ?? undefined, volume: (toNumber(r.volume) ?? 0) > 0 ? toNumber(r.volume)! : toNumber(r.tickVolume) ?? undefined, spread: toNumber(r.spread) ?? undefined };
  }).filter((item): item is Mt5Candle => item !== null).sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
}

export async function getCurrentCandle(env: Mt5Env, symbol: string, timeframe: string): Promise<Mt5Candle> {
  if (!isValidMt5Symbol(symbol)) throw new Mt5Error("INVALID_SYMBOL", "Invalid broker symbol.", 400);
  if (!ALLOWED_TIMEFRAMES.has(timeframe)) throw new Mt5Error("INVALID_TIMEFRAME", "Unsupported MT5 timeframe.", 400);
  const r = asRecord(await readJson(env, "/symbols/" + encodeURIComponent(symbol) + "/current-candles/" + timeframe + "?keepSubscription=true"));
  const time = typeof r.time === "string" ? r.time : null;
  const open = toNumber(r.open), high = toNumber(r.high), low = toNumber(r.low), close = toNumber(r.close);
  if (!time || open === null || high === null || low === null || close === null || open <= 0 || high < low || low <= 0 || close <= 0) {
    throw new Mt5Error("MT5_CANDLE_INVALID", "The provider returned an invalid current candle.", 502);
  }
  return { symbol, timeframe, time, ...(typeof r.brokerTime === "string" ? { brokerTime: r.brokerTime } : {}), open, high, low, close,
    tickVolume: toNumber(r.tickVolume) ?? undefined, volume: toNumber(r.volume) ?? toNumber(r.tickVolume) ?? undefined, spread: toNumber(r.spread) ?? undefined };
}

// ---------- trade endpoints ----------

async function submitTrade(env: Mt5Env, body: Record<string, unknown>): Promise<Mt5TradeOutcome> {
  try {
    const { status, data } = await request(env, "POST", "/trade", body);
    return interpretTradeResponse(status, data);
  } catch (error) {
    if (error instanceof Mt5Error && error.code === "MT5_NOT_CONFIGURED") throw error;
    // Network failure or timeout: the order may or may not have reached the broker.
    return { outcome: "UNKNOWN", code: "MT5_UNREACHABLE" };
  }
}

export interface MarketOrderInput {
  symbol: string;
  side: "BUY" | "SELL";
  volume: number;
  stopLoss: number;
  takeProfit: number | null;
  clientId: string;
}

export function placeMarketOrder(env: Mt5Env, input: MarketOrderInput): Promise<Mt5TradeOutcome> {
  return submitTrade(env, {
    actionType: input.side === "BUY" ? "ORDER_TYPE_BUY" : "ORDER_TYPE_SELL",
    symbol: input.symbol,
    volume: input.volume,
    stopLoss: input.stopLoss,
    ...(input.takeProfit !== null ? { takeProfit: input.takeProfit } : {}),
    clientId: input.clientId,
    comment: "JPSigmaFX",
  });
}

export function closePosition(env: Mt5Env, positionId: string): Promise<Mt5TradeOutcome> {
  if (!/^\d{1,20}$/.test(positionId)) throw new Mt5Error("INVALID_POSITION_ID", "Invalid position id.", 400);
  return submitTrade(env, { actionType: "POSITION_CLOSE_ID", positionId });
}
