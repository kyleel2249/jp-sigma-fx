import { analyzeOrderFlow, FLOW_CFG, type Book, type FlowAnalysis, type FlowInputs, type FlowTrade, type Level } from "./orderflow.js";
import { fetchCandleHistory } from "./candle-history.js";
import type { Bar } from "./ta.js";

export type Venue = "BINANCE" | "BITGET";

// ---------- parsers (pure; follow the exchanges' public futures REST formats)
const num = (v: unknown): number => (typeof v === "string" || typeof v === "number" ? Number(v) : NaN);
const levels = (rows: unknown): Level[] =>
  Array.isArray(rows) ? rows.map((r) => (Array.isArray(r) ? { price: num(r[0]), qty: num(r[1]) } : { price: NaN, qty: NaN })).filter((l) => l.price > 0 && l.qty > 0) : [];

/** Binance futures /fapi/v1/depth: { bids: [["price","qty"],...], asks: [...] } */
export function parseBinanceDepth(p: unknown): Book | null {
  const o = p as { bids?: unknown; asks?: unknown } | null;
  if (!o || typeof o !== "object") return null;
  const bids = levels(o.bids), asks = levels(o.asks);
  return bids.length && asks.length ? { bids, asks } : null;
}
/** Bitget v2 mix/market/merged-depth: { code: "00000", data: { bids: [["price","qty"],...], asks: [...] } } */
export function parseBitgetDepth(p: unknown): Book | null {
  const o = p as { code?: string; data?: { bids?: unknown; asks?: unknown } } | null;
  if (!o || o.code !== "00000" || !o.data) return null;
  const bids = levels(o.data.bids), asks = levels(o.data.asks);
  return bids.length && asks.length ? { bids, asks } : null;
}
/** Binance /fapi/v1/aggTrades: [{ p, q, T, m }]. `m` = buyer is the maker, so the aggressor bought when m is false. */
export function parseBinanceAggTrades(p: unknown): FlowTrade[] {
  if (!Array.isArray(p)) return [];
  return p.map((r): FlowTrade => ({ time: num(r?.T), price: num(r?.p), qty: num(r?.q), buy: r?.m === false })).filter((t) => t.time > 0 && t.price > 0 && t.qty > 0);
}
/** Bitget v2 mix/market/fills: { code: "00000", data: [{ price, size, side, ts }] } where side is the taker's side. */
export function parseBitgetFills(p: unknown): FlowTrade[] {
  const o = p as { code?: string; data?: unknown } | null;
  if (!o || o.code !== "00000" || !Array.isArray(o.data)) return [];
  return o.data.map((r): FlowTrade => ({ time: num(r?.ts), price: num(r?.price), qty: num(r?.size), buy: String(r?.side).toLowerCase() === "buy" })).filter((t) => t.time > 0 && t.price > 0 && t.qty > 0);
}

// ---------- loader
const TFS = ["5m", "15m", "1h", "4h"] as const;
export interface LoadedFlow { inputs: FlowInputs; errors: string[] }

async function getJson(url: string, fetchImpl: typeof fetch): Promise<unknown> {
  const res = await fetchImpl(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(6000) });
  if (!res.ok) throw new Error("HTTP " + res.status);
  return res.json();
}

/** Fetches depth, recent trades and candles for five timeframes in parallel. Any single failure is recorded and the rest still returns, so the analysis can degrade instead of failing. */
export async function loadFlowInputs(venue: Venue, symbol: string, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<LoadedFlow> {
  const sym = encodeURIComponent(symbol), errors: string[] = [];
  const depthUrl = venue === "BINANCE" ? "https://fapi.binance.com/fapi/v1/depth?symbol=" + sym + "&limit=100" : "https://api.bitget.com/api/v2/mix/market/merged-depth?symbol=" + sym + "&productType=USDT-FUTURES&limit=100";
  const tradesUrl = venue === "BINANCE" ? "https://fapi.binance.com/fapi/v1/aggTrades?symbol=" + sym + "&limit=1000" : "https://api.bitget.com/api/v2/mix/market/fills?symbol=" + sym + "&productType=USDT-FUTURES&limit=100";
  const safe = async <T>(label: string, fn: () => Promise<T>, fallback: T): Promise<T> => { try { return await fn(); } catch (e) { errors.push(label + ": " + (e instanceof Error ? e.message : "failed")); return fallback; } };
  const [book, trades, bars1m, ...tf] = await Promise.all([
    safe("depth", async () => { const p = await getJson(depthUrl, fetchImpl); const b = venue === "BINANCE" ? parseBinanceDepth(p) : parseBitgetDepth(p); if (!b) throw new Error("unreadable order book"); return b; }, null as Book | null),
    safe("trades", async () => { const p = await getJson(tradesUrl, fetchImpl); return venue === "BINANCE" ? parseBinanceAggTrades(p) : parseBitgetFills(p); }, [] as FlowTrade[]),
    safe("candles 1m", () => fetchCandleHistory(venue, symbol, "1m", 60, fetchImpl), [] as Bar[]),
    ...TFS.map((t) => safe("candles " + t, () => fetchCandleHistory(venue, symbol, t, 120, fetchImpl), [] as Bar[])),
  ]);
  const tfBars: Record<string, Bar[]> = {};
  TFS.forEach((t, i) => { if (tf[i]!.length) tfBars[t] = tf[i]!; });
  return { inputs: { book, trades, bars1m, tfBars, now }, errors };
}

// ---------- short-lived cache so rapid refreshes or several agents do not hammer the exchange
const CACHE_TTL_MS = 4000;
const cache = new Map<string, { at: number; value: FlowResult }>();
export interface FlowResult { analysis: FlowAnalysis; errors: string[]; fetchedAt: number; venue: Venue; symbol: string }

export async function analyzeLive(venue: Venue, symbol: string, opts: { fetchImpl?: typeof fetch; now?: number; useCache?: boolean } = {}): Promise<FlowResult> {
  const now = opts.now ?? Date.now(), key = venue + ":" + symbol;
  const hit = cache.get(key);
  if (opts.useCache !== false && hit && now - hit.at < CACHE_TTL_MS) return hit.value;
  const { inputs, errors } = await loadFlowInputs(venue, symbol, opts.fetchImpl ?? fetch, now);
  const value: FlowResult = { analysis: analyzeOrderFlow(inputs, FLOW_CFG), errors, fetchedAt: now, venue, symbol };
  cache.set(key, { at: now, value });
  if (cache.size > 64) for (const k of cache.keys()) { cache.delete(k); if (cache.size <= 32) break; }
  return value;
}
export const clearFlowCache = (): void => cache.clear();
