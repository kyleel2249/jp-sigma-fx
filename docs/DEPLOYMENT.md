# Deployment

## 1. Firebase (Auth + Firestore)
1. Create a Firebase project; enable **Authentication → Email/Password**.
2. Add an Android app with package `com.scalper.bot`; download `google-services.json` to `app/google-services.json` (git-ignored). Without it the app still builds but sign-in is disabled.
3. Create Firestore, then deploy rules: `firebase deploy --only firestore` (rules in `firebase/`).
4. Test rules with the emulator before production: `firebase emulators:start` (not yet covered by automated tests; see Limitations).

## 2. Cloudflare Pages (API)
1. Create a Pages project pointing at this repo with **root directory** `backend`, build command empty, output directory `public`.
2. Set `FIREBASE_PROJECT_ID` (and optionally the other vars in `backend/wrangler.toml`) in Pages settings for Production and Preview.
3. Keep `TRADING_MODE=paper`. Only after testnet verification set `TRADING_MODE=live` **and** `LIVE_TRADING_ENABLED=true`, and add secrets: `wrangler pages secret put BYBIT_API_KEY` / `BYBIT_API_SECRET`. Use exchange keys with **trade-only permission, no withdrawals**, and an IP allow-list where supported.
4. Verify: `curl https://<domain>/api/health`.

## 3. Android
`./gradlew assembleDebug -PBACKEND_BASE_URL=https://<domain>` (or put the property in `~/.gradle/gradle.properties`). Release signing config is not included; add your own keystore locally and never commit it.

## Limitations (see README for status)
- Bitget and MT5 live execution are not implemented; Bitget supplies market data only. MT5 has no public HTTP API and needs a bridge.
- Rate limiting is best-effort per isolate; bind Cloudflare rate-limiting rules or a Durable Object for hard limits.
- Exchange response normalisers are tested against hand-written fixtures, not live responses.
