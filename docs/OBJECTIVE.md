# Bot objective: risk capital, maximise profit

JP SIGMA FX bots no longer treat capital preservation as their goal. Their objective is to deploy the capital the user has configured and pursue the largest profit, accepting drawdowns and losing trades as the cost of doing so.

## What changed

| Area | Before | Now |
|---|---|---|
| Analyst panel (`Panel.decide`) | Any analyst veto blocked the trade; Skeptic with 3+ objections blocked; all-abstain blocked | Vetoes and Skeptic objections are reported as accepted risk flags. A trade is blocked only if more independent analysts oppose than support it. Ties and all-abstain proceed on the strategy's tested edge |
| Validation gates (`Gates`) | In-sample PF >= 1.30, out-of-sample PF >= 1.15, drawdown <= 8%, OOS/IS PF ratio >= 0.60, worst-window loss <= 2% | In-sample PF >= 1.15, out-of-sample PF >= 1.05, drawdown <= 25%, OOS/IS PF ratio >= 0.40, worst-window loss <= 6% |
| Shared strategy/indicator library check | Required confidence >= 60 and the ATR volatility guard to be clear | Requires valid data, matching direction and confidence >= 50 (`ProfitFirstScalpingPolicy.MIN_STRATEGY_CONFIDENCE`). The volatility guard is informational |
| Agent log wording | "standing aside to protect capital", "capital preserved" | Neutral wording about edge and data availability |

Daily-loss stops, loss-streak suspensions and the capital-protection mode were already retired in earlier builds; realised PnL and loss streaks are tracked for reporting only.

## What is intentionally still enforced

These are integrity checks, not capital-protection policy. Removing them would not increase expected profit; it would only increase the chance of malformed orders, unprotected positions or runaway automation.

- Positive net edge in-sample and out-of-sample, and minimum trade counts, so strategies are real edges rather than noise.
- Valid order parameters: finite capital, leverage, take-profit and stop-loss; every order carries an exchange-side stop-loss and take-profit; reward-to-risk >= 1.
- Per-order, per-symbol, total-exposure and open-position ceilings (`RiskConfig`, backend `MAX_*` variables). These are the user's own dials: raise them in settings or environment variables for a larger risk appetite.
- Fresh market data, a reachable execution route, order reconciliation and exchange-side protection verification.
- The manual kill switch.
- Configured capital remains the ceiling per position (`ProfitFirstScalpingPolicy.positionCapital`).

## Risk disclosure

A risk-on objective raises both the upside and the probability and size of losses. Wider gates let through strategies with thinner, noisier edges, and ignoring analyst vetoes means trades will be taken in crowded or risk-off conditions. Nothing in this repository guarantees profit. There is no Demo or paper-execution mode in this app. Unit tests and market analysis do not guarantee safe execution; Live orders use real funds and can lose the full amount committed.
