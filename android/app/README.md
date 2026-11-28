# Android APK

The built APK is **not stored on `main`** so the repository does not grow with every build.

- **Latest build:** GitHub Releases → `latest` (asset `jp-sigma-fx.apk`).
- **In this folder layout:** branch [`apk-latest`](../../tree/apk-latest/android/app) holds `android/app/jp-sigma-fx.apk` and `build-info.json` (commit, time, size, SHA-256). It is always a single force-pushed commit.

Built automatically on every push to `main` by `.github/workflows/android-apk.yml`, after typecheck, tests and a check that the APK contains every feature.
