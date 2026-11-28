# Runtime secrets
Create secrets in Google Secret Manager and grant access only to the dedicated Cloud Run runtime service account.

Required:
- `DATABASE_URL`: Cloud SQL PostgreSQL connection string (prefer Cloud SQL connector / private IP).
- `TWELVEDATA_API_KEY`: Twelve Data market-data key.

Configure `FIREBASE_PROJECT_ID=jp-sigma-fx` as a non-secret runtime environment variable. Cloud Run uses Application Default Credentials from a dedicated service account for Firebase Admin token verification. Never place secrets in GitHub source, Expo variables, build args, mobile assets or logs.

The market-data adapter is read-only. It does not submit orders to an exchange.
