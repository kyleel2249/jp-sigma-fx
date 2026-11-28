import test from "node:test";
import assert from "node:assert/strict";
import { evaluateLiveQualification, INITIAL_LIVE_RISK_CAPS, LIVE_QUALIFICATION_POLICY, type LiveQualificationMetrics } from "./live-qualification.js";

const qualified: LiveQualificationMetrics = {
  testnetDays: 30,
  closedTrades: 120,
  netProfitAfterAllCostsI: 250_000,
  grossProfitI: 500_000,
  grossLossAbsI: 300_000,
  maxDrawdownBps: 420,
  worstDailyLossBps: 80,
  entriesWithConfirmedProtection: 120,
  totalEntries: 120,
  unprotectedOpenPositions: 0,
  unresolvedExecutionIntents: 0,
  reconciliationHealthy: true,
  safetyIncidentsLast7Days: 0,
};

test("qualification requires all sustained profitability and capital protection checks", () => {
  const result = evaluateLiveQualification(qualified);
  assert.equal(result.eligible, true);
  assert.equal(result.status, "ELIGIBLE_FOR_MANUAL_REVIEW");
  assert.equal(result.checks.every((check) => check.passed), true);
});

test("a profitable strategy cannot qualify when drawdown or protection limits fail", () => {
  assert.equal(evaluateLiveQualification({ ...qualified, maxDrawdownBps: 501 }).eligible, false);
  assert.equal(evaluateLiveQualification({ ...qualified, entriesWithConfirmedProtection: 119 }).eligible, false);
  assert.equal(evaluateLiveQualification({ ...qualified, unprotectedOpenPositions: 1 }).eligible, false);
});

test("profitability must be net of all costs and have minimum profit factor", () => {
  assert.equal(evaluateLiveQualification({ ...qualified, netProfitAfterAllCostsI: 0 }).eligible, false);
  assert.equal(evaluateLiveQualification({ ...qualified, grossProfitI: 300_000, grossLossAbsI: 300_000 }).eligible, false);
});

test("testnet history and operational integrity are mandatory", () => {
  assert.equal(evaluateLiveQualification({ ...qualified, testnetDays: 29 }).eligible, false);
  assert.equal(evaluateLiveQualification({ ...qualified, closedTrades: 99 }).eligible, false);
  assert.equal(evaluateLiveQualification({ ...qualified, unresolvedExecutionIntents: 1 }).eligible, false);
  assert.equal(evaluateLiveQualification({ ...qualified, reconciliationHealthy: false }).eligible, false);
  assert.equal(evaluateLiveQualification({ ...qualified, safetyIncidentsLast7Days: 1 }).eligible, false);
});

test("invalid or incomplete metrics fail closed", () => {
  assert.equal(evaluateLiveQualification({ ...qualified, maxDrawdownBps: Number.NaN }).status, "INVALID_METRICS");
  assert.equal(evaluateLiveQualification({ ...qualified, entriesWithConfirmedProtection: 121 }).status, "INVALID_METRICS");
});

test("initial live pilot risk caps are stricter than ordinary strategy defaults", () => {
  assert.deepEqual(INITIAL_LIVE_RISK_CAPS, {
    maxRiskPerTradeBps: 10, maxDailyLossBps: 50, maxDrawdownBps: 200,
    maxOpenPositions: 1, maxNotionalExposureBps: 10_000,
  });
  assert.equal(LIVE_QUALIFICATION_POLICY.minimumProfitFactorBps, 12_500);
});
