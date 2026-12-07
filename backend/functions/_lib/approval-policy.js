// One approval standard for every strategy, bot and agent. The Critic, the experiment API and the order gate all read it.
export const APPROVAL_STANDARD = Object.freeze({
  minOosTrades: 100,
  minOosProfitFactor: 1.2,
  costStress: 2,
  minStressedProfitFactor: 1.0,
  maxDrawdownPct: 15,
  minRegimes: 2,
  minExecutionSuccess: 0.98,
  minScore: 80,
  metricTolerance: 0.05,
  minDirectionalFamilies: Object.freeze({ NEW_YORK: 4, LONDON: 3, ASIA: 3 }),
});

/** Promotion ladder. A strategy moves one rung at a time; rejected and quarantined are terminal until reinstated. */
export const STAGES = Object.freeze(["proposed", "training", "validation", "paper_approved", "live_approved"]);
export const TERMINAL_STAGES = Object.freeze(["reject", "quarantine"]);

export const REQUIREMENTS = Object.freeze({
  paper_approved: ["sealed holdout fingerprint", `at least ${APPROVAL_STANDARD.minOosTrades} independent out-of-sample trades`,
    `out-of-sample profit factor of ${APPROVAL_STANDARD.minOosProfitFactor} or more`, `still profitable at ${APPROVAL_STANDARD.costStress}x costs`,
    `drawdown at most ${APPROVAL_STANDARD.maxDrawdownPct}%`, "profitable in at least two market regimes", "Critic score of 80 or more", "metrics recomputed by the Critic from the trade list"],
  live_approved: ["paper_approved", "owner approval row", "not rejected", "evidence-family ballot on every order"],
});

const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/**
 * Recomputes out-of-sample and cost-stress results from the raw trade list instead of trusting submitted metrics.
 * Trade: {id, period: "train"|"oos"|"sealed", r (net R after 1x costs), costR (round-trip cost in R), t (optional ms)}.
 */
export function recomputeFromTrades(trades = [], stress = APPROVAL_STANDARD.costStress) {
  const list = Array.isArray(trades) ? trades.filter((t) => t && typeof t === "object") : [];
  const failures = [];
  const ids = new Set();
  for (const t of list) {
    const id = String(t.id ?? "");
    if (!id || ids.has(id)) { failures.push("duplicate_or_missing_trade_id"); break; }
    ids.add(id);
  }
  const train = list.filter((t) => t.period === "train");
  const oos = list.filter((t) => t.period === "oos" || t.period === "sealed");
  if (!train.length) failures.push("no_training_trades_to_prove_the_split");
  const lastTrain = Math.max(-Infinity, ...train.map((t) => n(t.t)).filter((v) => v > 0));
  const firstOos = Math.min(Infinity, ...oos.map((t) => n(t.t)).filter((v) => v > 0));
  if (Number.isFinite(lastTrain) && Number.isFinite(firstOos) && firstOos <= lastTrain) failures.push("out_of_sample_overlaps_training_period");
  const stat = (arr, f) => {
    const xs = arr.map(f);
    const wins = xs.filter((x) => x > 0).reduce((a, b) => a + b, 0), losses = -xs.filter((x) => x < 0).reduce((a, b) => a + b, 0);
    return { expectancy: xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0, pf: losses > 0 ? wins / losses : (wins > 0 ? Infinity : 0) };
  };
  const base = stat(oos, (t) => n(t.r)), stressed = stat(oos, (t) => n(t.r) - (stress - 1) * Math.max(0, n(t.costR)));
  return {
    trainTrades: train.length, oosTrades: oos.length,
    oosExpectancyR: base.expectancy, oosProfitFactor: Number.isFinite(base.pf) ? base.pf : 99,
    expectancyAtStressR: stressed.expectancy, profitFactorAtStress: Number.isFinite(stressed.pf) ? stressed.pf : 99,
    independenceFailures: failures,
  };
}

/** True when a submitted number agrees with the recomputed one within tolerance. */
export const agrees = (claimed, actual, tol = APPROVAL_STANDARD.metricTolerance) =>
  claimed === undefined || claimed === null || Math.abs(n(claimed) - n(actual)) <= Math.max(tol, Math.abs(n(actual)) * tol);
