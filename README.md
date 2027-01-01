# JP SIGMA FX

JP SIGMA FX is a dedicated **GBPUSDUSDT Bitget perpetual** trading system. The Android app is built with Kotlin and Jetpack Compose; its backend runs on Cloudflare Pages Functions with D1 for durable execution and audit records.

## Execution environments and permanent parity rule

The permanent target architecture is **Live + parallel Demo**: Live continues real Bitget execution while Demo independently simulates execution from the same market data and shared agent/strategy decisions. Demo must not require a separate API key. Selecting Live or Demo is an assessment-view choice only and must never stop or alter either engine.

**Mandatory for every future change:** all fixes, features, strategy/agent/bot changes, risk and sizing changes, market-data changes, reporting, accounting, configuration and schema changes must apply equally to Live and Demo. Shared decision logic must be implemented once; only the execution adapters may differ. Every change requires parity tests for both environments. See [Permanent Live + Demo Environment Parity Policy](docs/EXECUTION_ENVIRONMENT_PARITY.md).

## Agents, strategies and direction

Entries come only from a qualified strategy setup. Each agent may open LONG (bullish setup) or SHORT (bearish setup), and only on its own instrument and strategy:

| Agent | Instrument | Strategy |
| --- | --- | --- |
| GBP Day Trader | GBPUSDUSDT | `FOREX:MTF_BREAK_RETEST` |
| Momentum Scalper | GBPUSDUSDT | `FOREX:SCALP_EMA_MOMENTUM` |
| Gold Day Trader | XAUUSDT | `GOLD:MTF_BREAK_RETEST` |
| Gold Scalper | XAUUSDT | `GOLD:SCALP_EMA_MOMENTUM` |

Opposite positions from different agents need Bitget hedge mode. Still applied: the FX-week market closure, the agent Off/Live switches, duplicate-setup protection and Bitget's own margin and contract rules. Gold orders follow the same Live/Demo arming as GBP/USD.

## Current execution implementation status

## Current execution behaviour

- Live places real orders on the connected Bitget account. Demo simulates separately and never falls back to Live.
- Every order request must state `requestedMode=live` or `requestedMode=demo`.
- Server Live orders require `TRADING_MODE=live`, `LIVE_TRADING_ENABLED=true`, valid Bitget credentials and the exchange's own account and contract rules.
- **The API is open access:** no sign-in is required, and the deployment workflow allowlists `*`, so any caller who can reach the backend can use it, including Live order routes. See `backend/functions/_lib/auth.js`.
- Bitget may refuse the server's network region. In that case use Device execution in the app (`docs/DEVICE_EXECUTION.md`).
- The app does not fabricate exchange fills or local P/L for a submitted Live order.

## Trading instrument and strategy

- **Only `GBPUSDUSDT` is eligible for new entries, scanning, backtesting, forward testing, and strategy signal journaling.**
- Bitget's `GBPUSDUSDT` contract is the canonical instrument. The legacy alias `GBPUSDT` is normalized to it; it is not a second market.
- All other crypto, metal, index, FX perpetual, spot FX and CFD instruments are removed from the tradable universe. Legacy non-target positions remain close/manage-only where the existing position-management path requires them.
- Exactly two strategies are permitted: the **GBPUSD Multi-Timeframe Strategy** (`FOREX:MTF_BREAK_RETEST`) and the **Momentum Scalper** (`FOREX:SCALP_EMA_MOMENTUM`, M5 EMA trend with an M1 pullback). Both may trade LONG or SHORT. The multi-timeframe strategy uses an H4 trend and structural zone, an H1 candle-close breakout, then an M5 retest and directional rejection.
- Legacy 15m/1h retest agents, the CFD scalp runner, CFD entries and spot-FX order paths are disabled.
- Entries are allowed in any session (Asia, London, New York); only FX market closure and the daily rollover pause them. Market-data freshness, directional setup evidence, spread/slippage checks, audit logging, and exchange reconciliation remain separate execution controls.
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

## Demo wallet controls

In the app: Trade tab, switch the view to **Demo**, then use **Edit equity**, **Edit wallet** or **Reset** on the Demo account card. Amounts run from 1 to 1,000,000,000 USDT. Reset discards open Demo positions (closed trades and orders are kept). Live balances come from Bitget and cannot be edited.

**Reset history** hides past Demo trades, orders and fills (open positions and the wallet stay); **Restore history** brings them back. Both Demo and Live positions have a coloured **Close** button and a **Close all** button (Live asks first).

API: `POST /api/demo/history` with `{"action":"clear"|"restore"}`, `POST /api/demo/positions/close-all`, and `POST /api/demo/wallet` with `{"action":"set_balance"|"set_equity"|"reset","amountUsdt":10000}`. `amountUsdt` is optional for `reset` (restores the starting amount). Every change is recorded in `demo_wallet_events` (migration `0029`).
