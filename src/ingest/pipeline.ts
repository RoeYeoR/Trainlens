import { WellnessDay, type User } from "../domain/types.js";
import { log, logError } from "../lib/util.js";
import type { StravaClient } from "../providers/strava/client.js";
import { normalizeStravaActivity } from "../providers/strava/normalize.js";
import type { WeatherAt } from "../providers/weather/openMeteo.js";
import type { Store } from "../store/store.js";
import type { Job, JobQueue } from "./queue.js";

export interface PipelineDeps {
  store: Store;
  stravaFor: (user: User) => StravaClient;
  weatherAt?: (lat: number, lon: number, startIso: string) => Promise<WeatherAt | undefined>;
  queue: () => JobQueue; // lazy: the queue is built around this handler
}

/** The worker: turns queued jobs into normalized, enriched records. */
export function createJobHandler(deps: PipelineDeps) {
  return async function handle(job: Job): Promise<void> {
    switch (job.kind) {
      case "wellness.upsert": {
        await deps.store.upsertWellness(WellnessDay.parse(job.day));
        return;
      }

      case "strava.activity": {
        const user = await requireUser(deps.store, job.userId);
        const source = user.id.startsWith("demo") ? "simulator" : "strava";
        const activityId = `${source}:${job.activityId}`;
        if (job.aspect === "delete") {
          await deps.store.deleteActivity(user.id, activityId);
          return;
        }
        // Always re-fetch instead of trusting the event payload: Strava events only say
        // *that* something changed, and a later fetch also covers out-of-order updates.
        const raw = await deps.stravaFor(user).getActivity(user, job.activityId);
        const activity = normalizeStravaActivity(raw, user.id, source);

        if (deps.weatherAt && activity.lat !== undefined && activity.lon !== undefined) {
          try {
            activity.weather = await deps.weatherAt(activity.lat, activity.lon, activity.startTime);
          } catch (e) {
            // Enrichment is optional: a weather outage must not block ingestion.
            logError("weather enrichment failed", { activityId, error: String(e) });
          }
        }
        await deps.store.upsertActivity(activity);
        log("activity ingested", { userId: user.id, activityId, sport: activity.sport });
        return;
      }

      case "strava.backfill": {
        const user = await requireUser(deps.store, job.userId);
        const client = deps.stravaFor(user);
        for (let page = 1; page <= 10; page++) {
          const batch = await client.listActivities(user, job.afterEpochSec, page);
          for (const a of batch) {
            await deps.queue().enqueue({ kind: "strava.activity", userId: user.id, activityId: a.id, aspect: "create" });
          }
          if (batch.length < 50) break;
        }
        return;
      }
    }
  };
}

async function requireUser(store: Store, id: string): Promise<User> {
  const user = await store.getUser(id);
  if (!user) throw new Error(`unknown user ${id}`);
  return user;
}
