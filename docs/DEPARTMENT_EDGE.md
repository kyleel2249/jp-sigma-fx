# Department proof, risk and live-edge features

| Feature | Where | Notes |
|---|---|---|
| Backtester, scorecard, promotion gate | `trading/DeptBacktester.kt`, `trading/Scorecard.kt` | Scalping needs promotion for Live. The Day squad is demoted on a losing run; requiring promotion is a dashboard toggle. |
| Live websocket feed | `data/BitgetStream.kt` | Trades, books15, ticker, liquidations. Stale data falls back to REST. |
| Flow vetoes | `trading/FlowFilters.kt` | Absorption (trade stream), liquidation cascade, open-interest unwind, plus funding. |
| Correlation cap, volatility sizing | `trading/RiskTools.kt` | |
| Partial exit | `trading/ExecutionRouter.kt`, `/api/positions/partial-close` | Half at 1R, then a stop just past entry. Sent at most once per order. |
| Maker-first | `DirectExchange`, `backend/functions/_lib/maker.js` | Market fallback only when the post-only order is provably unfilled. |
| News pause | `trading/CalendarFeed.kt` | Weekly calendar JSON (URL changeable) plus manual list. |
| Dashboard | `ui/screens/DeptDashboard.kt` | Equity curves, pair-by-session heatmap, open risk. |
| Telegram | `trading/TelegramBridge.kt` | /status, /stop, /pause, /resume. Works while the app process is alive. |
| Server runner | `runner/`, `.github/workflows/dept-runner.yml`, `/api/strategy/dept-run` | Journals and alerts Day signals, optionally guards positions. Places no entry orders. |

## Setting up the server runner
1. Cloudflare Pages secrets: `DEPT_RUNNER_TOKEN` (32+ random characters), optionally `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`.
2. Apply D1 migrations: `cd backend && npm run d1:migrate`.
3. GitHub: secret `DEPT_RUNNER_TOKEN`, variables `BACKEND_BASE_URL` and `DEPT_RUNNER_ENABLED=true`.
4. To let the server place profit-locking stops, set `DEPT_GUARD_ENABLED = "true"` in `backend/wrangler.toml`.

Use a different Telegram bot for the server if the app also reads commands, so each has its own message queue.

## Limits
- Automated Live entries need the backend session approval gate (D1 strategy approvals, session evidence). Without a matching approval they are rejected by design.
- Backend live entries (market and post-only) carry the exchange-attached structural stop and risk-budget sizing.
- The app's direct-to-exchange fallback does not yet attach that entry stop or use that sizing; it still sends take-profit only.
- Exchange formats for websocket, liquidation, post-only and partial close follow public documentation and should be verified with a small position.
