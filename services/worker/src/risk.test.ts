import test from "node:test";
import assert from "node:assert/strict";
import { evaluateRisk, MONEY_SCALE, type RiskInput } from "./risk.js";

const unit = Number(MONEY_SCALE);
const base: RiskInput = {
  equityI: 10_000 * unit,
  dailyRealizedPnlI: 0,
  peakEquityI: 10_000 * unit,
  openPositions: 0,
  maxDailyLossBps: 300,
  maxDrawdownBps: 800,
  maxOpenPositions: 3,
  maxRiskPerTradeBps: 50,
  maxNotionalExposureBps: 20_000,
  currentExposureI: 0,
  quantityI: 1 * unit,
  entryPriceI: 100 * unit,
  stopPriceI: 95 * unit,
  dataAgeMs: 100,
  maxDataAgeMs: 15_000,
  globalEnabled: true,
  emergencyStop: false,
  mode: "DEMO",
  liveUnlocked: false,
};
function denied(input: RiskInput, code: string) {
  const result = evaluateRisk(input);
  assert.equal(result.approved, false);
  if (!result.approved) assert.equal(result.code, code);
}

test("approves a valid demo order using integer arithmetic", () => {
  const result = evaluateRisk(base);
  assert.equal(result.approved, true);
  if (result.approved) assert.equal(result.riskAmountI, String(5 * unit));
});
test("global switch blocks orders", () => denied({ ...base, globalEnabled: false }, "TRADING_DISABLED"));
test("emergency stop takes precedence", () => denied({ ...base, emergencyStop: true }, "EMERGENCY_STOP"));
test("live mode remains locked", () => denied({ ...base, mode: "LIVE" }, "LIVE_LOCKED"));
test("stale market data is rejected", () => denied({ ...base, dataAgeMs: 15_001 }, "STALE_MARKET_DATA"));
test("daily loss limit is enforced", () => denied({ ...base, dailyRealizedPnlI: -300 * unit }, "DAILY_LOSS_LIMIT"));
test("drawdown limit is enforced", () => denied({ ...base, equityI: 9_200 * unit }, "DRAWDOWN_LIMIT"));
test("open position limit is enforced", () => denied({ ...base, openPositions: 3 }, "POSITION_LIMIT"));
test("zero stop distance is rejected", () => denied({ ...base, stopPriceI: base.entryPriceI }, "INVALID_STOP"));
test("per-trade risk limit is enforced", () => denied({ ...base, quantityI: 20 * unit }, "TRADE_RISK_LIMIT"));
test("gross exposure limit is enforced", () => denied({ ...base, currentExposureI: 20_000 * unit }, "EXPOSURE_LIMIT"));
test("unsafe numeric values are rejected", () => denied({ ...base, entryPriceI: Number.MAX_SAFE_INTEGER + 1 }, "INVALID_INPUT"));


test("per-trade allocation caps notional in the server risk engine", () => {
  denied({ ...base, maxTradeNotionalI: 50 * unit }, "TRADE_ALLOCATION_LIMIT");
  const approved = evaluateRisk({ ...base, maxTradeNotionalI: 100 * unit });
  assert.equal(approved.approved, true);
});
