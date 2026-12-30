# JP SIGMA FX

JP SIGMA FX is a dedicated **GBPUSDUSDT Bitget perpetual** trading system. The Android app is built with Kotlin and Jetpack Compose; its backend runs on Cloudflare Pages Functions with D1 for durable execution and audit records.

## Execution environments and permanent parity rule

The permanent target architecture is **Live + parallel Demo**: Live continues real Bitget execution while Demo independently simulates execution from the same market data and shared agent/strategy decisions. Demo must not require a separate API key. Selecting Live or Demo is an assessment-view choice only and must never stop or alter either engine.

**Mandatory for every future change:** all fixes, features, strategy/agent/bot changes, risk and sizing changes, market-data changes, reporting, accounting, configuration and schema changes must apply equally to Live and Demo. Shared decision logic must be implemented once; only the execution adapters may differ. Every change requires parity tests for both environments. See [Permanent Live + Demo Environment Parity Policy](docs/EXECUTION_ENVIRONMENT_PARITY.md).

## Current execution implementation status

**The currently deployed execution implementation remains Live-only until the complete isolated Demo engine, durable Demo ledger, shared signal fan-out, assessment UI and parity tests have been implemented and verified.** Do not treat this policy or a Demo selector/mock screen as proof that Demo is operational.



- The app always resolves its execution mode to Live. Account-mode switching is disabled.
- Home and Assets read balances from the connected Bitget account.
- Trade positions and order status come from the exchange order ledger; local simulated positions are not created or restored.
- The backend rejects requests without an explicit Live execution mode.
- Live orders require `TRADING_MODE=live`, `LIVE_TRADING_ENABLED=true`, an explicitly authorized UID in `LIVE_TRADING_UIDS`, valid Bitget credentials, and the exchange's actual account, instrument, margin, quantity and contract rules.
- A missing or invalid Live configuration fails closed. It does not fall back to simulation.

## Trading instrument and strategy

- **Only `GBPUSDUSDT` is eligible for new entries, scanning, backtesting, forward testing, and strategy signal journaling.**
- Bitget's `GBPUSDUSDT` contract is the canonical instrument. The legacy alias `GBPUSDT` is normalized to it; it is not a second market.
- All other crypto, metal, index, FX perpetual, spot FX and CFD instruments are removed from the tradable universe. Legacy non-target positions remain close/manage-only where the existing position-management path requires them.
- The only permitted entry strategy is **GBPUSD Multi-Timeframe Strategy** (`FOREX:MTF_BREAK_RETEST`): H4 trend and structural zone, H1 candle-close breakout, then M5 retest and directional rejection.
- Legacy 15m/1h retest agents, Forex scalping strategies, CFD entries and spot-FX order paths are disabled.
- Entries are allowed in any session (Asia, London, New York); only FX market closure and the daily rollover pause them. Market-data freshness, directional setup evidence, spread/slippage checks, Critic audit, and exchange reconciliation remain separate execution controls.
- The app does not fabricate exchange fills or local P/L for a submitted Live order.

## Repository layout

- `app/`: Android app, screens, trading engine, exchange integration and tests.
- `backend/functions/`: Cloudflare Pages API and execution functions.
- `backend/migrations/`: D1 schema history and forward migrations.
- `.github/workflows/`: CI, Android builds and backend verification.
- `docs/`: architecture, deployment, strategy and execution documentation.

## Build and verification

Backend:

```cmd
cd backend
npm ci
npm test
```

Android:

```cmd
gradlew.bat testDebugUnitTest assembleDebug
```

CI also compiles Cloudflare Pages Functions, runs backend and Android tests, builds the installable APKs, and validates the APK outputs.

## Deployment configuration

The production Worker configuration is in `backend/wrangler.toml`. Keep Live execution disabled unless the intended Bitget account credentials and UID authorization are configured. Never commit API secrets; configure them as Cloudflare secrets and GitHub Actions secrets where required.

See [Instrument and strategy status](docs/INSTRUMENT_AND_STRATEGY_STATUS.md), [Deployment](docs/DEPLOYMENT.md), [Bitget connectivity](docs/BITGET_CONNECTIVITY.md), [Device execution](docs/DEVICE_EXECUTION.md), and [Live auto trading](docs/LIVE_AUTO_TRADING.md).
