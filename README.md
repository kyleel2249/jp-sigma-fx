# JP SIGMA FX

JP SIGMA FX is a dedicated **GBPUSDUSDT Bitget perpetual** trading system. The Android app is built with Kotlin and Jetpack Compose; its backend runs on Cloudflare Pages Functions with D1 for durable execution and audit records.

## Live-only execution

**Live is the only supported execution mode. There is no Demo account, paper wallet, simulated fill path, or Demo-to-Live mirroring.**

- The app always resolves its execution mode to Live. Account-mode switching is disabled.
- Home and Assets read balances from the connected Bitget account.
- Trade positions and order status come from the exchange order ledger; local simulated positions are not created or restored.
- Startup removes the legacy local Demo wallet, balance, mirroring preferences, and simulated-position snapshot data.
- The backend rejects requests with a missing, Demo, or paper execution mode. It never returns a successful simulated order.
- Live orders require `TRADING_MODE=live`, `LIVE_TRADING_ENABLED=true`, an explicitly authorized UID in `LIVE_TRADING_UIDS`, valid Bitget credentials, and the exchange's actual account, instrument, margin, quantity and contract rules.
- A missing or invalid Live configuration fails closed. It does not fall back to simulation.

The historical migration `0009_demo_exchange.sql` is retained so existing migration history remains valid. Migration `0020_remove_demo.sql` drops the retired simulated-exchange table.

## Trading instrument and strategy

- **Only `GBPUSDUSDT` is eligible for new entries, scanning, backtesting, forward testing, and strategy signal journaling.**
- Bitget's `GBPUSDUSDT` contract is the canonical instrument. The legacy alias `GBPUSDT` is normalized to it; it is not a second market.
- All other crypto, metal, index, FX perpetual, spot FX and CFD instruments are removed from the tradable universe. Legacy non-target positions remain close/manage-only where the existing position-management path requires them.
- The only permitted entry strategy is **GBPUSD Multi-Timeframe Strategy** (`FOREX:MTF_BREAK_RETEST`): H4 trend and structural zone, H1 candle-close breakout, then M5 retest and directional rejection.
- Legacy 15m/1h retest agents, Forex scalping strategies, CFD entries and spot-FX order paths are disabled.
- London and New York session policy, market-data freshness, directional setup evidence, spread/slippage checks, Critic audit, and exchange reconciliation remain separate execution controls.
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
