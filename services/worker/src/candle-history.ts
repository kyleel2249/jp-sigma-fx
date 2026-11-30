import type { Bar } from "./ta.js";

/** Bitget v2 wants upper-case H for hour granularities ("1H", "4H"); Binance uses lower-case. */
export const BITGET_GRANULARITY: Record<string, string> = { "1m": "1m", "5m": "5m", "15m": "15m", "1h": "1H", "4h": "4H" };
/** Longer public candle history for backtests (the live chart route is capped at 100 bars). */
export async function fetchCandleHistory(venue: "BINANCE" | "BITGET", symbol: string, interval: string, limit: number, fetchImpl: typeof fetch = fetch): Promise<Bar[]> {
  const endpoint = venue === "BINANCE"
    ? "https://fapi.binance.com/fapi/v1/klines?symbol=" + encodeURIComponent(symbol) + "&interval=" + interval + "&limit=" + limit
    : "https://api.bitget.com/api/v2/mix/market/candles?symbol=" + encodeURIComponent(symbol) + "&granularity=" + (BITGET_GRANULARITY[interval] ?? interval) + "&productType=USDT-FUTURES&limit=" + limit;
  const response = await fetchImpl(endpoint, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error("upstream_status_" + response.status);
  const payload = await response.json() as unknown;
  const rows = venue === "BINANCE" ? payload : (payload as { code?: string; data?: unknown }).code === "00000" ? (payload as { data?: unknown }).data : null;
  if (!Array.isArray(rows)) throw new Error("invalid_candle_payload");
  return rows.map((row): Bar | null => {
    if (!Array.isArray(row) || row.length < 5) return null;
    const [time, open, high, low, close] = row.map(Number) as [number, number, number, number, number];
    if (![time, open, high, low, close].every((v) => Number.isFinite(v) && v > 0) || high < low) return null;
    const volume = Number(row[5]), takerBuy = venue === "BINANCE" ? Number(row[9]) : NaN;
    return { time, open, high, low, close, ...(Number.isFinite(volume) && volume >= 0 ? { volume } : {}), ...(Number.isFinite(takerBuy) && takerBuy >= 0 ? { takerBuy } : {}) };
  }).filter((b): b is Bar => b !== null).sort((a, b) => a.time - b.time);
}
