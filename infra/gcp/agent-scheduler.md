# Scheduled strategy and position-management worker

The API does not rely on in-process timers: Cloud Run may scale to zero or run multiple instances. Build the same API image, then create a Cloud Run Job with command `node` and argument `dist/agents/worker.js`. Give the Job the same narrowly scoped Cloud SQL and Secret Manager access as the API.

Create a Cloud Scheduler job to invoke the Cloud Run Jobs `run` API once per minute using an OAuth service account that has only permission to execute this specific job. Configure retries and a short execution deadline. The worker takes a PostgreSQL advisory lock, so overlapping invocations exit safely.

The worker checks protective Demo stop-losses and runs enabled Demo strategies. It does not place Live orders. Do not enable Live execution by changing environment variables; Live requires a separately reviewed venue adapter, credential isolation, reconciliation and release approval.
