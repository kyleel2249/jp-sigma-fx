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
