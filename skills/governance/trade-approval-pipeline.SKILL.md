---
name: trade-approval-pipeline
description: Version the full chain: signal, independent evidence, session eligibility, strategy qualification, risk approval, server validation, exchange acceptance and reconciliation. Missing or stale evidence blocks new entries.
version: 1.0.0
category: governance
owner: jp-sigma-fx
applies_to: [agents, bots, services]
mode: advisory
execution_authority: none
---

# Trade Approval Pipeline

## Purpose
Version the full chain: signal, independent evidence, session eligibility, strategy qualification, risk approval, server validation, exchange acceptance and reconciliation. Missing or stale evidence blocks new entries.

## Scope and authority
- This skill supplies analysis and operating knowledge; it grants no credentials, permissions, exchange access or independent order authority.
- Follow active JP Sigma FX strategy, instrument, session and account configuration. Never invent broker or instrument support.
- Execution remains subject to central approval and server-side validation. Live mode does not bypass those controls.
- Do not alter production configuration, secrets, account permissions, risk limits or strategy promotion state.

## Required inputs
- Instrument identity and authoritative venue/product metadata.
- Timestamped closed-candle data and source/freshness labels.
- Applicable session, market regime and strategy version.
- Costs, spread, slippage, funding and liquidity observations where relevant.
- Prior outcomes and validation evidence; distinguish missing data from neutral evidence.

## Operating procedure
1. Validate identity, time alignment, completeness and freshness before analysis.
2. State the question being tested and the evidence family contributed by this skill.
3. Apply the specialist methodology for trade approval pipeline using reproducible calculations and closed bars where relevant.
4. Separate observations, derived metrics, hypotheses and assumptions.
5. Compare against a baseline and at least one plausible alternative explanation.
6. Quantify uncertainty; abstain when inputs are stale, incomplete or statistically insufficient.
7. Return findings with timestamps, metrics, limitations and a falsifiable next test.
8. Persist results through the existing audit/reporting path when supported by the caller.

## Decision and output contract
Return: `skill_id`, `agent_id`, `instrument`, `as_of`, `data_quality`, `evidence_family`, `observations`, `hypotheses`, `confidence`, `limitations`, `recommendation`, `abstain_reason`, `references`. Recommendations: `support`, `oppose`, `abstain`, `investigate`, `no_change`. Confidence is never execution approval.

## Quality controls
- Do not double-count correlated indicators or copy peer votes as independent evidence.
- Prevent look-ahead, survivorship, selection and data leakage; label proxy data explicitly.
- Include realistic transaction costs and venue constraints in trading evaluations.
- Preserve negative results, rejected hypotheses and dissent. Never fabricate fills, data, tests or citations.

## Failure handling
If required inputs or dependencies are unavailable, return `abstain` or `blocked`, identify the missing item and continue only with safe non-execution analysis. Never silently replace live evidence with synthetic data.

## Integration
Use the versioned JP Sigma FX skill registry and agent assignment map. Record loaded skill IDs per cycle. Skills may compose, but evidence-family boundaries remain visible. Code or policy changes require tests and normal CI review.

## Validation checklist
- [ ] Correct instrument, venue, timeframe and timestamp verified.
- [ ] Data freshness and proxy status reported.
- [ ] Method and assumptions reproducible.
- [ ] Costs and uncertainty considered where applicable.
- [ ] Output follows the structured contract.
- [ ] No execution, risk or governance control bypassed.
