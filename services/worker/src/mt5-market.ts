// MT5 historical candles via the MetaApi market-data API. That API lives on a different hostname than the
// trading API, so it has its own optional base URL (MT5_MARKET_DATA_BASE_URL).
import { Mt5Error, mt5BaseUrl, mt5Configured, type Mt5Env } from "./mt5.js";

export interface Mt5MarketEnv extends Mt5Env {
  MT5_MARKET_DATA_BASE_URL?: string;
}

const DEFAULT_MARKET_DATA_URL = "https://mt-market-data-client-api-v1.new-york.agiliumtrade.ai";
const TIMEOUT_MS = 15_000;

/** Intervals the app uses everywhere (same set as the Binance/Bitget candle route). */
export const MT5_TIMEFRAMES: ReadonlySet<string> = new Set(["1m", "5m", "15m", "1h", "4h"]);

export function isMt5Interval(value: string): boolean {
  return MT5_TIMEFRAMES.has(value);
}

/** Same shape as /v1/market/candles so a chart can consume either venue: time in ms, prices as strings. */
export interface Mt5Candle { time: number; open: string; high: string; low: string; close: string; volume: string }

export function normalizeCandles(data: unknown): Mt5Candle[] {
  if (!Array.isArray(data)) return [];
  const out: Mt5Candle[] = [];
  for (const item of data) {
    if (item === null || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const time = typeof r.time === "string" ? Date.parse(r.time) : Number.NaN;
    const [open, high, low, close] = [r.open, r.high, r.low, r.close].map((v) => (typeof v === "number" ? v : Number(v)));
    if (!Number.isFinite(time) || ![open, high, low, close].every((v) => typeof v === "number" && Number.isFinite(v) && v > 0)) continue;
    const volume = Number(r.tickVolume ?? r.volume ?? 0);
    out.push({ time, open: String(open), high: String(high), low: String(low), close: String(close), volume: String(Number.isFinite(volume) ? volume : 0) });
  }
  return out.sort((a, b) => a.time - b.time);
}

export async function getCandles(env: Mt5MarketEnv, symbol: string, interval: string, limit: number): Promise<Mt5Candle[]> {
  if (!mt5Configured(env)) throw new Mt5Error("MT5_NOT_CONFIGURED", "MT5_API_TOKEN and MT5_ACCOUNT_ID are not configured as Worker secrets.", 503);
  if (!isMt5Interval(interval)) throw new Mt5Error("INVALID_INTERVAL", "Unsupported interval.", 400);
  const count = Math.min(500, Math.max(20, Math.trunc(limit) || 60));
  const base = mt5BaseUrl({ MT5_API_BASE_URL: env.MT5_MARKET_DATA_BASE_URL ?? DEFAULT_MARKET_DATA_URL });
  const url = base + "/users/current/accounts/" + encodeURIComponent(env.MT5_ACCOUNT_ID!) + "/historical-market-data/symbols/" +
    encodeURIComponent(symbol) + "/timeframes/" + interval + "/candles?limit=" + count;
  let response: Response;
  try {
    response = await fetch(url, { headers: { "auth-token": env.MT5_API_TOKEN!, accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new Mt5Error("MT5_UNREACHABLE", "The MT5 market-data service did not respond in time.", 504);
  }
  if (response.status === 401 || response.status === 403) throw new Mt5Error("MT5_AUTH_FAILED", "The MT5 bridge rejected the API token.", 502);
  if (response.status === 404) throw new Mt5Error("MT5_NOT_FOUND", "The MT5 account or symbol was not found.", 404);
  if (response.status === 429) throw new Mt5Error("MT5_RATE_LIMITED", "The MT5 bridge is rate limiting requests.", 429);
  if (!response.ok) throw new Mt5Error("MT5_UPSTREAM_ERROR", "The MT5 market-data service returned HTTP " + response.status + ".", 502);
  let data: unknown = null;
  try { data = await response.json(); } catch { data = null; }
  const candles = normalizeCandles(data);
  if (candles.length < 2) throw new Mt5Error("MT5_CANDLES_INSUFFICIENT", "Not enough candles returned for " + symbol + " (market closed or symbol has no history).", 502);
  return candles;
}
