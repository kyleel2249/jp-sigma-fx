# Live accounting: Bitget history, ledger, equity and reconciliation

Everything about the LIVE account is derived from one permanent ledger of Bitget records, each stored once under the
exchange's own id. Nothing keeps a running counter, so an imported trade can be applied exactly once however often it
is fetched.

| Piece | Where | What it does |
|---|---|---|
| Importer | `accounting/BitgetHistoryImporter.kt`, `BitgetHistoryModels.kt` | Pages Bitget `fill-history` (key: `tradeId`), account `bill` (key: `billId`), `accounts` and `all-position`, in 30-day windows, newest first with `idLessThan`, until an empty page. First run backfills 90 days; later runs re-read the last 10 minutes. A cursor only advances when its stream was read completely. |
| Ledger | `accounting/TradeLedger.kt` | Append-only `history/live_ledger.jsonl`. Key `fill:<tradeId>` / `bill:<billId>`; a repeat is ignored, a repeat with different content is counted as a conflict and the first record is kept. Torn lines are isolated, bad lines skipped, nothing deleted. |
| Trade assembly | `accounting/TradeAssembler.kt` | Builds closed trades from fills (hedge mode by label, one-way mode by netting, flips split). Trade id = `bitget:<symbol>:<side>:<first tradeId>`. Net = gross P&L - fees (opening and closing) + funding. Identity: closed trades + open-position remainder + unallocated funding = all fills and funding. |
| Portfolio accounting | `accounting/PortfolioAccounting.kt` | Realised profit = gross P&L - fees + funding, from unique rows. Transfers are tracked separately and never counted as profit. |
| Equity engine | `EquityEngine` | Bitget's account figures are shown as equity; wallet = equity - unrealised. Without them it estimates from the anchor plus ledger flows and says so. |
| Reconciliation | `EquityEngine.reconcile` | See below. |
| Glue | `accounting/LiveAccounting.kt` | 60 s loop, direct (device keys) or backend transport, journal sync, Live risk figure, snapshot for the UI. |

## Journal
`LiveAccounting.syncJournal` gives every closed Live trade one report whose P&L equals the ledger net. A trade the app
placed already has a report from `LiveCloseRecorder` (with its strategy); it is matched by symbol, side, close time
(+-3 min) and prices (0.2 %), never duplicated, and its P&L is amended (`JournalArchive.amend`, last line per id wins).
A trade made on Bitget directly gets a report with the deterministic id. A trade the app is still about to record is
left to the recorder for that pass. The old position-history importer was removed so nothing is imported twice.
`RiskGuard.syncRealizedToday` sets (not adds) today's Live figure from the ledger.

## Dashboard and journal screens
Home (Live mode): equity, wallet, unrealised, available, realised profit today and since import, closed trades, sync
time and the reconciliation badge with per-check detail. Trade reports card: DEMO and LIVE totals for the chosen period
plus the Bitget ledger line.

## Pre-entry reconciliation

Before a new Live entry, the Android execution router forces an exchange-position refresh when there are open Live positions
and the last successful reconciliation is older than 45 seconds. If the exchange cannot be read, the existing Live
safety gate remains fail-closed; the refresh does not mark stale positions as reconciled.

## Reconciliation checks
| Check | JP SIGMA | Bitget |
|---|---|---|
| Wallet balance | anchor wallet + fills, funding and transfers after the anchor | `accountEquity - unrealizedPL` |
| Unrealised P&L | sum of (mark - entry) x size over open positions | account `unrealizedPL` |
| Account equity | JP wallet + JP unrealised | `accountEquity` |
| Trade net / realised / fees | fills | `bill` rows of trade type, same window |

Tolerance is max(0.02 USDT, 0.01 % of the figure) (unrealised also allows for price movement between the two calls).
OK within tolerance, WARN within 5x, MISMATCH beyond. Realised and fees alone are capped at WARN when the net agrees
(a bill may label the split differently). No bills or no account means UNAVAILABLE, never a match.

The **anchor** is Bitget's wallet balance at first sync. A deposit, withdrawal or transfer the ledger cannot see shows
as a wallet difference; use "Measure wallet from Bitget again" afterwards. It is never automatic.

## Backend routes
`GET /api/history/{fills,bills,account,positions}` (Firebase auth, Live-gated like `/api/positions/history`). Only
whitelisted, validated parameters are forwarded; Bitget's JSON is returned as `{ok, payload}`.

## Assumptions to confirm on the first live sync
These come from Bitget's v2 documentation and could not be exercised without credentials. The reconciliation card
shows immediately if one is wrong.
1. `feeDetail[].totalFee` is negative for a charged fee.
2. `accountEquity` includes unrealised P&L (`AccountFigures.equityIncludesUnrealized`).
3. A bill's net wallet change is `amount + fee`.
4. Bill business types `contract_settle_fee` (funding), `open_*`/`close_*`/`force_*` (trades), `trans_*` (transfers).
   Unknown types are stored and listed but not counted.
5. History older than the 90-day backfill is not imported; an orphan close derives its entry from price and P&L.

## Tests
`app/src/test/.../accounting/LiveAccountingTest.kt`, `JournalAmendTest.kt`, `backend/test/bitget-history.test.js`.
