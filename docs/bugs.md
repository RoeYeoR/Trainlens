# Bug log

Real bugs found while building TrainLens: symptom → root cause → fix → prevention.

## 1. Concurrent workers refreshed the same OAuth token 4 times

**Symptom.** An end-to-end simulator run with an expired access token reported
`tokenRefreshes: 4` for a single user. Ingestion still succeeded, so nothing looked broken.

**Investigation.** The log showed four `strava token refreshed` lines in the same second, one
per queue worker (concurrency = 4). Each worker loaded the user, saw an expired token and
called the token endpoint on its own. Each also held a stale copy of the user object, so a
refresh completed by one worker was invisible to the others.

**Why it matters.** Strava rotates refresh tokens. With parallel refreshes, the last write
wins and can persist a refresh token that is already invalidated, so the user is silently
logged out the next time the access token expires. This works fine in tests and fails in
production, intermittently.

**Fix.** `StravaClient.accessToken()` now (a) re-reads the user's latest tokens from the store
before deciding to refresh, and (b) keeps an in-flight refresh promise per user, so concurrent
callers share a single refresh (single-flight).

**Prevention.** Regression test `test/token-refresh.test.ts` fires 4 concurrent calls and
asserts exactly one token request. Re-running the simulator now shows `tokenRefreshes: 1`.

**Known limit.** Single-flight is per process. With several Cloud Run instances, the next
step is a Firestore transaction or lease on the user document around the refresh.

## 2. A second simulator run ingested nothing

**Symptom.** Running the simulator twice (the second time with `schemaDrift` on, to test the
dead-letter queue) returned `queued: 0, duplicate: 32`, and the drift was never exercised.

**Root cause.** The simulator's data is deterministic (seeded PRNG), so the second run
produced byte-identical webhook events. Their content-derived idempotency keys were already
stored from the first run, so deduplication correctly dropped them. The dedupe logic was
right; the simulator was modelling "the same delivery again", not "new events".

**Fix.** Each simulator run now uses its own `subscription_id`, as a fresh Strava push
subscription would, so events from different runs get different keys. Same-run duplicates
(`duplicateWebhooks` fault) are still dropped.

**Lesson.** When an idempotency key is derived from content, decide explicitly what "the
same event" means, and document it next to the key.
