# Permanent Live + Demo Environment Parity Policy

**Status: mandatory repository-wide engineering rule.**

## 1. Non-negotiable invariant

JP SIGMA FX has two continuously available execution environments:
- **LIVE** — real Bitget execution, real exchange account state and exchange-confirmed fills.
- **DEMO** — internal simulated execution using the same real-time Bitget public market-data stream, without requiring a second API key or exchange account.

Enabling, disabling, selecting or viewing Demo must never disable, pause, restart, throttle, cancel or otherwise alter Live. The assessment selector is presentation state only; it is not an execution master switch.

## 2. Shared intelligence, isolated execution

Both environments must consume the same market-data observations and the same versioned decision pipeline: agents, bots, strategy definitions and parameters, indicators, timeframes, closed-candle rules, signal generation, entry and exit decisions, session rules, risk checks, sizing decisions, and strategy/agent configuration versions.

A signal should be evaluated once by the shared decision pipeline and fanned out to both execution adapters. Do not maintain separate Demo strategy implementations.

The execution adapters are intentionally different. Live submits actual Bitget orders and reconciles exchange orders, positions, fills and fees. Demo simulates order acceptance, fills, partial fills, rejections, fees and position lifecycle from the same market snapshot. Demo must never call a private Bitget trading endpoint.

## 3. Demo must not need credentials

Demo must use the existing public market-data connection already used by the application. It must not require, request, store or read a Demo API key, secret, passphrase or exchange account.

The simulator must model executable bid/ask rather than an assumed mid-price, spread, market impact and configurable slippage, latency, available displayed liquidity and partial fills, fees, rejected orders and insufficient simulated margin, mark-to-market, realised/unrealised P&L and position lifecycle.

If required market data is missing or stale, the simulator must record that condition and refuse to invent a fill. A simulated fill must always be labelled simulated and must never be represented as an exchange-confirmed fill.

## 4. Hard isolation boundary

Every order, position, fill, balance, event and report must carry an explicit environment discriminator (LIVE or DEMO). Storage queries and accounting must filter by environment.

Demo must have no code path, credentials, permissions or network route capable of submitting, modifying or cancelling a real Bitget order. Do not implement Demo as a Live request with a different label. Live and Demo balances, positions, order IDs, ledgers, P&L and reports must never be mixed.

### Documented adapter difference: manual wallet edits

Demo's virtual wallet can be edited or reset by the user (`POST /api/demo/wallet`). Live has no equivalent: its balance and equity are whatever Bitget reports and the app never writes them. This changes no strategy decision, signal or sizing rule.

## 5. Assessment selector

The Live/Demo selector changes only which environment's records are displayed. Both engines continue running regardless of the selected view.

Switching must not stop or start either engine, change agent/bot state or strategy settings, cancel/close/modify/transfer positions, change the Live account or credentials, or alter risk limits or execution ownership.

Provide environment-specific balances, open positions, orders, fills, trade history, agent activity, logs, session reports and performance. Side-by-side comparisons must identify simulation assumptions and must not imply simulated fills equal real fills.

Each environment has its own Auto switch, shown for the environment in view. The Live switch arms Live, whose orders are also mirrored to Demo. The Demo switch arms Demo only: the same signals go to the simulator and nothing is sent to Bitget. Changing the view itself starts and stops nothing. Demo-only setup claims are stored apart from Live's.

## 6. Permanent future-change rule

**Every future change must apply equally to Live and Demo.** This includes bug fixes, new features, strategy and parameter changes, agent/bot changes, indicators, timeframes, market-data changes, risk rules, sizing, execution improvements, reporting, accounting, configuration, database schema and architecture.

A change is incomplete until both environments are updated and tested. Shared logic should be implemented once and consumed by both environments. Any unavoidable execution-adapter difference must be explicitly documented and must not create different strategy decisions.

All pull requests and direct commits must include parity verification. Changes that update only one environment must not be merged.

## 7. Required automated verification

1. Equivalent market snapshots produce the same strategy decisions and version identifiers in both environments.
2. Every active agent and bot can submit its signal to both execution adapters.
3. Demo runs without any exchange credentials.
4. Demo cannot invoke any private Bitget order, amend, cancel, leverage or position-management endpoint.
5. Live execution continues when Demo is enabled, disabled, selected or unselected.
6. The assessment selector never changes engine state.
7. All stored and reported records remain environment-isolated.
8. Simulator fills account for price side, spread, slippage, latency, liquidity, fees and partial execution.
9. Missing/stale market data never creates a simulated fill.
10. Every future shared change is covered by parity tests for both environments.

## 8. Release and deployment requirements

Demo is not production-ready merely because a selector or mock screen exists. The complete shared decision fan-out, simulator, durable Demo ledger, reporting, UI assessment selector, isolation tests and deployment migration must all be implemented before release.

Deploy schema changes before application code that depends on them. Verify backend tests, Android unit tests, Android build, Cloudflare Pages Functions build, D1 migration status and GitHub Actions results. Never claim production readiness from a successful compile alone.