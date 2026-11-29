> **Archived reference (not built, tested or deployed by this repository).**
> This is the original "no-D1" scaffold. Its useful parts were merged into the production code:
>
> | Scaffold idea | Where it lives now |
> |---|---|
> | EMA-cross backtest (both directions, SL/TP %, mark-to-market drawdown) | `services/worker/src/backtest.ts` (`ema_cross` strategy), `apps/mobile/src/BacktestPanel.tsx` |
> | Spread-too-wide and consecutive-loss lockout risk checks | `services/worker/src/risk.ts`, wired into `services/worker/src/demo.ts` |
> | Trade journal (notes and lessons per trade) | `services/worker/src/journal.ts`, migration `0007_trade_journal.sql`, `apps/mobile/src/JournalPanel.tsx` |
> | Order ticket with risk/reward preview | `apps/mobile/src/OrderTicket.tsx` (risk-based sizing, live reward/risk) |
>
> Not merged on purpose: in-memory ledger/idempotency (the real Worker uses D1) and the ID-token check (it called Google's lookup endpoint without an API key). The Worker name here was changed to `jp-sigma-fx-api-nod1-reference` so it can never replace the production Worker if deployed by mistake.

# JP SIGMA FX (No-D1 Architecture)

## Pinned Identity & Identifiers
- **Application Name:** JP SIGMA FX
- **Firebase Project ID:** `jp-sigma-fx`
- **Android Package ID:** `com.jpsigmafx.app`
- **Cloudflare Worker:** `jp-sigma-fx-api`
- **Cloudflare D1:** Intentionally excluded per request.

## Persistence & Execution Notes
- **No D1:** This build excludes Cloudflare D1. In-memory maps in the Worker isolate are ephemeral (volatile across Worker restarts/evictions) and are **not** durable storage. For durable persistence without D1, wire an external database or storage provider.
- **Live Execution:** Disabled by default (`LIVE_EXECUTION_ENABLED !== "true"`). Do not claim live broker execution until a verified broker adapter is integrated and tested.
- **Verification Status:** Source files are generated in this archive; automated test execution, TypeScript compilation checks, and Android APK builds were not run in the sandbox environment.
