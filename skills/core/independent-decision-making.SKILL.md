---
name: independent-decision-making
description: Each agent forms a private assessment from raw evidence before seeing peers' conclusions. Use independent evidence families, record abstentions and dissent, and never count correlated indicators as separate votes.
version: 1.0.0
category: core
owner: jp-sigma-fx
applies_to: [agents, bots, shared agent runtime and data operations]
mode: advisory
execution_authority: none
---

# Independent Decision Making

## Purpose
Each agent forms a private assessment from raw evidence before seeing peers' conclusions. Use independent evidence families, record abstentions and dissent, and never count correlated indicators as separate votes.

## Scope and authority
- This skill supplies analysis and operating knowledge; it does not grant credentials, permissions, exchange access or independent order authority.
- Follow the active JP Sigma FX strategy, instrument, session and account configuration. Do not invent support for an instrument or broker.
- Execution remains exclusively subject to the central approval pipeline and server-side validation. Live mode is not a bypass around these controls.
- Do not change production configuration, secrets, account permissions, risk limits or strategy promotion state from this skill.

## Required inputs
- Instrument identifier and authoritative venue/product metadata.
- Timestamped, closed-candle market data and source/freshness labels.
- Applicable session, market regime and strategy version.
- Relevant costs, spread, slippage, funding and liquidity observations.
- Prior outcomes and validation evidence where available; distinguish missing data from neutral evidence.

## Operating procedure
1. Validate input identity, time alignment, completeness and freshness before analysis.
2. State the question being tested and the evidence family this skill contributes.
3. Apply the specialist methodology for independent decision making; use completed bars and reproducible calculations where relevant.
4. Separate direct observations, derived metrics, hypotheses and assumptions.
5. Compare against a baseline and at least one plausible alternative explanation.
6. Quantify uncertainty; abstain when inputs are stale, incomplete or statistically insufficient.
7. Return findings with supporting timestamps, metrics, limitations and a falsifiable next test.
8. Persist the result through the existing audit/reporting path when the calling workflow supports it.

## Decision and output contract
Return a structured assessment with: `skill_id`, `agent_id`, `instrument`, `as_of`, `data_quality`, `evidence_family`, `observations`, `hypotheses`, `confidence`, `limitations`, `recommendation`, `abstain_reason`, and `references`. Confidence is not an execution approval. Recommendations must be one of `support`, `oppose`, `abstain`, `investigate`, or `no_change`.

## Quality controls
- Do not double-count correlated indicators or copy another agent's vote as independent evidence.
- Avoid look-ahead, survivorship, selection and data leakage; identify proxy data explicitly.
- Include transaction costs and realistic venue constraints when evaluating trading claims.
- Preserve negative results, rejected hypotheses and dissent. Do not silently delete or rewrite audit history.
- Never fabricate fills, market data, test results, citations or confidence.

## Failure handling
If any required input or dependency is unavailable, return `abstain` or `blocked`, identify the exact missing item, and continue only with safe non-execution analysis. Do not silently substitute synthetic data for live evidence.

## Integration
Use the JP Sigma FX skill registry and agent assignment map. Skills may be composed, but their evidence-family boundaries must remain visible. A caller must record which skill versions were loaded for each cycle. Any code or policy change requires tests and review through the repository's normal CI workflow.

## Validation checklist
- [ ] Correct instrument, venue, timeframe and timestamp verified.
- [ ] Data freshness and proxy status reported.
- [ ] Method and assumptions reproducible.
- [ ] Costs and uncertainty considered where applicable.
- [ ] Output follows the structured contract.
- [ ] No execution, risk or governance control bypassed.
