export const LIVE_QUALIFICATION_POLICY = Object.freeze({
  minimumTestnetDays: 30,
  minimumClosedTrades: 100,
  minimumProfitFactorBps: 12_500,
  maximumDrawdownBps: 500,
  maximumWorstDailyLossBps: 100,
  safetyIncidentLookbackDays: 7,
});

export const INITIAL_LIVE_RISK_CAPS = Object.freeze({
  maxRiskPerTradeBps: 10,
  maxDailyLossBps: 50,
  maxDrawdownBps: 200,
  maxOpenPositions: 1,
  maxNotionalExposureBps: 10_000,
});

export interface LiveQualificationMetrics {
  testnetDays: number;
  closedTrades: number;
  netProfitAfterAllCostsI: number;
  grossProfitI: number;
  grossLossAbsI: number;
  maxDrawdownBps: number;
  worstDailyLossBps: number;
  entriesWithConfirmedProtection: number;
  totalEntries: number;
  unprotectedOpenPositions: number;
  unresolvedExecutionIntents: number;
  reconciliationHealthy: boolean;
  safetyIncidentsLast7Days: number;
}

export interface LiveQualificationResult {
  eligible: boolean;
  status: "ELIGIBLE_FOR_MANUAL_REVIEW" | "NOT_YET_QUALIFIED" | "INVALID_METRICS";
  checks: { code: string; passed: boolean; observed: number | string | boolean; required: string }[];
  warning: string;
}

const integerFields: (keyof LiveQualificationMetrics)[] = [
  "testnetDays", "closedTrades", "netProfitAfterAllCostsI", "grossProfitI",
  "grossLossAbsI", "maxDrawdownBps", "worstDailyLossBps",
  "entriesWithConfirmedProtection", "totalEntries", "unprotectedOpenPositions",
  "unresolvedExecutionIntents", "safetyIncidentsLast7Days",
];

export function evaluateLiveQualification(metrics: LiveQualificationMetrics): LiveQualificationResult {
  for (const field of integerFields) {
    const value = metrics[field];
    if (typeof value !== "number" || !Number.isSafeInteger(value)) {
      return {
        eligible: false,
        status: "INVALID_METRICS",
        checks: [{ code: "INVALID_METRICS", passed: false, observed: String(value), required: "All metric fields must be safe integers" }],
        warning: "Qualification cannot be evaluated from invalid or incomplete metrics.",
      };
    }
  }
  if (typeof metrics.reconciliationHealthy !== "boolean" ||
      metrics.testnetDays < 0 || metrics.closedTrades < 0 ||
      metrics.grossProfitI < 0 || metrics.grossLossAbsI < 0 ||
      metrics.maxDrawdownBps < 0 || metrics.worstDailyLossBps < 0 ||
      metrics.entriesWithConfirmedProtection < 0 || metrics.totalEntries < 0 ||
      metrics.entriesWithConfirmedProtection > metrics.totalEntries ||
      metrics.unprotectedOpenPositions < 0 || metrics.unresolvedExecutionIntents < 0 ||
      metrics.safetyIncidentsLast7Days < 0) {
    return {
      eligible: false,
      status: "INVALID_METRICS",
      checks: [{ code: "INVALID_METRICS", passed: false, observed: false, required: "Metrics must be non-negative, internally consistent safe integers" }],
      warning: "Qualification cannot be evaluated from invalid or incomplete metrics.",
    };
  }

  const policy = LIVE_QUALIFICATION_POLICY;
  const profitFactorPass = metrics.grossLossAbsI === 0
    ? metrics.grossProfitI > 0
    : BigInt(metrics.grossProfitI) * 10_000n >= BigInt(metrics.grossLossAbsI) * BigInt(policy.minimumProfitFactorBps);
  const protectionPass = metrics.totalEntries > 0 &&
    metrics.entriesWithConfirmedProtection === metrics.totalEntries &&
    metrics.unprotectedOpenPositions === 0;
  const checks = [
    { code: "TESTNET_DURATION", passed: metrics.testnetDays >= policy.minimumTestnetDays, observed: metrics.testnetDays, required: `at least ${policy.minimumTestnetDays} days` },
    { code: "CLOSED_TRADES", passed: metrics.closedTrades >= policy.minimumClosedTrades, observed: metrics.closedTrades, required: `at least ${policy.minimumClosedTrades} closed trades` },
    { code: "NET_PROFIT_AFTER_COSTS", passed: metrics.netProfitAfterAllCostsI > 0, observed: metrics.netProfitAfterAllCostsI, required: "strictly positive after fees, funding and slippage" },
    { code: "PROFIT_FACTOR", passed: profitFactorPass, observed: metrics.grossLossAbsI === 0 ? (metrics.grossProfitI > 0 ? "positive profit with no losses" : 0) : Number(BigInt(metrics.grossProfitI) * 10_000n / BigInt(metrics.grossLossAbsI)), required: "at least 1.25" },
    { code: "MAX_DRAWDOWN", passed: metrics.maxDrawdownBps <= policy.maximumDrawdownBps, observed: metrics.maxDrawdownBps, required: "at most 500 bps (5%)" },
    { code: "WORST_DAILY_LOSS", passed: metrics.worstDailyLossBps <= policy.maximumWorstDailyLossBps, observed: metrics.worstDailyLossBps, required: "at most 100 bps (1%)" },
    { code: "PROTECTIVE_ORDERS", passed: protectionPass, observed: metrics.totalEntries === 0 ? 0 : metrics.entriesWithConfirmedProtection / metrics.totalEntries, required: "100% entries protected and zero unprotected open positions" },
    { code: "NO_UNRESOLVED_INTENTS", passed: metrics.unresolvedExecutionIntents === 0, observed: metrics.unresolvedExecutionIntents, required: "zero unresolved or UNKNOWN execution intents" },
    { code: "RECONCILIATION", passed: metrics.reconciliationHealthy, observed: metrics.reconciliationHealthy, required: "exchange positions and orders reconcile exactly" },
    { code: "SAFETY_INCIDENTS", passed: metrics.safetyIncidentsLast7Days === 0, observed: metrics.safetyIncidentsLast7Days, required: "zero unresolved safety incidents in the last 7 days" },
  ];
  const eligible = checks.every((check) => check.passed);
  return {
    eligible,
    status: eligible ? "ELIGIBLE_FOR_MANUAL_REVIEW" : "NOT_YET_QUALIFIED",
    checks,
    warning: eligible
      ? "This is eligibility for a human-controlled, restricted live pilot only. It does not activate live trading, guarantee future profits, or remove the emergency stop and risk limits."
      : "Live trading remains locked. Continue testnet validation and resolve every failed qualification check.",
  };
}
