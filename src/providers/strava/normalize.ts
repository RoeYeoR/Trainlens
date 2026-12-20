import * as z from "zod";
import type { Activity } from "../../domain/types.js";

/**
 * The subset of Strava's DetailedActivity we depend on. Parsing (not casting) means an
 * unannounced upstream change fails loudly here and lands in the dead-letter queue,
 * instead of silently writing NaN distances into the database.
 */
export const StravaActivity = z.object({
  id: z.number(),
  name: z.string(),
  sport_type: z.string().optional(),
  type: z.string().optional(), // deprecated by Strava in favour of sport_type; kept as fallback
  start_date: z.string(),
  moving_time: z.number(),
  elapsed_time: z.number().optional(),
  distance: z.number(),
  total_elevation_gain: z.number().optional(),
  average_heartrate: z.number().optional(),
  max_heartrate: z.number().optional(),
  start_latlng: z.array(z.number()).optional().nullable(),
});
export type StravaActivity = z.infer<typeof StravaActivity>;

const SPORT_MAP: Record<string, string> = {
  Run: "run",
  TrailRun: "run",
  VirtualRun: "run",
  Ride: "ride",
  VirtualRide: "ride",
  GravelRide: "ride",
  MountainBikeRide: "ride",
  EBikeRide: "ride",
  Swim: "swim",
  Walk: "walk",
  Hike: "hike",
  WeightTraining: "strength",
  Workout: "workout",
};

export function normalizeSport(sportType: string | undefined): string {
  if (!sportType) return "other";
  return SPORT_MAP[sportType] ?? sportType.toLowerCase();
}

export function normalizeStravaActivity(
  raw: unknown,
  userId: string,
  source: Activity["source"] = "strava",
  now = new Date(),
): Activity {
  const a = StravaActivity.parse(raw);
  const latlng = a.start_latlng && a.start_latlng.length === 2 ? a.start_latlng : undefined;
  return {
    id: `${source}:${a.id}`,
    userId,
    source,
    externalId: String(a.id),
    name: a.name,
    sport: normalizeSport(a.sport_type ?? a.type),
    startTime: new Date(a.start_date).toISOString(),
    durationSec: a.moving_time,
    distanceM: a.distance,
    elevationM: a.total_elevation_gain ?? 0,
    avgHr: a.average_heartrate,
    maxHr: a.max_heartrate,
    lat: latlng?.[0],
    lon: latlng?.[1],
    updatedAt: now.toISOString(),
  };
}
