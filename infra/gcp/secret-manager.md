# Runtime secrets and service identities

Create secrets in Google Secret Manager:
- `jp-sigma-database-url`: PostgreSQL connection string. With Cloud Run Cloud SQL attachment, use the Unix socket form `postgresql://USER:PASSWORD@/DATABASE?host=/cloudsql/PROJECT_ID:REGION:INSTANCE` and set `PGSSL=disable`.
- `jp-sigma-twelvedata-key`: Twelve Data API key.

Use separate service accounts for the API, market-data service and agent job. Grant each only Cloud SQL Client and Secret Manager Secret Accessor for the exact secrets it needs. The API service account also needs the minimum Firebase Authentication permissions required for ID-token verification and revocation checks. Do not use project Editor/Owner roles for runtime services.

Set `FIREBASE_PROJECT_ID=jp-sigma-fx` as a non-secret API environment variable. The market-data adapter is read-only; it does not submit exchange orders. Never put secrets in source, Expo public variables, build args, APK assets or logs.
