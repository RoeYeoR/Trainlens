import * as z from "zod";
import { stableHash, log } from "../../lib/util.js";
import type { JobQueue } from "../../ingest/queue.js";
import type { Store } from "../../store/store.js";

/** Strava push-subscription event. https://developers.strava.com/docs/webhooks/ */
export const StravaEvent = z.object({
  object_type: z.enum(["activity", "athlete"]),
  object_id: z.number(),
  aspect_type: z.enum(["create", "update", "delete"]),
  owner_id: z.number(),
  subscription_id: z.number(),
  event_time: z.number(),
  updates: z.record(z.string(), z.unknown()).optional(),
});
export type StravaEvent = z.infer<typeof StravaEvent>;

export type EventOutcome = "queued" | "duplicate" | "ignored" | "deauthorized";

/**
 * Must return fast: Strava expects a 200 within 2 seconds and retries otherwise,
 * so we only validate, dedupe and enqueue here. All API calls happen in the worker.
 */
export async function handleStravaEvent(
  body: unknown,
  deps: { store: Store; queue: JobQueue; expectedSubscriptionId?: string },
): Promise<EventOutcome> {
  const event = StravaEvent.parse(body);
  if (deps.expectedSubscriptionId && String(event.subscription_id) !== deps.expectedSubscriptionId) {
    log("strava event from unknown subscription ignored", { subscriptionId: event.subscription_id });
    return "ignored";
  }

  // Strava can deliver the same event more than once. The key is the event's content,
  // so a redelivery maps to the same key and is dropped atomically by the store.
  const fresh = await deps.store.recordEventOnce(`strava-${stableHash(event)}`, event);
  if (!fresh) return "duplicate";

  const user = await deps.store.findUserByStravaAthlete(event.owner_id);
  if (!user) return "ignored";

  if (event.object_type === "athlete") {
    if (event.updates?.authorized === "false") {
      delete user.stravaTokens;
      await deps.store.upsertUser(user);
      return "deauthorized";
    }
    return "ignored";
  }

  await deps.queue.enqueue({
    kind: "strava.activity",
    userId: user.id,
    activityId: event.object_id,
    aspect: event.aspect_type,
  });
  return "queued";
}
