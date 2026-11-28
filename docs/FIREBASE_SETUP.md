# Firebase Authentication setup

The API verifies Firebase ID tokens server-side with Firebase Admin SDK and revocation checking. The Android app uses Firebase JS SDK email/password authentication with AsyncStorage-backed persistence.

In Firebase Console for project `jp-sigma-fx`:
1. Confirm the project exists and billing/region settings are appropriate for the planned Google Cloud resources.
2. Open Authentication → Sign-in method and enable Email/Password. Add other providers only after their redirect and account-linking flows are tested.
3. Configure the Android app with package name `com.jpsigmafx.app`.
4. Copy the Firebase web app's public config into the mobile build environment: `EXPO_PUBLIC_FIREBASE_API_KEY`, `EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN`, `EXPO_PUBLIC_FIREBASE_PROJECT_ID`, and `EXPO_PUBLIC_FIREBASE_APP_ID`.
5. Set `EXPO_PUBLIC_API_BASE_URL` to the HTTPS URL of the deployed API.
6. Configure the Cloud Run API service account to use Application Default Credentials for Firebase Admin verification and grant only the Firebase Authentication permissions required for ID-token revocation checks.
7. Keep Firestore client rules deny-all until specific owner-scoped collections are actually needed. The financial ledger remains in PostgreSQL.

The app intentionally refuses to show the trading dashboard until Firebase config is present and a user is signed in. Never ship a service-account JSON file or privileged key in the APK.

## Platform administrator claim

Clearing a latched emergency stop requires the trusted `platformAdmin: true` custom claim. Assign it only from a trusted administrative environment after verifying the target UID and operator authorization. Never expose an endpoint that lets a user grant themselves this claim.
