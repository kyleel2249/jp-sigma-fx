/**
 * Distinguishes lack of observations from measured strategy failure.
 * A thin sample is never described as a losing strategy. Data-quality defects
 * remain technical/inconclusive and must be repaired before performance claims.
 */
const SAMPLE_REASON = /^(only_\d+_trades_need_\d+|only_\d+_out_of_sample_trades_need_\d+|robustness_trade_count)$/;

export function classifyStrategyEvidence({ reasons = [], base = {}, walkForward = null, confidence = null, quality = null } = {}) {
  const codes = [...new Set(reasons.map(String))];
  const qualityBad = quality && (Number(quality.missingShare || 0) > 0.02 || Number(quality.duplicates || 0) > 0);
  const technical = Boolean(qualityBad) || codes.some((r) => /data_quality|invalid_data|missing_market_data|stale_data/.test(r));
  const hasSampleDeficit = codes.some((r) => SAMPLE_REASON.test(r) || r === "robustness_confidence");
  let classification;
  if (technical) classification = "technical_inconclusive";
  else if (hasSampleDeficit) classification = "insufficient_evidence";
  else if (codes.length > 0) classification = "genuine_failure";
  else classification = "promising";
  const details = codes.map((code) => {
    if (code.startsWith("only_") && code.includes("_out_of_sample_")) {
      return { code, category: "sample", measured: base.oos?.trades ?? null, required: Number(code.match(/need_(\d+)$/)?.[1] ?? 0), explanation: "The out-of-sample trade count is below the configured minimum; this is not evidence of negative expectancy." };
    }
    if (code.startsWith("only_") && code.includes("_trades_need_")) {
      return { code, category: "sample", measured: base.all?.trades ?? null, required: Number(code.match(/need_(\d+)$/)?.[1] ?? 0), explanation: "The total sample is below the configured minimum; continue controlled forward observation." };
    }
    if (code === "not_profitable_after_costs" || code === "in_sample_expectancy_not_positive") return { code, category: hasSampleDeficit ? "provisional_performance" : "performance", measured: base.all?.expectancyR ?? null, explanation: hasSampleDeficit ? "Preliminary net performance is negative, but the trade sample is too small to establish genuine strategy failure." : "Measured net performance did not meet the configured requirement." };
    if (code.includes("expectancy")) return { code, category: hasSampleDeficit ? "provisional_performance" : "performance", measured: base.oos?.expectancyR ?? base.all?.expectancyR ?? null, explanation: hasSampleDeficit ? "Preliminary expectancy is negative, but the trade sample is too small to establish genuine strategy failure." : "Measured expectancy did not meet the configured requirement." };
    if (code.includes("profit_factor")) return { code, category: hasSampleDeficit ? "provisional_performance" : "performance", measured: base.oos?.profitFactor ?? base.all?.profitFactor ?? null, explanation: hasSampleDeficit ? "Preliminary profit factor is weak, but the trade sample is too small to establish genuine strategy failure." : "Measured profit factor did not meet the configured requirement." };
    if (code.includes("drawdown")) return { code, category: "risk", measured: base.oos?.maxDrawdownR ?? null, explanation: "Measured drawdown exceeded the configured risk limit." };
    if (code.includes("double_cost")) return { code, category: "cost_robustness", measured: base.oosDoubleCosts?.expectancyR ?? null, explanation: "The result did not remain profitable under doubled transaction costs." };
    return { code, category: technical ? "technical" : hasSampleDeficit ? "sample_or_provisional" : "validation", explanation: code.replaceAll("_", " ") };
  });
  const explanation = {
    insufficient_evidence: "Insufficient observations. Keep the strategy in controlled Demo forward testing; do not permanently reject it or promote it to Live.",
    technical_inconclusive: "Market-data quality or technical validation is incomplete. Repair the input/measurement problem and rerun; do not label this a strategy failure.",
    genuine_failure: "One or more performance or risk requirements failed on the available evidence. Reject this strategy version, preserve the evidence, and do not infer that related versions also failed.",
    promising: "Configured backtest gates passed. This is a promising candidate, not automatic Live approval; independent holdout, forward-test and execution approvals remain mandatory."
  }[classification];
  return {
    classification,
    eligibleForControlledForwardTest: classification === "insufficient_evidence" || classification === "promising",
    eligibleForLivePromotion: false,
    reasons: details,
    explanation,
    sample: { totalTrades: base.all?.trades ?? 0, outOfSampleTrades: base.oos?.trades ?? 0, confidence, folds: walkForward?.foldsWithTrades ?? 0 },
  };
}
