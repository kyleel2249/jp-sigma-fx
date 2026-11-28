# Android APK build and installation

The mobile interface is the Expo / React Native app in `apps/mobile`. The Android build is produced in GitHub Actions, so a local computer or Android Studio is not required.

## One-time Firebase configuration

In Firebase Console, open project `jp-sigma-fx` → Project settings → General → Your apps. Select the Firebase Web App used for email/password authentication and copy its public configuration values.

In the GitHub repository, open Settings → Secrets and variables → Actions → Variables and create:

- `EXPO_PUBLIC_FIREBASE_API_KEY`: the Web App's `apiKey`
- `EXPO_PUBLIC_FIREBASE_APP_ID`: the Web App's `appId`

The project ID and auth domain are already configured in the build workflow. These are Firebase client configuration values, not service-account credentials. Never add a Firebase Admin service-account JSON, private key, exchange API secret, or Cloudflare token to the mobile app or these public build variables.

## Build the APK

1. Open the repository's Actions tab.
2. Select **Android APK build**.
3. Tap **Run workflow** on the `main` branch.
4. When the run completes, open it and scroll to **Artifacts**.
5. Download `jp-sigma-fx-android-apk`. Extract the ZIP and open `app-release.apk` on the Samsung phone to install it. Android may ask you to allow installation from that browser or file manager.

The APK is configured to use the deployed Cloudflare Worker API at `https://jp-sigma-fx-api.incdisplay.workers.dev`.

## Runtime and safety

The APK includes the authenticated dashboard and requires Firebase sign-in. It does not bypass authentication if Firebase configuration is missing. The interface exposes Demo controls and read-only/testnet setup; this build does not enable real-money order execution. Android APK artifacts are retained by GitHub Actions for seven days, so download the artifact after each successful run.
