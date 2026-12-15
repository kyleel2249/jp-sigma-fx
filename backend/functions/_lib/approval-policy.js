// One transparent approval standard for every strategy, bot and agent.
export const APPROVAL_STANDARD = Object.freeze({
  minOosTrades: 30,
  minOosProfitFactor: 1.1,
  maxDrawdownPct: 20,
  minRegimes: 2,
  minExecutionSuccess: 0.95,
  minScore: 80,
  metricTolerance: 0.05,
  minDirectionalFamilies: Object.freeze({ NEW_YORK: 4, LONDON: 3, ASIA: 3 }),
});

export const STAGES = Object.freeze(["proposed", "training", "validation", "paper_approved", "live_approved"]);
export const TERMINAL_STAGES = Object.freeze(["reject", "quarantine"]);

export const REQUIREMENTS = Object.freeze({
  paper_approved: [
    `at least ${APPROVAL_STANDARD.minOosTrades} independent out-of-sample trades`,
    `out-of-sample profit factor of ${APPROVAL_STANDARD.minOosProfitFactor} or more after actual costs`,
    `drawdown at most ${APPROVAL_STANDARD.maxDrawdownPct}%`,
    "profitable in at least two market regimes",
    "Critic score of 80 or more",
    "metrics independently recomputed from the trade list",
  ],
  live_approved: ["paper_approved", "owner approval row", "not rejected", "evidence-family ballot on every order"],
});

const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** Recomputes transparent train/OOS statistics from net trade returns after actual exchange costs. */
export function recomputeFromTrades(trades = []) {
  const list = Array.isArray(trades) ? trades.filter((t) => t && typeof t === "object") : [];
  const failures = [];
  const ids = new Set();
  for (const t of list) {
    const id = String(t.id ?? "");
    if (!id || ids.has(id)) { failures.push("duplicate_or_missing_trade_id"); break; }
    ids.add(id);
  }
  const train = list.filter((t) => t.period === "train");
  const oos = list.filter((t) => t.period === "oos");
  if (!train.length) failures.push("no_training_trades_to_prove_the_split");
  const lastTrain = Math.max(-Infinity, ...train.map((t) => n(t.t)).filter((v) => v > 0));
  const firstOos = Math.min(Infinity, ...oos.map((t) => n(t.t)).filter((v) => v > 0));
  if (Number.isFinite(lastTrain) && Number.isFinite(firstOos) && firstOos <= lastTrain) failures.push("out_of_sample_overlaps_training_period");
  const xs = oos.map((t) => n(t.r));
  const wins = xs.filter((x) => x > 0).reduce((a, b) => a + b, 0);
  const losses = -xs.filter((x) => x < 0).reduce((a, b) => a + b, 0);
  const pf = losses > 0 ? wins / losses : (wins > 0 ? Infinity : 0);
  return {
    trainTrades: train.length,
    oosTrades: oos.length,
    oosExpectancyR: xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0,
    oosProfitFactor: Number.isFinite(pf) ? pf : 99,
    independenceFailures: failures,
  };
}

export const agrees = (claimed, actual, tol = APPROVAL_STANDARD.metricTolerance) =>
  claimed === undefined || claimed === null || Math.abs(n(claimed) - n(actual)) <= Math.max(tol, Math.abs(n(actual)) * tol);
