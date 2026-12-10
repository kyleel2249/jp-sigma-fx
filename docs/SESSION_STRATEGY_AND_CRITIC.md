# Session Strategy Framework and Independent Strategy Auditor

> JP SIGMA FX now trades currency pairs only. References below to Gold, XAUT, SOL or SOPH are historical; see [FX break-and-retest](FX_BREAK_RETEST.md).

## Session ownership
- New York: bot_vega, bot_cipher, bot_nyx, bot_pulse, agent_atlas, agent_kestrel.
- London: day_atlas, day_vega, bot_vega, bot_cipher, agent_lyra, agent_kestrel.
- Asia: bot_shade, bot_wraith, bot_nyx, day_sage.
- Critic audits all sessions independently. Strategy identity is always scoped by session; results never transfer automatically between sessions.

## Strategy policies
**New York** requires a 15-minute structure/bias, liquidity sweep and reclaim, displacement and FVG, CVD and tape-aggression confirmation, fresh data, risk approval, spread <= 12 bps and expected slippage <= 8 bps.

**London** requires sweep, strong displacement and retest. CVD/tape disagreement is explicitly rejected unless an independent order-flow confirmation exists. Each setup must be labelled trend_continuation or reversal. Spread <= 12 bps and expected slippage <= 8 bps.

**Asia** quarantines weak momentum combinations. The permitted research families are range trading, VWAP mean reversion and liquidity rejection, only when range/rejection regime and market fit are explicit. Asia is hard-coded paper-only; no strategy flag can turn this into live execution. Spread <= 10 bps and expected slippage <= 6 bps.

All sessions fail closed on missing/stale market data, missing spread/slippage, unapproved risk, or high-impact event block. Policy evaluation is exposed at `/api/intelligence`; authenticated clients can use `evaluateSessionSetup` as a shared policy module. Order routing must call this evaluator before sending an automated strategy order.

## Independent Strategy Auditor (Critic)
Critic diagnoses entries against 15m structure, liquidity sweep/reclaim, BOS/displacement/FVG, CVD/tape aggression, VWAP, market regime and actual execution. It produces up to five competing root-cause hypotheses, not repeated micro-parameter tweaks. Keep at most three active experiments per strategy/session.

### 100-point score
- Out-of-sample profitability: 25
- Profit factor and expectancy: 20
- Drawdown/risk stability: 15
- 2x transaction-cost robustness: 15
- Regime robustness: 10
- Sample sufficiency: 10
- Execution reliability: 5

A numeric score is necessary but not sufficient. Approval is quarantined unless the holdout is sealed, at least 100 OOS trades exist, OOS expectancy is positive, PF >= 1.2, expectancy at 2x costs is positive, drawdown <= 15%, every represented regime has positive expectancy, and execution reliability >= 98%. Score >= 80 yields paper approval only. Live promotion is deliberately a separate governance decision and must include session-specific evidence. Automated live orders additionally require a matching D1 `strategy_experiments` paper approval and an explicit, unexpired row in `live_strategy_approvals`; neither a client flag nor a high backtest score alone can authorize live deployment. Rejected/quarantined strategy versions should be retained in an immutable rejection register; never reuse sealed holdout data for tuning.

### Trade lifecycle and attribution
Use one stable tradeId/countingKey for the complete position. Persist entrySession/entryTime once, and exitSession/exitTime on close. A position crossing a session boundary remains one trade and is attributed to its entry session for entry-strategy performance; report exit-session management separately. Partial fills/exits aggregate to that same tradeId. Do not count the close as a second trade.

## Economic events and correlated markets
Configure server-only secrets: `TRADING_ECONOMICS_API_KEY`, `TWELVE_DATA_API_KEY`, `FRED_API_KEY`. Optional Cboe VIX source: `CBOE_VIX_URL` and `CBOE_VIX_BEARER_TOKEN`. Optional `EVENT_BLOCK_MINUTES` (default 30). Never commit keys. Authenticated `GET /api/intelligence` returns economic events, quotes/macro series, freshness and provider status. Twelve Data quotes are requested for XAUT, SOL and SOPH only (fixed in `trading-universe.js`); FRED fetches DGS2, DGS10, DFII10 and T10YIE. Cboe is only called when a licensed/approved endpoint is configured. Missing feeds remain unknown, never neutral. Compute rolling 20/50/100-bar correlations from aligned returns in the consuming analytics layer; quotes/macro daily series are not tick order flow.

