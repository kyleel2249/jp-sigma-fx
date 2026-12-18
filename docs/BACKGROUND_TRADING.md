> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Background auto-trading

The autonomous bots keep running when you switch tabs, leave the app, or lock the phone.

## How it works

| Piece | Role |
|---|---|
| `trading/AutoTradeController.kt` | Owns the trading loop in an app-wide coroutine scope (not a screen). Holds the running flag, open Demo position, settings and log as observable state. |
| `trading/AutoTradeService.kt` | Foreground service + 3-minute renewable partial wake lock + live-status notification with a **Stop auto-trading** action. It only keeps the process alive; it does no trading. |
| `trading/AutoTradeSnapshot.kt` | JSON snapshot of the running flag, settings and open position, written on every change. |
| `ui/screens/TradeScreen.kt` | Observes the controller and sends commands. Settings now start from the running bot's values, so reopening the tab can not change a bot that is already trading. |

Recovery: if Android kills the process, the service restarts (`START_STICKY`), the controller restores the snapshot and resumes **Demo and Live** auto-trading (a Demo position is restored intact; Live positions live on the exchange with their own TP/SL).

## Behaviour you should know about

- **Live runs continuously, like Demo.** It no longer stops after one order or waits for you to acknowledge it in the broker terminal, and it resumes by itself after a process kill (`RESUME_LIVE_AFTER_PROCESS_DEATH = true`). A manual Live order no longer switches Auto off either. A leftover "awaiting reconciliation" flag from an older build is cleared on start.
- **Live pacing:** after each Live entry attempt (accepted, rejected or risk-blocked) the bot waits 30 s (60 s after a risk block) before scanning again; a risk block (for example the daily loss limit) logs and retries instead of stopping Auto. Live only scans traded Bitget pairs that have no active order, since the ledger allows one active order per symbol.
- **Safety nets that remain, because they protect the account rather than gate the bot:** the weekend guard, the `SafetyGate` checks (stale prices, no execution route, unreconciled orders, missing exchange-side TP/SL, daily loss limit, loss streak, exposure limits), the order ledger's duplicate prevention, and exchange-side TP/SL on every order. The default open-position limit is now 5 (was 1). Tune the limits in `RiskConfig` (`TradingSettings.kt`).
- The service also holds a Wi-Fi lock so price feeds and orders keep flowing with the screen off.
- Saturday/Sunday: no new auto trades. An already-open Demo position is now still managed (TP/SL checked) until it closes, then auto stops. Previously it was left unmanaged.
- Stalled loop protection: errors back off (3 s per consecutive error, max 30 s) and 10 consecutive errors stop auto-trading with a log line. The notification shows how long ago the last check ran.
- An order in flight is never cancelled half way by a Stop press; the order and its bookkeeping complete first.
- Auto-trading now uses the risk guard matching the active account (Live or Demo); it previously evaluated against the Demo ledger even in Live.
- The take-profit/stop-loss prices shown on an auto position now match the percentages actually used to exit.

## Phone settings that matter

1. **Notifications** (Android 13+): allow, so the status notification is visible.
2. **Unrestricted battery use**: tap *Allow unrestricted battery use* on the Trade tab. Without it many phones pause network access when the screen has been off for a while, even with a foreground service. Some makers (Xiaomi, Huawei, Oppo, Vivo, Samsung) add their own "auto-start" / "sleeping apps" list: add Scalper Bot there too.
3. Do not swipe the app away with a force-stop; that is the one thing Android will not let a service survive.

The service is declared `dataSync|specialUse`. On Android 14+ it starts as `specialUse`, which has no run-time cap (a `dataSync` service is stopped by Android 15 after about 6 hours). This suits a directly installed APK; Google Play requires a declared justification for `specialUse`.

## Verification status

- `AutoTradeSnapshotTest` covers the snapshot round trip, corrupt input and config sanitising.
- The Android unit-test suite and debug/release APK builds passed in GitHub Actions run #119 for commit `c196ae3a7addfad7a36ff64beb2065afd22ca2c9`. This does not prove OEM background execution on a physical device. Still test on a real phone: start Auto in Demo, switch tabs, press Home, lock the screen for 10+ minutes, and confirm log lines and the notification keep updating.
