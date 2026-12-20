# Deploying to Cloud Run

The live demo runs as a single Cloud Run service (max 1 instance) in `europe-west1`,
with Firestore in Native mode and secrets in Secret Manager.

```bash
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  firestore.googleapis.com secretmanager.googleapis.com
gcloud firestore databases create --location=europe-west1 --type=firestore-native
printf '%s' "<random token>" | gcloud secrets create jobs-token --data-file=-

gcloud run deploy trainlens --source . --region europe-west1 --allow-unauthenticated --max-instances 1 \
  --set-env-vars STORE=firestore,SIM_COOLDOWN_MS=30000,PUBLIC_BASE_URL=https://<service-url> \
  --set-secrets JOBS_TOKEN=jobs-token:latest
# optional: ANTHROPIC_API_KEY=anthropic-key:latest, STRAVA_CLIENT_SECRET=strava-secret:latest
```

The runtime service account needs `roles/datastore.user` and
`roles/secretmanager.secretAccessor`.

Nightly story:

```bash
gcloud scheduler jobs create http daily-story --schedule "0 21 * * *" \
  --uri https://<service-url>/jobs/daily-story --http-method POST \
  --headers "Authorization=Bearer <JOBS_TOKEN>,Content-Type=application/json" --message-body '{"user":"demo"}'
```

Strava: create an API app with the callback domain set to the service URL, then register a
push subscription to `https://<service-url>/webhooks/strava` and set
`STRAVA_SUBSCRIPTION_ID`.
