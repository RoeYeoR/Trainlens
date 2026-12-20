# TrainLens

**Your training data, explained.** TrainLens pulls activities from Strava and data from
wearables, cleans and combines them, and explains what they mean: how hard you've been
training, how your body is responding, and what changed.

### ▶ [Live demo](https://trainlens-55010716051.europe-west1.run.app)

![TrainLens dashboard](docs/dashboard.jpg)

## Try it

The demo runs on a simulated athlete: six weeks of runs and rides from a fake Strava, plus
daily resting heart rate, HRV and sleep from a fake wearable. The last week contains a
training spike, so there is something to discover.

**1. Read the dashboard.**
[Open the demo](https://trainlens-55010716051.europe-west1.run.app). The top row compares
this week with last week. **Load ratio** compares your last 7 days of training with your
last 28 days: 0.8-1.3 is the sweet spot, above 1.5 means injury risk. The demo athlete is at
**1.63**. **Signals this week** shows how the body reacted: resting heart rate up 5-7 bpm
over their own baseline, HRV down, short sleep. Each session in the table carries the real
weather at its start time.

**2. Break it on purpose.**
Real integrations fail. In the **Failure lab** card, pick failures, click **Run sync**, and
the card shows how the pipeline handled them (raw numbers at
[`/api/health`](https://trainlens-55010716051.europe-west1.run.app/api/health)):

| Pick this | What the "API" does | What you should see |
|---|---|---|
| **Duplicate webhooks** | Delivers every event twice | 32 duplicates dropped, and still one copy of each session |
| **Rate limits (429)** | Rate-limits the next requests | 3 429s absorbed: requests wait for `Retry-After` and retry; nothing is lost |
| **Schema change** | Renames the `distance` field without notice | "Bad data stopped": events go to the dead-letter queue with a clear error; no bad data is saved |

A sync can run once every 30 seconds.

**3. Ask the coach.**
Ask in plain language: *"Why do I feel tired this week?"*, *"Compare this week with last
week"*. The coach answers from your data only: every number it gives comes from a tool
that queries the stored sessions, load and wellness signals. The public demo allows 10
questions per visitor every 10 minutes.

![The coach explaining a tired week from the data](docs/coach.jpg)

**4. Connect your own Strava.** *(coming soon)*
**Connect Strava** imports your last 60 days. New activities then arrive automatically via
Strava's webhooks.

## How it works

```
 Strava ──webhook──▶ /webhooks/strava ─ validate · dedupe · ack < 2s ─┐
 Strava ◀──OAuth─── /auth/strava (backfill 60 days)                    ▼
 Wearable / simulator ─────────────────────────────────────────▶  job queue  ──▶ worker
                                                                (retries, DLQ)    │ fetch (429/5xx backoff,
                                                                                  │ token refresh) → validate
 Open-Meteo ◀── weather enrichment (optional, cached) ────────────────────────────┤ normalize → enrich
                                                                                  ▼
 Dashboard ◀── /api/summary ── analytics (load, ACWR, anomalies) ◀──── Firestore
 Chat ─────▶ /api/chat ─────── Claude tool-calling agent ──────────────┘
 Cloud Scheduler ▶ /jobs/daily-story
```

TypeScript · Node.js · Express · Firestore · Cloud Run · Claude API (tool use) · Strava API
(OAuth, webhooks) · Open-Meteo · Zod · Vitest

- **Built for APIs that fail.** Retries back off exponentially with jitter and honour
  `Retry-After`; a 4xx that will never succeed is not retried. Strava's rate-limit usage is
  tracked and shown in `/api/health`.
- **Webhooks handled safely.** Each event is validated, deduplicated with an atomic
  Firestore write, queued, and acknowledged fast. The worker re-fetches the activity
  instead of trusting the event payload. If an athlete revokes access, their tokens are
  deleted.
- **OAuth lifecycle.** CSRF state, token refresh with rotation, one retry on 401, and a
  single-flight refresh so parallel workers can't race. That race was a real bug, written
  up in [docs/bugs.md](docs/bugs.md).
- **Schema changes are caught, not stored.** Every provider payload is parsed with Zod. An
  unannounced field change goes to the dead-letter queue instead of the database.
- **Your baseline, not the population's.** Anomalies are measured against the athlete's own
  previous 21 days. 55 bpm is normal for one person and a warning sign for another.
- **A coach that can't invent numbers.** Claude answers through typed tools
  (`get_period_summary`, `compare_periods`, `get_training_load`, `find_anomalies`, ...).
- **A public AI endpoint with a cost ceiling.** Chat is limited per visitor and capped per
  day, and if the AI provider refuses (credits, overload) the visitor gets a clear message
  while the rest of the dashboard keeps working.

## Development

```bash
npm install && cp .env.example .env && npm run dev   # http://localhost:8080
npm test                                             # retries, dedupe, DLQ, token race, metrics
```

Deployment notes: [docs/deploy.md](docs/deploy.md). UI tokens, type and components:
[docs/design-system.md](docs/design-system.md).