## API
- `GET /api/intelligence`: session policy plus configured event/correlated-market context.
- `POST /api/critic` with `{action:"diagnose",session,trade}`, `{action:"score",session,strategyId,metrics}`, `{action:"lifecycle",session,trade}`, or `{action:"budget",session,experiments}`.
- Apply migration `0004_session_critic_intelligence.sql` to the configured D1 database.

## Rollout and live-trading boundary
This framework does not turn on live mode, change exchange credentials, or override existing risk authorization. Existing live execution remains available under its existing configuration. Until the strategy evaluator is wired into every bot's order-intent path and provider secrets/migrations are deployed, this is an API/policy integration rather than proof that every production bot consumes it. Never represent a strategy as live-integrated merely because the policy endpoint exists.

## Independent evidence-family voting (anti-correlation)
The decision layer groups agent and indicator evidence into six families: market structure, liquidity behaviour, momentum/volume, order flow, execution conditions, and risk/market regime. Only the first four are directional votes. Execution and risk/regime are mandatory pass/fail gates, not directional votes. Each directional family contributes at most one vote regardless of how many agents or indicators support it. Every signal must carry an explicit `correlationGroup` lineage tag; missing tags are rejected. Shared `correlationGroup` IDs are deduplicated globally across all families, not merely within one family; conflicting-direction evidence is excluded; missing/unknown evidence never counts. Indicators and agents with common underlying data/logic (for example EMA-derived votes) must be assigned the same group by the adapter.

Session minima: New York requires all four directional families; London requires at least three, including structure and liquidity; Asia requires at least two, including liquidity and momentum or order flow. All sessions require both execution and risk/regime hard gates. Existing setup-specific rules (sweep/reclaim, displacement/FVG, retest, etc.) remain additional requirements. Pass the six-family `evidenceFamilies` object to `evaluateSessionSetup`. Its result reports the counted family votes, hard gates, missing evidence and deduplication diagnostics.


## Automated execution enforcement

Every bot-originated Live order must obtain a current same-symbol, same-side approval from the central session cycle. The cycle enforces the assigned agent roster, 15-minute structure, session-specific setup family, live order-flow evidence, event-feed availability, and strict spread/slippage limits. If the central cycle or backend is unavailable, automated Live direct fallback is refused; manual Live orders retain their existing configuration and server risk checks. Asia remains paper-only. Provider keys and explicit D1 governance approvals are deployment prerequisites, not defaults.


## External intelligence providers

The backend `/api/intelligence` adapter supports the following server-side credentials:

- `TRADING_ECONOMICS_API_KEY`: primary economic-calendar provider.
- `FINNHUB_API_KEY`: economic-calendar fallback when Trading Economics is unavailable; also supplies daily FX candle context when Twelve Data is not configured.
- `TWELVE_DATA_API_KEY`: daily time-series for configured cross-asset symbols. The adapter aligns daily returns by date and calculates rolling Pearson correlation to `XAU/USD` when at least eight matched returns are available.
- `FRED_API_KEY`: Treasury nominal/real-yield and breakeven context.

Set Trading Economics and Twelve Data as encrypted Cloudflare Pages secrets for the `jp-bots` project (do not put keys in source control or Android configuration):

```sh
npx wrangler pages secret put TRADING_ECONOMICS_API_KEY --project-name jp-bots
npx wrangler pages secret put TWELVE_DATA_API_KEY --project-name jp-bots
```

The same names are listed in `backend/.dev.vars.example` for local development. After setting secrets, verify `/api/intelligence` reports `economicEvents.status = ok`, `configuredProviders.tradingEconomics = true`, `configuredProviders.twelveData = true`, and fresh instrument rows. A provider being configured does not guarantee that every symbol is available on its subscription tier.

Twelve Data's daily cross-asset returns are macro context, not tick-level order flow. The app passes the correlation and daily-return fields to Meridian; CVD, tape aggression, spread, and expected slippage continue to come from exchange market data.

## Why the agents may scan without entering

The agent cycle can return a no-trade result at several distinct stages: no strategy passes the design/OOS/holdout checks; no approved strategy emits an entry on the latest closed candle; session structure, sweep/reclaim, displacement/FVG/retest or order-flow evidence is incomplete; execution data is missing or outside spread/slippage limits; the shared indicator library disagrees; the analyst panel rejects the direction; or portfolio risk rejects the order. A 15-minute strategy is evaluated from closed candles, so the loop may inspect the same 15-minute setup repeatedly while waiting for the next close.

The session evaluator also fails closed when the economic-calendar feed is unavailable. This is intentional event-risk protection, not evidence that the strategy has found a valid entry. The app's cycle report should be used to identify the exact reason rather than relaxing risk limits or forcing an order.
