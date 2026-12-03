# Gold breakout/retest scheduler integration

## What is automated
- GitHub Actions invokes `POST /api/strategy/gold-scan` every 15 minutes.
- The endpoint requires a dedicated scheduler secret and verifies that the Bitget XAUTUSDT USDT-futures contract is currently listed as normal.
- It reads only completed 15m and 1h candles, applies the existing 1h EMA trend filter and 15m breakout/retest/rejection rules, and persists the breakout/retest state in D1.
- Confirmed BUY/SELL signals are written to an idempotent D1 signal journal. Repeated scheduler runs for the same completed candle do not create duplicate signals.
- The scheduler never places an order. Orders continue to use the existing authenticated `POST /api/orders` route, which enforces UID authorization, live-mode flags, exchange credentials, exchange-side contract sizing, current account position checks, exposure limits, and exchange-side stop-loss/take-profit.

## One-time deployment configuration
1. Add a GitHub Actions repository secret named `GOLD_SCHEDULER_TOKEN` containing a randomly generated value of at least 32 characters.
2. Add the same value as a Cloudflare Pages secret named `GOLD_SCHEDULER_TOKEN` for project `jp-bots`.
3. Ensure `BACKEND_BASE_URL` is a GitHub repository variable pointing to the deployed Pages origin (the default is `https://jp-bots.pages.dev`).
4. For automatic live orders, configure repository variables `GOLD_AUTO_EXECUTE=true`, `GOLD_AUTOTRADE_UID` (the Firebase UID of the account), `GOLD_AUTO_CAPITAL_USD`, `GOLD_AUTO_LEVERAGE`, and `GOLD_AUTO_MAX_RISK_USD`. The UID must also be explicitly included in `LIVE_TRADING_UIDS`. Keep the sizing values within your account's intended risk budget. The defaults deliberately leave automatic execution off.
5. Push to `main`. The CI deployment job applies D1 migrations before deploying. The separate scheduler workflow then runs every 15 minutes; it can also be started manually from GitHub Actions.

Do not commit the scheduler token or exchange credentials to the repository.

## Instrument support boundary
The current market-data and live execution adapters support Bitget USDT perpetuals. This scheduler deliberately scans only XAUTUSDT and verifies its contract dynamically. XAUUSD, XAUAUD, XAUEUR and XAUJPY remain registered strategy identities but are not tradable through the current adapter; they require a suitable provider, symbol mapping, contract metadata and separately tested execution adapter.

## Live execution boundary
When `GOLD_AUTO_EXECUTE=true` is explicitly configured, the scheduler may submit XAUTUSDT orders through the same Bitget live-order adapter used by `/api/orders`. It requires `TRADING_MODE=live`, `LIVE_TRADING_ENABLED=true`, a `GOLD_AUTOTRADE_UID` present in `LIVE_TRADING_UIDS`, Bitget credentials, a working D1 order ledger, configured capital/leverage/maximum-risk values, valid current exchange positions, a fresh price within the ATR drift threshold, valid contract sizing and all existing server-side risk limits. A signal is atomically claimed before any exchange request; ambiguous submissions are never retried automatically. The defaults deliberately keep Gold auto-execution off and do not change the app's existing Live trading controls. A blank UID allowlist authorizes nobody.
