# JP Sigma FX Skills Library

Versioned skill instructions for agents, bots and services. Every agent loads the shared core pack plus role-specific skills from `index.json`. Markdown files are authoritative; the runtime registry records the skill IDs and versions loaded per cycle.

## Directories
- core: shared behavior, coordination, data quality and sessions
- trading / institutional: strategy and price-action methods
- predictive: forecasting and quantitative research
- market_intelligence: macro, liquidity, venue and order-flow context
- execution / risk: order lifecycle and capital controls
- backtesting / governance: qualification and independent review
- reporting / engineering: observability and software delivery

## Safety boundary
Skills are advisory knowledge, except `demo-trading` and `live-trading`, which permit their holder to place orders in that mode. Every trading agent holds both; Critic and Internal Audit hold neither. No skill grants credentials, bypasses the server approval route or disables existing Live checks. Live remains available through the current central pipeline with its strategy evidence, account authorization, risk, instrument, session, exchange and reconciliation requirements. A skill-loading failure must never weaken order controls.

## Maintenance
Bump skill versions when methodology changes. Preserve rejected evidence and audit history. Keep specialist evidence families independent. Validate registry references and runtime assignments in CI.
