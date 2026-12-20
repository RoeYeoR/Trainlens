# TrainLens

**Your training data, explained.** TrainLens connects to Strava and wearable data, normalizes
everything into one model, and gives you an AI coach that answers questions about your
training and writes a daily story. Every number the coach states comes from a tool call
against your own data.

```
 Strava ──webhook──▶ /webhooks/strava ─ validate · dedupe · ack < 2s ─┐
 Strava ◀──OAuth─── /auth/strava (backfill 60 days)                    ▼
 Wearable / simulator ─────────────────────────────────────────▶  job queue  ──▶ worker
                                                                (retries, DLQ)    │ fetch (429/5xx backoff,
                                                                                  │ token refresh) → zod
 Open-Meteo ◀── weather enrichment (optional, cached) ────────────────────────────┤ normalize → enrich
                                                                                  ▼
 Web dashboard ◀── /api/summary ── analytics (load, ACWR, anomalies) ◀──── Firestore / memory store
 Chat ─────────▶ /api/chat ─────── Claude tool-calling agent ─────────────────────┘
 Cloud Scheduler ▶ /jobs/daily-story
```

## What's interesting here

- **Integrations that fail.** `fetchWithRetry` backs off exponentially with full jitter,
  honours `Retry-After`, and never retries a 4xx that won't change. Strava's rate-limit
  headers are tracked and exposed in `/api/health`.
- **Webhooks done properly.** Validate, dedupe by a content-derived idempotency key
  (atomic `create()` in Firestore), enqueue, and ack fast. The worker re-fetches the
  activity rather than trusting the event payload. App deauthorization revokes stored tokens.
- **OAuth lifecycle.** State parameter for CSRF, token refresh with rotation, retry once on
  401, and a single-flight refresh so concurrent workers don't race
  (see [docs/bugs.md](docs/bugs.md)).
- **Schema drift is caught, not stored.** Every provider payload is parsed with zod. An
  unannounced field rename goes to the dead-letter queue immediately, with no retries and
  no NaNs in the database.
- **Analytics on the athlete's own baseline.** Training load (TRIMP), acute:chronic ratio,
  and resting-HR / HRV / sleep anomalies compared with the previous 21 days.
- **An agent that can't make numbers up.** Claude uses typed tools (`get_period_summary`,
  `compare_periods`, `get_training_load`, `find_anomalies`, ...) through the Anthropic SDK
  tool runner.
- **Fault-injecting simulator.** A fake Strava API and wearable produce 6 weeks of
  realistic data, including a training spike. You can inject 429s, 503s, duplicate
  webhooks, schema drift and expired tokens to watch the pipeline handle them.

## Run it locally

```bash
npm install
cp .env.example .env          # Strava keys are optional for the simulator
npm run dev                   # http://localhost:8080
```

Click **Run simulator**, tick fault boxes to inject failures, then open `/api/health`.
For the AI coach, set `ANTHROPIC_API_KEY` in `.env`.

```bash
npm test                      # retry/backoff, dedupe, DLQ, token-refresh race, metrics
```

## Deploy to Cloud Run

```bash
gcloud run deploy trainlens --source . --region europe-west1 --allow-unauthenticated \
  --set-env-vars STORE=firestore,PUBLIC_BASE_URL=https://<service-url> \
  --set-secrets ANTHROPIC_API_KEY=anthropic-key:latest,STRAVA_CLIENT_SECRET=strava-secret:latest,JOBS_TOKEN=jobs-token:latest
gcloud scheduler jobs create http daily-story --schedule "0 21 * * *" \
  --uri https://<service-url>/jobs/daily-story --http-method POST \
  --headers "Authorization=Bearer <JOBS_TOKEN>,Content-Type=application/json" --message-body '{"user":"demo"}'
```

Then register the Strava push subscription to `https://<service-url>/webhooks/strava`
and set `STRAVA_SUBSCRIPTION_ID`.

## Layout

```
src/providers/strava     OAuth client, webhook handler, zod normalizer
src/providers/weather    Open-Meteo enrichment
src/providers/simulator  fake Strava + wearable with fault injection
src/ingest               job queue (retries, dead-letter queue) and worker
src/store                Store interface, Firestore and in-memory implementations
src/analytics            training load, ACWR, anomaly detection
src/agent                Claude coach and its tools
```

## Roadmap

- Move the in-process queue behind Pub/Sub push (same handler contract) so ingestion
  scales independently of the API.
- Firestore lease around token refresh, for multi-instance safety.
- A second wearable provider (e.g. Oura or Withings) to prove the adapter boundary.
- Flutter mobile client.
