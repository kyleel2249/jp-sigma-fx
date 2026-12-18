> **Historical reference:** This document contains descriptions of retired Demo/paper execution. JP SIGMA FX now supports Live-only execution: no Demo wallet, simulated order fills, local simulated positions or Demo-to-Live mirroring. Do not follow the old Demo/paper procedures below.

# Critic governance (server)

The app already gates every strategy order with `Governance` (rejected registry, Critic check, evidence ballot).
The server now enforces the same rules independently, so a modified or stale app cannot bypass them.

| Requirement | Where |
|---|---|
| Critic reviews every automated order, Demo and Live | `functions/_lib/order-critic.js`, called from `api/orders.js` |
| One approval standard | `functions/_lib/approval-policy.js` (`APPROVAL_STANDARD`, `REQUIREMENTS`, stage ladder) |
| Independent ordinary-cost OOS validation | `auditValidation` recomputes OOS expectancy and profit factor from the submitted trade list (`POST /api/critic`, action `score`, field `trades`). No trade list means `quarantine`. Submitted metrics that disagree with the recomputation, overlapping train/OOS periods, duplicate trade ids and a missing training split are hard failures |
| Rejected strategies are not recycled | A rejected version is refused in Live and Demo. A child of a rejected version (`parentVersion`) gets `409 rejected_lineage_requires_manual_reinstatement`; rejected strategy versions remain blocked by version lineage and require owner reinstatement |
| Release | `POST /api/critic` action `reinstate` (explicit owner UID in `LIVE_TRADING_UIDS`, `*` does not count; reason of 20+ characters). The version then needs a fresh approval |
| Mandatory, auditable evidence-family vote | Live refuses without a valid ballot. Every ballot, its SHA-256 and the check results are stored in `critic_order_reviews` (migration `0011`). `GET /api/critic?strategyId=...` returns reviews, rejections and reinstatements |

Demo is observational: its vote is recorded and flagged `observed`, and only a rejected version is refused. Live is enforced and fails
closed: if the review store is unavailable, or the audit row cannot be written, the order is not placed.
