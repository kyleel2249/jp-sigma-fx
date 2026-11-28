# Operational release gates

A successful source commit is not a deployment or a production-readiness claim.

Before Demo service is called operational:
- Firebase Authentication Email/Password provider enabled and mobile config installed.
- PostgreSQL provisioned, migration applied, backup/restore tested.
- API deployed and `/ready` returns 200.
- Twelve Data secret provisioned, supported symbols subscribed, market-data worker connected, persisted ticks fresh.
- Agent Cloud Run Job and Cloud Scheduler configured; overlapping invocation behavior verified.
- Risk unit tests and API integration tests pass.
- Demo entry, duplicate submission, stop-loss, take-profit, manual close, fee accounting and emergency stop tested against a staging database.
- Restart and stale-feed scenarios verified.

Before any Live execution:
- Exchange sandbox adapters and credential isolation.
- Persist-before-submit order intent, venue client-order idempotency, ambiguous-timeout reconciliation, partial-fill handling and restart recovery.
- Exchange balance/position reconciliation.
- Independent risk review, kill-switch verification and security review.
- Explicit operator approval and controlled rollout.

Live execution is not implemented or enabled in this repository at this stage.
