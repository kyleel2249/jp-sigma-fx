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
  maxTradeNotionalI?: number;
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
  /** Optional protections. When the paired limit is omitted the check is skipped. */
  spreadBps?: number;
  maxSpreadBps?: number;
  consecutiveLosses?: number;
  maxConsecutiveLosses?: number;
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
      input.openPositions < 0 || input.maxOpenPositions <= 0 ||
      input.maxDailyLossBps <= 0 || input.maxDailyLossBps > 2_000 ||
      input.maxDrawdownBps <= 0 || input.maxDrawdownBps > 3_000 ||
      input.maxRiskPerTradeBps <= 0 || input.maxRiskPerTradeBps > 200 ||
      input.maxNotionalExposureBps <= 0 || input.maxNotionalExposureBps > 100_000) {
    return { approved: false, code: "INVALID_INPUT", reason: "Required risk values must be positive" };
  }
  if (input.emergencyStop) return { approved: false, code: "EMERGENCY_STOP", reason: "Emergency stop is active" };
  if (!input.globalEnabled) return { approved: false, code: "TRADING_DISABLED", reason: "Global trading is deactivated" };
  if (input.mode === "LIVE" && !input.liveUnlocked) return { approved: false, code: "LIVE_LOCKED", reason: "Live execution is not authorized" };
  if (input.dataAgeMs < 0 || input.dataAgeMs > input.maxDataAgeMs) {
    return { approved: false, code: "STALE_MARKET_DATA", reason: "Market data is stale or has an invalid event time" };
  }

  if (input.maxSpreadBps !== undefined) {
    if (!Number.isFinite(input.spreadBps) || input.spreadBps! < 0 || !Number.isFinite(input.maxSpreadBps) || input.maxSpreadBps <= 0) {
      return { approved: false, code: "INVALID_INPUT", reason: "Spread values are invalid" };
    }
    if (input.spreadBps! > input.maxSpreadBps) return { approved: false, code: "SPREAD_TOO_WIDE", reason: "Bid/ask spread is wider than the allowed maximum" };
  }
  if (input.maxConsecutiveLosses !== undefined) {
    if (!Number.isSafeInteger(input.consecutiveLosses) || input.consecutiveLosses! < 0 || !Number.isSafeInteger(input.maxConsecutiveLosses) || input.maxConsecutiveLosses <= 0) {
      return { approved: false, code: "INVALID_INPUT", reason: "Loss-streak values are invalid" };
    }
    if (input.consecutiveLosses! >= input.maxConsecutiveLosses) return { approved: false, code: "CONSECUTIVE_LOSS_LOCKOUT", reason: "Too many consecutive losing trades; new orders are paused until a win or the cool-down ends" };
  }

  const equity = BigInt(input.equityI);
  const dailyPnl = BigInt(input.dailyRealizedPnlI);
  const peak = BigInt(input.peakEquityI);
  const entry = BigInt(input.entryPriceI);
  const stop = BigInt(input.stopPriceI);
  const quantity = BigInt(input.quantityI);
  const exposure = BigInt(input.currentExposureI);
  const proposedNotional = entry * quantity / MONEY_SCALE;
  if (input.maxTradeNotionalI !== undefined && (!Number.isSafeInteger(input.maxTradeNotionalI) || input.maxTradeNotionalI <= 0 || proposedNotional > BigInt(input.maxTradeNotionalI))) {
    return { approved: false, code: "TRADE_ALLOCATION_LIMIT", reason: "Order notional exceeds the selected per-trade allocation" };
  }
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

export const LOSS_STREAK_LIMIT = 4;
export const LOSS_STREAK_WINDOW_MS = 6 * 60 * 60 * 1000;
export const MAX_SPREAD_BPS = 15;

/** Counts the most recent closed trades in a row that lost, ignoring any older than the window (the cool-down). Rows must be newest first. */
export function consecutiveLosses(rows: Array<{ realized_pnl_i: number; filled_at: string | null }>, nowMs: number, windowMs = LOSS_STREAK_WINDOW_MS): number {
  let n = 0;
  for (const row of rows) {
    const at = Date.parse(row.filled_at ?? "");
    if (!Number.isFinite(at) || nowMs - at > windowMs) break;
    if (row.realized_pnl_i < 0) n++; else break;
  }
  return n;
}
/** Spread in basis points of mid; 0 when the book is unavailable. */
export function spreadBps(bidI: number | null, askI: number | null): number {
  if (bidI === null || askI === null || bidI <= 0 || askI < bidI) return 0;
  return Math.round(((askI - bidI) * 10_000) / ((askI + bidI) / 2) * 100) / 100;
}
