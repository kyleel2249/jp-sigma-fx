export const MONEY_SCALE = 10_000_000_000n;
const BPS = 10_000n;

export interface RiskInput {
  equityI: number;
  dailyRealizedPnlI: number;
  peakEquityI: number;
  openPositions: number;
  maxDailyLossBps: number;
  maxDrawdownBps: number;
  maxOpenPositions: number;
  maxRiskPerTradeBps: number;
  maxNotionalExposureBps: number;
  currentExposureI: number;
  quantityI: number;
  entryPriceI: number;
  stopPriceI: number;
  dataAgeMs: number;
  maxDataAgeMs: number;
  globalEnabled: boolean;
  emergencyStop: boolean;
  mode: "DEMO" | "LIVE";
  liveUnlocked: boolean;
}

export type RiskResult =
  | { approved: true; riskAmountI: string; riskPctBps: number }
  | { approved: false; code: string; reason: string };

const integerFields: (keyof RiskInput)[] = [
  "equityI", "dailyRealizedPnlI", "peakEquityI", "openPositions",
  "maxDailyLossBps", "maxDrawdownBps", "maxOpenPositions",
  "maxRiskPerTradeBps", "maxNotionalExposureBps", "currentExposureI",
  "quantityI", "entryPriceI", "stopPriceI", "dataAgeMs", "maxDataAgeMs",
];

export function evaluateRisk(input: RiskInput): RiskResult {
  for (const field of integerFields) {
    const value = input[field];
    if (typeof value !== "number" || !Number.isSafeInteger(value)) {
      return { approved: false, code: "INVALID_INPUT", reason: "Risk values must be safe integers" };
    }
  }
  if (input.equityI <= 0 || input.peakEquityI <= 0 || input.quantityI <= 0 ||
      input.entryPriceI <= 0 || input.stopPriceI <= 0 || input.currentExposureI < 0 ||
      input.openPositions < 0 || input.maxOpenPositions <= 0 ||\n      input.maxDailyLossBps <= 0 || input.maxDailyLossBps > 2_000 ||\n      input.maxDrawdownBps <= 0 || input.maxDrawdownBps > 3_000 ||\n      input.maxRiskPerTradeBps <= 0 || input.maxRiskPerTradeBps > 200 ||\n      input.maxNotionalExposureBps <= 0 || input.maxNotionalExposureBps > 100_000) {
    return { approved: false, code: "INVALID_INPUT", reason: "Required risk values must be positive" };
  }
  if (input.emergencyStop) return { approved: false, code: "EMERGENCY_STOP", reason: "Emergency stop is active" };
  if (!input.globalEnabled) return { approved: false, code: "TRADING_DISABLED", reason: "Global trading is deactivated" };
  if (input.mode === "LIVE" && !input.liveUnlocked) return { approved: false, code: "LIVE_LOCKED", reason: "Live execution is not authorized" };
  if (input.dataAgeMs < 0 || input.dataAgeMs > input.maxDataAgeMs) {
    return { approved: false, code: "STALE_MARKET_DATA", reason: "Market data is stale or has an invalid event time" };
  }

  const equity = BigInt(input.equityI);
  const dailyPnl = BigInt(input.dailyRealizedPnlI);
  const peak = BigInt(input.peakEquityI);
  const entry = BigInt(input.entryPriceI);
  const stop = BigInt(input.stopPriceI);
  const quantity = BigInt(input.quantityI);
  const exposure = BigInt(input.currentExposureI);
  const proposedNotional = entry * quantity / MONEY_SCALE;
  const riskAmount = (entry > stop ? entry - stop : stop - entry) * quantity / MONEY_SCALE;

  if (dailyPnl <= -(equity * BigInt(input.maxDailyLossBps) / BPS)) {
    return { approved: false, code: "DAILY_LOSS_LIMIT", reason: "Daily loss limit reached" };
  }
  if ((peak - equity) * BPS >= peak * BigInt(input.maxDrawdownBps)) {
    return { approved: false, code: "DRAWDOWN_LIMIT", reason: "Maximum drawdown limit reached" };
  }
  if (input.openPositions >= input.maxOpenPositions) {
    return { approved: false, code: "POSITION_LIMIT", reason: "Maximum open positions reached" };
  }
  if (entry === stop) return { approved: false, code: "INVALID_STOP", reason: "Stop loss must differ from entry price" };
  if (exposure + proposedNotional > equity * BigInt(input.maxNotionalExposureBps) / BPS) {
    return { approved: false, code: "EXPOSURE_LIMIT", reason: "Maximum gross notional exposure would be exceeded" };
  }
  if (riskAmount * BPS > equity * BigInt(input.maxRiskPerTradeBps)) {
    return { approved: false, code: "TRADE_RISK_LIMIT", reason: "Proposed trade risk exceeds per-trade limit" };
  }
  const riskPctBps = Number(riskAmount * BPS / equity);
  return { approved: true, riskAmountI: riskAmount.toString(), riskPctBps };
}
