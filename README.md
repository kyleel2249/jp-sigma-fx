# JP SIGMA FX

Android-first, **demo-first** AI-assisted scalping platform. Live (real-money) execution is locked; the app trades a simulated Demo account against real public market data.

> Source in this repository is not the same as a running service. Firebase, Cloudflare (Worker + D1) and exchange or data-provider keys must be configured by you. See [Setup](#setup).

## Architecture

| Part | Path | Notes |
|---|---|---|
| Mobile app | `apps/mobile` | Expo / React Native (Android package `com.jpsigmafx.app`), Firebase sign-in, SVG live chart |
| API (production) | `services/worker` | Cloudflare Worker + **D1** database + Durable Object market feed (Binance and Bitget public WebSockets) and owner-only MT5 broker gateway (MetaApi / self-hosted bridge) |
| MT5 terminal bridge | `services/mt5-bridge` | Optional Windows service using the official MetaTrader5 Python package; forwards broker candles, quotes, account state and orders |
| Legacy API | `services/api` | Earlier Fastify / PostgreSQL implementation, kept for reference and its tests |
| Shared contracts | `packages/contracts` | Types shared between app and API |
| Archived scaffold | `reference/no-d1-v2` | Not built or deployed; see its README for what was merged |

Auth: Firebase ID tokens are verified by the Worker. Money is stored as scaled integers (10^10) and all risk maths uses integer / BigInt arithmetic.

## Features

**Trading (Demo)**
- Four deterministic agents (trend, momentum, volatility, scalping), an **order flow** agent (book imbalance, liquidity walls, volume delta, absorption/rejection, multi-timeframe trend; see `docs/ORDER_FLOW.md`) and a manual **order ticket** with risk-based sizing and live reward/risk.
- Server-side risk engine: daily loss, drawdown, position and exposure limits, stale-data and bad-quote rejection, **spread cap**, **loss-streak lockout** (4 losses in a row pauses new orders for up to 6 h), global switch and latched emergency stop.
- **Stop-loss / take-profit enforcement**: a scheduled check (every minute) and an on-demand check when positions are listed close positions whose level was hit, through the same simulated close as a manual close.
- Idempotent orders, simulated spread, slippage and fees, full ledger and audit trail.

**Analysis**
- Live candlestick chart (react-native-svg): MA20, EMA20, Bollinger Bands, VWAP, RSI, MACD; pinch zoom and pan; entry / SL / TP lines with drag-to-edit (stop can only be tightened). The Markets screen can switch between exchange feeds and broker-native MT5 candles from MetaApi Cloud or the self-hosted Windows bridge.
- **Order flow analysis** panel on the Markets tab: composite score, signal gates, per-component breakdown, liquidity walls drawn on the chart, cumulative delta, and a risk-sized plan that is dry-run through the risk engine before you can place it.
- **Backtesting** of all strategies plus a configurable **EMA cross** (long and short, SL/TP %), mark-to-market drawdown, fees and slippage. Up to 20 runs per hour.
- **Performance** analytics from the real Demo ledger and a **trade journal** (notes, lessons, rating, tags per closed trade).

**Platform**
- Owner-only, encrypted in-app **API key manager** (keys are write-only and never stored on the phone).
- Offline cache for candles and the dashboard snapshot, in-app update check, email verification and password reset.
- CI builds a release APK on every push to `main`, verifies it contains every feature, and publishes it to the `latest` release and the single-commit `apk-latest` branch (`android/app/`).

## Setup

1. **Firebase**: create the project and set the Expo public values in `apps/mobile/.env` (see `docs/FIREBASE_SETUP.md`).
2. **Cloudflare**: create the D1 database, then deploy with `.github/workflows/cloudflare-free-deploy.yml` (applies migrations in `services/worker/migrations`, deploys the Worker, syncs your GitHub secrets to Worker secrets).
3. **Worker secrets** (Cloudflare or GitHub secrets): `SECRETS_ENCRYPTION_KEY` (32+ random characters, needed to save keys in the app), `LIVE_TRADING_UID` (your Firebase UID; unlocks the owner-only key manager), plus any provider or AI keys. For MT5, configure `MT5_API_TOKEN` and `MT5_ACCOUNT_ID` for MetaApi, and/or `SELF_HOSTED_MT5_BASE_URL`, `SELF_HOSTED_MT5_TOKEN`, and `SELF_HOSTED_MT5_ACCOUNT_ID` for the Windows bridge. Set `MT5_PROVIDER` to choose the default execution account. See [MT5 Integration](docs/MT5_INTEGRATION.md). Keys can also be entered in the app (Safety tab).
4. **Android**: push to `main`; download `jp-sigma-fx.apk` from the `latest` release. The APK is signed with Expo's default debug key (fine for testing; use your own keystore before Play Store).

## Local development

Requirements: Node.js 22, npm 10+, Android Studio / SDK.

```bash
npm install
npm run dev:mobile          # Expo
npm run typecheck           # api, mobile, worker
npm test                    # api, mobile and worker suites
```

Worker locally: `cd services/worker && npx wrangler dev` (needs a local D1; see `package.json` scripts).

## Safety notes

- Demo only. Past simulated or backtested results do not predict real performance.
- Exchange keys entered in the app are for **testnet**; use trade-only, no-withdrawal, IP-restricted keys.
- Live trading remains locked behind several independent gates (see `docs/LIVE_TRADING.md` and `docs/RELEASE_GATES.md`).

More documentation lives in `docs/`.
