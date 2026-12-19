> **Governance gates removed.** The Critic still records and scores strategies, but its review no longer refuses orders; see [GOVERNANCE_REMOVAL.md](GOVERNANCE_REMOVAL.md).


# Critic governance (server)

The app already gates every strategy order with `Governance` (rejected registry, Critic check, evidence ballot).
The server now enforces the same rules independently, so a modified or stale app cannot bypass them.

| Requirement | Where |
|---|---|
| One approval standard | `functions/_lib/approval-policy.js` (`APPROVAL_STANDARD`, `REQUIREMENTS`, stage ladder) |
| Independent ordinary-cost OOS validation | `auditValidation` recomputes OOS expectancy and profit factor from the submitted trade list (`POST /api/critic`, action `score`, field `trades`). No trade list means `quarantine`. Submitted metrics that disagree with the recomputation, overlapping train/OOS periods, duplicate trade ids and a missing training split are hard failures |
| Release | `POST /api/critic` action `reinstate` (explicit owner UID in `LIVE_TRADING_UIDS`, `*` does not count; reason of 20+ characters). The version then needs a fresh approval |
| Mandatory, auditable evidence-family vote | Live refuses without a valid ballot. Every ballot, its SHA-256 and the check results are stored in `critic_order_reviews` (migration `0011`). `GET /api/critic?strategyId=...` returns reviews, rejections and reinstatements |

closed: if the review store is unavailable, or the audit row cannot be written, the order is not placed.
