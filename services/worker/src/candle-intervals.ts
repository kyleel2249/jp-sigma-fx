export const ALLOWED_CANDLE_INTERVALS = ["1m", "5m", "15m", "1h", "4h"] as const;
export type CandleInterval = (typeof ALLOWED_CANDLE_INTERVALS)[number];

export function isCandleInterval(value: string): value is CandleInterval {
  return (ALLOWED_CANDLE_INTERVALS as readonly string[]).includes(value);
}

/** Bitget v2 granularity is case-sensitive for hours: "1H" / "4H" (lowercase "1h" is rejected upstream). */
export function bitgetGranularity(interval: string): string {
  return interval === "1h" ? "1H" : interval === "4h" ? "4H" : interval;
}
