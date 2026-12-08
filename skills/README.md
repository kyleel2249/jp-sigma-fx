# JP Sigma FX Skills Library

This is the versioned, repository-owned skill library for agents, bots and supporting services.

## Loading contract
Every agent receives the shared core skill pack plus the specialist skills mapped in `index.json`. The app-side registry is a compact runtime assignment map; the markdown files are the authoritative instructions. The cycle report records the loaded skill IDs and registry version.

Skills are advisory knowledge, not executable permissions. No skill can authorize an order, change account settings or bypass the server-side order route. Live orders continue through the existing server approval, strategy evidence, risk, selected-instrument, session, exchange validation and reconciliation controls. A skill outage must never weaken those controls.

## Layout
- `core/`: shared agent behavior, data integrity and coordination
- `trading/`, `institutional/`: strategy and price-action knowledge
- `predictive/`: forecasting and quantitative research
- `market_intelligence/`: macro, venue, liquidity and order-flow context
- `execution/`, `risk/`: operational and capital controls
- `backtesting/`, `governance/`: qualification and independent review
- `reporting/`, `engineering/`: observability and software delivery

## File contract
Each skill uses YAML frontmatter and defines purpose, authority, inputs, procedure, output schema, quality controls, failure handling, integration and validation. Pin versions in the registry and record loaded skill IDs per agent cycle.

## Safety boundary
The library does not grant trade authority. Live mode remains available subject to the same mandatory existing gates. Missing data, invalid instruments, unapproved strategies, risk failures or unverified exchange state must fail closed for new orders while position management and monitoring continue.

## Maintenance
Changes to skills require a version bump, reviewer-visible diff and tests of the registry. Do not edit production logic solely to alter skill prose. Keep skills concise, testable and tied to observable evidence.
