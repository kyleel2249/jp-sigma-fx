# UTA forex pair coverage assessment (2026-12-11)

Scope: the account now uses Bitget's Unified Trading Account (UTA). Goal: every Bitget forex pair is accessible and tradable from the app.
Method: read-only review of the repository at commit `e4a854c`. No build, test or deployment was run, and no code was changed.

## Already working (by code reading, not by execution)

- Entry path for forex CFDs uses UTA v3 endpoints: `/api/v3/cfd/account/instruments`, `/market/tickers`, `/account/fund-detail`, `/trade/current-positions`, `/trade/place-order`, `/trade/history-order` (`backend/functions/_lib/bitget-cfd.js`, `backend/functions/api/orders/forex-cfd.js`).
- Catalogue is not hand-picked: any 6-letter pair made of two ISO 4217 currencies is listed (`isForexCfdInstrument`), including crosses, close-only and disabled rows (shown as not tradable with a reason).
- App lists the full CFD catalogue with Scalp/Day selection and bulk "All Scalp / All Day" (`BitgetForexCard.kt`, `ForexCfdRepository.kt`). Selection keeps Bitget's exact suffix and case (`.s`, `.pro`, `.p`, none).
- Server re-validates enabled state, lot/tick rules, quote age, spread, margin, exposure and the user's pair selection before any order.

## Gaps found (not fixed here)

1. **Live CFD positions cannot be listed, closed or have TP/SL amended in the app.** Every position route (`api/positions.js`, `positions/partial-close.js`, `positions/set-tpsl.js`, `positions/history.js`, `trailing-stop.js`) calls classic v2 `/api/v2/mix/...`. CFD positions only appear internally in the exposure check in `forex-cfd.js`.
   Bitget UTA CFD endpoints that exist for this (per Bitget's UTA changelog, 2026-09-10): `/api/v3/cfd/trade/current-positions`, `/close-positions`, `/close-all-positions`, `/modify-order`, `/unfilled-order`. Request/response schemas must be confirmed against Bitget's docs and tested with a minimal order before use.
2. **Classic v2 calls will not work with a UTA key.** Bitget states that UTA API keys cannot call Classic endpoints. All USDT forex perpetual handling (`api/orders.js`, `DirectExchange.kt`, `ExecutionRouter.kt`, `api/positions*.js`, account balance, set-leverage) is v2, so forex perpetuals such as `GBPUSDUSDT` need a v3 migration (`/api/v3/trade/place-order` with `category`, `/api/v3/position/current-position`, `/api/v3/account/set-leverage`) or should be hidden while the key is UTA.
3. **Device-direct execution is v2 only.** There is no device-side CFD route, so a backend egress block leaves no CFD fallback (by design for CFDs, but it should be stated in `docs/DEVICE_EXECUTION.md`).
4. **Pair selection comparison is case-sensitive** (`selectedPairs.includes(symbol)` in `forex-cfd.js`). It works while the app sends Bitget's exact symbol; normalise both sides if other clients are added.

## Suggested order of work

1. CFD position read route (`GET /api/positions/cfd`) plus app list.
2. CFD close route with ledger entry and reconciliation by `trxId`.
3. CFD TP/SL amend through `/api/v3/cfd/trade/modify-order` (if supported for open positions) or position-level equivalent.
4. v3 migration or hiding of forex perpetuals.
5. Mocked-exchange tests for each, then one minimum-size Live test by the owner.

Nothing above has been executed against Bitget.
