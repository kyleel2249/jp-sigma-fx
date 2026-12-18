# JP SIGMA FX: repository assessment

Historical assessment snapshot. The Live-only implementation and its tests have since been updated; use the current source and CI results rather than the old file-scope observations below.

## Requirements

| Requirement | Finding |
|---|---|
| Futures, forex and CFD trading | Bitget USDT FX perpetuals and Bitget Forex CFDs are documented as implemented. |
| Execution mode | Live only. Demo wallet, simulated execution, Demo mirroring and local simulated-position management have been removed. Backend requests without explicit Live mode are rejected. |
| Live always enabled | On in `wrangler.toml`: `TRADING_MODE=live`, `LIVE_TRADING_ENABLED=true`, `LIVE_TRADING_UIDS=*`. |

## Intended risk configuration (owner decision, to remain as is)

The owner has confirmed that the following settings are intended and must remain unchanged:

- Live trading open to every signed-in account (`LIVE_TRADING_UIDS=*`).
- Stop-loss off (`STOP_LOSS_ENABLED=false`); Live entries carry a take-profit only.
- Maximum leverage 50, up to 8 open positions, total exposure $2,500.
- Demo-to-Live mirroring is removed; no simulated account is available.

Governance modes (17 Dec 2026, current owner configuration): `backend/wrangler.toml` sets `STRATEGY_GOVERNANCE_MODE=self_approve` and `PORTFOLIO_RISK_MODE=enforce`. Automated Live orders need no per-strategy validation, approval row, promotion, ranking or evidence quorum; the Critic review is still stored for audit. Trading window, fresh data, measured spread and slippage, the news window, exposure limits and exchange-side order checks still refuse an order. On the phone the entry policy is OPEN (applied once on first start), every agent, department and Day-style bot is switched to Live, and a failed governance verdict is recorded in the decision audit and passed through.

Residual exposure of these settings, recorded for reference: any signed-in account can place orders through the server-held venue keys, losing trades are not stopped, and leveraged instruments can lose more than the amount deposited.

## Other items (not risk settings)

1. **Leaked key in git history.** An Infura project key was committed in plain text in earlier versions of `wrangler.toml` (the setting has since been removed from the file). Rotate it; removing it from the file does not remove it from history.
2. **Unvalidated execution.** The README states the forex strategy has not been validated, and the CFD engine has not been exercised against Bitget.
3. **Workflow hygiene.** Review the signing-key backup/restore/generate workflows for secret exposure, and confirm that `ci.yml` does not print secrets.
4. **Bitget egress.** The backend is placed in `aws:sa-east-1` to avoid Bitget geo-blocks. Confirm that this complies with Bitget's terms for your jurisdiction.

Past performance and test results do not guarantee profitability.
