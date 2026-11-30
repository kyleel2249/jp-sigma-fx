// Sizes a MetaTrader 5 order and runs it through the same deterministic risk engine as Demo orders.
import { evaluateRisk, LOSS_STREAK_LIMIT, MAX_SPREAD_BPS } from "./risk.js";
import type { Mt5Account, Mt5Position, Mt5Quote, Mt5Stats } from "./mt5-client.js";

export interface Mt5Limits { max_daily_loss_bps: number; max_drawdown_bps: number; max_open_positions: number; max_risk_per_trade_bps: number; max_notional_exposure_bps: number }
export interface Mt5PlanInput {
  account: Mt5Account; quote: Mt5Quote; positions: Mt5Position[]; stats: Mt5Stats; limits: Mt5Limits;
  peakEquity: number; globalEnabled: boolean; emergencyStop: boolean;
  /** Omit to size the position automatically from the risk budget. */
  requestedVolume?: number;
}
export type Mt5Plan =
  | { approved: true; volume: number; riskAmount: number; riskPctBps: number; marginRequired: number }
  | { approved: false; code: string; reason: string };

// The risk engine works on integers. Money is scaled by 10^4 and lots by 10^10, so
// price*quantity/10^10 inside the engine yields account-currency values at 10^4.
const MONEY = 10_000, LOTS = 10_000_000_000;
const reject = (code: string, reason: string): Mt5Plan => ({ approved: false, code, reason });
const positive = (...values: number[]) => values.every((v) => Number.isFinite(v) && v > 0);

export function floorToStep(value: number, step: number): number {
  if (!positive(step) || !Number.isFinite(value) || value <= 0) return 0;
  return Number((Math.floor(value / step + 1e-9) * step).toFixed(8));
}

export function planMt5Order(input: Mt5PlanInput): Mt5Plan {
  const { account, quote, positions, stats, limits } = input;
  if (!account.demo) return reject("REAL_ACCOUNT_LOCKED", "Order operations are only allowed on a broker demo account.");
  if (input.emergencyStop) return reject("EMERGENCY_STOP", "Emergency stop is active");
  if (!input.globalEnabled) return reject("TRADING_DISABLED", "Global trading is deactivated");
  if (!positive(account.equity, quote.lossPerLot, quote.notionalPerLot, quote.volumeMin, quote.volumeStep, quote.volumeMax) ||
      ![account.profit, stats.todayRealized, input.peakEquity, quote.marginPerLot, quote.marginFree].every(Number.isFinite)) {
    return reject("INVALID_MARKET_DATA", "The broker returned incomplete pricing or account data.");
  }
  if (quote.tickAgeMs === null || !Number.isFinite(quote.tickAgeMs) || quote.tickAgeMs < -5_000) return reject("STALE_MARKET_DATA", "No fresh broker tick (market closed or clock not calibrated).");
  if (quote.lossPerLot >= quote.notionalPerLot) return reject("INVALID_STOP", "Stop is too far from the entry price.");
  if (positions.some((p) => p.symbol === quote.symbol)) return reject("POSITION_ALREADY_OPEN", "A position is already open on this symbol.");
  if (positions.some((p) => p.notional === null || !Number.isFinite(p.notional))) return reject("EXPOSURE_UNKNOWN", "An open position cannot be valued, so exposure cannot be checked.");
  const exposure = positions.reduce((sum, p) => sum + Math.abs(p.notional!), 0);

  let volume = input.requestedVolume;
  if (volume === undefined) {
    const byRisk = (account.equity * limits.max_risk_per_trade_bps / 10_000) / quote.lossPerLot;
    const byExposure = (account.equity * limits.max_notional_exposure_bps / 10_000 - exposure) / quote.notionalPerLot;
    volume = floorToStep(Math.min(byRisk, byExposure, quote.volumeMax), quote.volumeStep);
    if (volume < quote.volumeMin) return reject("SIZE_BELOW_MINIMUM", "Risk limits do not allow even the broker's minimum lot size for this stop.");
  } else {
    if (!positive(volume) || volume < quote.volumeMin - 1e-9 || volume > quote.volumeMax + 1e-9) return reject("VOLUME_OUT_OF_RANGE", "Volume must be between " + quote.volumeMin + " and " + quote.volumeMax + " lots.");
    if (Math.abs(floorToStep(volume, quote.volumeStep) - volume) > 1e-6) return reject("VOLUME_STEP", "Volume must be a multiple of " + quote.volumeStep + ".");
  }
  const marginRequired = quote.marginPerLot * volume;
  if (marginRequired > quote.marginFree) return reject("INSUFFICIENT_MARGIN", "Not enough free margin.");

  const scaled = (v: number) => Math.round(v * MONEY);
  const risk = evaluateRisk({
    equityI: scaled(account.equity),
    // Floating losses count against the daily limit; floating gains do not offset it.
    dailyRealizedPnlI: scaled(stats.todayRealized + Math.min(0, account.profit)),
    peakEquityI: scaled(Math.max(input.peakEquity, account.equity)),
    openPositions: positions.length,
    maxDailyLossBps: limits.max_daily_loss_bps,
    maxDrawdownBps: limits.max_drawdown_bps,
    maxOpenPositions: limits.max_open_positions,
    maxRiskPerTradeBps: limits.max_risk_per_trade_bps,
    maxNotionalExposureBps: limits.max_notional_exposure_bps,
    currentExposureI: scaled(exposure),
    quantityI: Math.round(volume * LOTS),
    entryPriceI: scaled(quote.notionalPerLot),
    stopPriceI: scaled(quote.notionalPerLot - quote.lossPerLot),
    dataAgeMs: Math.max(0, Math.round(quote.tickAgeMs)),
    maxDataAgeMs: 45_000,
    globalEnabled: input.globalEnabled,
    emergencyStop: input.emergencyStop,
    mode: "DEMO",
    liveUnlocked: false,
    spreadBps: quote.spreadBps,
    maxSpreadBps: MAX_SPREAD_BPS,
    consecutiveLosses: stats.consecutiveLosses,
    maxConsecutiveLosses: LOSS_STREAK_LIMIT,
  });
  if (!risk.approved) return reject(risk.code, risk.reason);
  return { approved: true, volume, riskAmount: Number(risk.riskAmountI) / MONEY, riskPctBps: risk.riskPctBps, marginRequired };
}
