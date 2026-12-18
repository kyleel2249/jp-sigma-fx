> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Strategy evidence and idea disposition

## Four distinct outcomes

- **Insufficient evidence**: total or out-of-sample sample is below its minimum. A negative result from a thin sample is provisional, not a genuine strategy failure. The Android Strategy Lab can place these candidates into a separately labelled, provisional Demo forward test.
- **Technical / data inconclusive**: missing, stale, duplicated or incomplete data prevents a reliable performance judgment. Repair the feed and rerun.
- **Genuine failure**: the required total and out-of-sample samples exist, but expectancy, profit factor, ordinary-cost out-of-sample performance or risk checks fail. The rejection is version-specific and retains its evidence.
- **Promising / historically profitable**: configured historical checks pass. Neither outcome independently grants Live approval; the existing Critic, ordinary-cost out-of-sample evidence, forward evidence, account authorization, direction, execution and risk controls remain authoritative.

## Research report

The weekend research JSON now includes an `evidence` object for each evaluated strategy. The Markdown report adds a dedicated **Discarded ideas and rejected strategy explanations** section with the classification, explanatory disposition, reason codes, observed sample counts and whether controlled Demo forward testing is allowed. A missing-history result is explicitly insufficient evidence rather than a failed strategy.

## Scheduler discard audit

The scheduled department runner now evaluates every signal gate and persists rejected ideas to D1 table `strategy_idea_audit`. Each row stores the exact failed filter(s), observed values, required conditions, reason, mode, symbol, agent and a bounded copy of the submitted payload. The new owner-only endpoint is:

`GET /api/strategy/ideas?limit=50&mode=demo&classification=discarded`

It requires an owner UID listed in `LIVE_TRADING_UIDS`. It also returns the existing Critic `strategy_rejections` with their stored payload/evidence. Optional filters: `before`, `mode`, `classification`, and `symbol`.

## Safety boundaries

- Low-sample and promising candidates can be observed in Demo; this evidence classifier never marks a strategy Live-approved.
- Existing server-side order validation, direction checks, session checks, exchange reconciliation and risk controls are not weakened by this change.
- Live trading enablement is not switched off or switched on by this change.
- The existing stop / TPSL configuration is deliberately untouched. No ordinary SL switch is enabled and no TPSL behavior is changed.
