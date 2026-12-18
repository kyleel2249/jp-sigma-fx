
# Background auto-trading

The autonomous bots keep running when you switch tabs, leave the app, or lock the phone.

## How it works

| Piece | Role |
|---|---|
| `trading/AutoTradeService.kt` | Foreground service + 3-minute renewable partial wake lock + live-status notification with a **Stop auto-trading** action. It only keeps the process alive; it does no trading. |
| `trading/AutoTradeSnapshot.kt` | JSON snapshot of the running flag, settings and open position, written on every change. |
| `ui/screens/TradeScreen.kt` | Observes the controller and sends commands. Settings now start from the running bot's values, so reopening the tab can not change a bot that is already trading. |


## Behaviour you should know about

- **Live pacing:** after each Live entry attempt (accepted, rejected or risk-blocked) the bot waits 30 s (60 s after a risk block) before scanning again; a risk block (for example the daily loss limit) logs and retries instead of stopping Auto. Live only scans traded Bitget pairs that have no active order, since the ledger allows one active order per symbol.
- **Safety nets that remain, because they protect the account rather than gate the bot:** the weekend guard, the `SafetyGate` checks (stale prices, no execution route, unreconciled orders, missing exchange-side TP/SL, daily loss limit, loss streak, exposure limits), the order ledger's duplicate prevention, and exchange-side TP/SL on every order. The default open-position limit is now 5 (was 1). Tune the limits in `RiskConfig` (`TradingSettings.kt`).
- The service also holds a Wi-Fi lock so price feeds and orders keep flowing with the screen off.
- Stalled loop protection: errors back off (3 s per consecutive error, max 30 s) and 10 consecutive errors stop auto-trading with a log line. The notification shows how long ago the last check ran.
- An order in flight is never cancelled half way by a Stop press; the order and its bookkeeping complete first.
- The take-profit/stop-loss prices shown on an auto position now match the percentages actually used to exit.

## Phone settings that matter

1. **Notifications** (Android 13+): allow, so the status notification is visible.
2. **Unrestricted battery use**: tap *Allow unrestricted battery use* on the Trade tab. Without it many phones pause network access when the screen has been off for a while, even with a foreground service. Some makers (Xiaomi, Huawei, Oppo, Vivo, Samsung) add their own "auto-start" / "sleeping apps" list: add Scalper Bot there too.
3. Do not swipe the app away with a force-stop; that is the one thing Android will not let a service survive.

The service is declared `dataSync|specialUse`. On Android 14+ it starts as `specialUse`, which has no run-time cap (a `dataSync` service is stopped by Android 15 after about 6 hours). This suits a directly installed APK; Google Play requires a declared justification for `specialUse`.

## Verification status

- `AutoTradeSnapshotTest` covers the snapshot round trip, corrupt input and config sanitising.
