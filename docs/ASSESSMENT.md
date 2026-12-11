# JP SIGMA FX: repository assessment

Scope: a read-only review of `README.md`, `.env.example`, `backend/wrangler.toml`, and the top-level and workflow file listings at commit `229c051`. No build, lint or test was run. No code or configuration was changed. Items not reviewed: Android sources, `backend/functions`, Firestore rules, `runner/`, test suites and `ci.yml` contents.

## Status of the requirements

| Requirement | Finding |
|---|---|
| Futures, forex and CFD trading | Bitget USDT FX perpetuals and Bitget Forex CFDs are documented as implemented. |
| Demo and Live for all actions | Documented for agents, the CFD route and the retest agents. Demo records paper fills; Live submits to Bitget. Not verified in code. |
| Live always enabled | Already on in `wrangler.toml`: `TRADING_MODE=live`, `LIVE_TRADING_ENABLED=true`, `LIVE_TRADING_UIDS=*`. Nothing was changed. |

Live availability is a configuration state. It is not a reason to bypass SafetyGate, exposure limits, session rules, governance or exchange-protection checks, and those should stay in place.

## Findings (highest priority first)

1. **Live is open to every signed-in account.** `LIVE_TRADING_UIDS="*"` with server-held Bitget keys means any account that can sign in can place orders against the owner's venue account. Recommended: an explicit UID allowlist, or per-user venue credentials.
2. **Stop-loss is off.** `STOP_LOSS_ENABLED=false` means Live entries carry a take-profit only, and a losing trade is left to run. This conflicts with the README's own "fail closed" stop policy, which only applies when the switch is on. Recommended: enable it, or add a hard account-level loss limit.
3. **Safeguards relaxed.** `STRATEGY_GOVERNANCE_MODE=self_approve` and `PORTFOLIO_RISK_MODE=advisory` mean exposure breaches are logged and not blocked. Max leverage is 50, and open positions are limited to 8 with total exposure of $2,500.
4. **Mirror-to-Live default.** "Also trade LIVE" is on by default, so Demo agent orders are also sent live with real money. Confirm that this is intended.
5. **Leaked key in git history.** `wrangler.toml` comments say an Infura project key was committed in plain text. Rotate it; removing the line does not remove it from history.
6. **Firebase project mismatch.** The README says CI resolves to `com-scalper-bot` while the intended project is `jp-sigma-fx`. Reconcile before production deployment.
7. **Unvalidated execution.** The README states the strategy has not been validated on forex, the CFD engine has not been exercised against Bitget, and the Android release signing key needs repair.
8. **Workflow hygiene.** Review the signing-key backup/restore/generate workflows for secret exposure, and confirm that `ci.yml` (about 38 KB) does not print secrets.
9. **Bitget egress.** The backend is placed in `aws:sa-east-1` to avoid Bitget geo-blocks. Confirm that this complies with Bitget's terms for your jurisdiction.

## Suggested next steps

- Replace `*` with explicit UIDs, then re-run backend and Firestore emulator tests.
- Decide the stop-loss policy and a maximum daily loss.
- Rotate the Infura key and audit history for other secrets.
- Run end-to-end Demo certification against Bitget before increasing Live limits.

Past performance and test results do not guarantee profitability. Trading leveraged instruments can lose more than the amount deposited.
