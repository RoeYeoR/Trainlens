import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { createJobHandler } from "../src/ingest/pipeline.js";
import { InProcessQueue, type Job } from "../src/ingest/queue.js";
import { HttpError } from "../src/lib/http.js";
import type { StravaClient } from "../src/providers/strava/client.js";
import { normalizeStravaActivity } from "../src/providers/strava/normalize.js";
import { handleStravaEvent } from "../src/providers/strava/webhook.js";
import { MemoryStore } from "../src/store/memory.js";

const rawRun = {
  id: 123,
  name: "Morning run",
  sport_type: "TrailRun",
  start_date: "2026-12-01T05:30:00Z",
  moving_time: 2700,
  distance: 8000,
  total_elevation_gain: 90,
  average_heartrate: 148.2,
  start_latlng: [32.08, 34.78],
};

const event = {
  object_type: "activity",
  object_id: 123,
  aspect_type: "create",
  owner_id: 77,
  subscription_id: 1,
  event_time: 1764567000,
};

async function storeWithUser() {
  const store = new MemoryStore();
  await store.upsertUser({ id: "u1", displayName: "U", stravaAthleteId: 77, createdAt: "2026-01-01" });
  return store;
}

describe("normalizeStravaActivity", () => {
  it("maps Strava fields into the domain model", () => {
    const a = normalizeStravaActivity(rawRun, "u1");
    expect(a).toMatchObject({ id: "strava:123", sport: "run", distanceM: 8000, durationSec: 2700, avgHr: 148.2, lat: 32.08 });
  });
  it("rejects an unannounced schema change instead of writing bad data", () => {
    const { distance, ...drifted } = rawRun;
    expect(() => normalizeStravaActivity({ ...drifted, distance_meters: distance }, "u1")).toThrow(ZodError);
  });
});

describe("webhook handling", () => {
  it("queues a new event once and drops redeliveries", async () => {
    const store = await storeWithUser();
    const jobs: Job[] = [];
    const queue = { enqueue: async (j: Job) => void jobs.push(j) };
    expect(await handleStravaEvent(event, { store, queue })).toBe("queued");
    expect(await handleStravaEvent({ ...event }, { store, queue })).toBe("duplicate");
    expect(jobs).toHaveLength(1);
  });
  it("ignores events from another subscription", async () => {
    const store = await storeWithUser();
    const queue = { enqueue: async () => {} };
    expect(await handleStravaEvent(event, { store, queue, expectedSubscriptionId: "999" })).toBe("ignored");
  });
  it("revokes tokens when the athlete deauthorizes the app", async () => {
    const store = await storeWithUser();
    const user = (await store.getUser("u1"))!;
    user.stravaTokens = { accessToken: "a", refreshToken: "r", expiresAt: 0 };
    await store.upsertUser(user);
    const deauth = { ...event, object_type: "athlete", object_id: 77, aspect_type: "update", updates: { authorized: "false" } };
    expect(await handleStravaEvent(deauth, { store, queue: { enqueue: async () => {} } })).toBe("deauthorized");
    expect((await store.getUser("u1"))!.stravaTokens).toBeUndefined();
  });
});

describe("queue + pipeline", () => {
  function setup(getActivity: () => Promise<unknown>) {
    const store = new MemoryStore();
    const client = { getActivity } as unknown as StravaClient;
    let queue!: InProcessQueue;
    const handler = createJobHandler({ store, stravaFor: () => client, queue: () => queue });
    queue = new InProcessQueue(handler, store, { baseDelayMs: 1, maxAttempts: 3 });
    return { store, queue };
  }
  const job: Job = { kind: "strava.activity", userId: "u1", activityId: 123, aspect: "create" };

  it("retries transient upstream failures and then stores the activity", async () => {
    let calls = 0;
    const { store, queue } = setup(async () => {
      if (++calls === 1) throw new HttpError(503, "x", "down");
      return rawRun;
    });
    await store.upsertUser({ id: "u1", displayName: "U", createdAt: "2026-01-01" });
    await queue.enqueue(job);
    await queue.drain();
    expect(calls).toBe(2);
    expect(await store.listActivities("u1", "2026-12-01", "2026-12-02")).toHaveLength(1);
    expect(queue.stats).toMatchObject({ processed: 1, retried: 1, deadLettered: 0 });
  });

  it("dead-letters schema drift immediately without retrying", async () => {
    let calls = 0;
    const { store, queue } = setup(async () => {
      calls++;
      const { distance, ...drifted } = rawRun;
      return drifted;
    });
    await store.upsertUser({ id: "u1", displayName: "U", createdAt: "2026-01-01" });
    await queue.enqueue(job);
    await queue.drain();
    expect(calls).toBe(1);
    expect(await store.listDeadLetters()).toHaveLength(1);
  });
});
