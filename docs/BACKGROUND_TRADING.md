# Background auto-trading

The autonomous bots keep running when you switch tabs, leave the app, or lock the phone.

## How it works

| Piece | Role |
|---|---|
| `trading/AutoTradeController.kt` | Owns the trading loop in an app-wide coroutine scope (not a screen). Holds the running flag, open Demo position, settings and log as observable state. |
| `trading/AutoTradeService.kt` | Foreground service + 3-minute renewable partial wake lock + live-status notification with a **Stop auto-trading** action. It only keeps the process alive; it does no trading. |
| `trading/AutoTradeSnapshot.kt` | JSON snapshot of the running flag, settings and open position, written on every change. |
| `ui/screens/TradeScreen.kt` | Observes the controller and sends commands. Settings now start from the running bot's values, so reopening the tab can not change a bot that is already trading. |

Recovery: if Android kills the process, the service restarts (`START_STICKY`), the controller restores the snapshot and resumes **Demo** auto-trading with the open position intact.

## Behaviour you should know about

- **Live mode is unchanged and still conservative.** Live auto places at most one order, then pauses until you acknowledge it after checking the broker terminal. After a process kill, Live auto is **not** resumed on its own (`RESUME_LIVE_AFTER_PROCESS_DEATH = false` in the controller).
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
- The loop, service and screen changes were written against the repository's existing APIs but have **not been compiled or run on a device or emulator**. Run the `android` CI job, then test on a real phone: start Auto in Demo, switch tabs, press Home, lock the screen for 10+ minutes, and confirm log lines and the notification keep updating.
