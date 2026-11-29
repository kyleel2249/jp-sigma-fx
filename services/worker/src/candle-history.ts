import type { Bar } from "./backtest.js";
/** Longer public candle history for backtests (the live chart route is capped at 100 bars). */
export async function fetchCandleHistory(venue: "BINANCE" | "BITGET", symbol: string, interval: string, limit: number): Promise<Bar[]> {
  const endpoint = venue === "BINANCE"
    ? "https://fapi.binance.com/fapi/v1/klines?symbol=" + encodeURIComponent(symbol) + "&interval=" + interval + "&limit=" + limit
    : "https://api.bitget.com/api/v2/mix/market/candles?symbol=" + encodeURIComponent(symbol) + "&granularity=" + interval + "&productType=USDT-FUTURES&limit=" + limit;
  const response = await fetch(endpoint, { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error("upstream_status_" + response.status);
  const payload = await response.json() as unknown;
  const rows = venue === "BINANCE" ? payload : (payload as { code?: string; data?: unknown }).code === "00000" ? (payload as { data?: unknown }).data : null;
  if (!Array.isArray(rows)) throw new Error("invalid_candle_payload");
  return rows.map((row): Bar | null => {
    if (!Array.isArray(row) || row.length < 5) return null;
    const [time, open, high, low, close] = row.map(Number) as [number, number, number, number, number];
    return [time, open, high, low, close].every((v) => Number.isFinite(v) && v > 0) && high >= low ? { time, open, high, low, close } : null;
  }).filter((b): b is Bar => b !== null).sort((a, b) => a.time - b.time);
}
