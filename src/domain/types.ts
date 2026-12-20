import * as z from "zod";

/** Provider-independent activity. Every adapter must map into this shape. */
export const Activity = z.object({
  id: z.string(), // "<source>:<externalId>"
  userId: z.string(),
  source: z.enum(["strava", "simulator"]),
  externalId: z.string(),
  name: z.string(),
  sport: z.string(), // normalized lower-case, e.g. "run", "ride", "swim"
  startTime: z.string(), // ISO 8601 UTC
  durationSec: z.number().nonnegative(),
  distanceM: z.number().nonnegative(),
  elevationM: z.number().nonnegative().default(0),
  avgHr: z.number().positive().optional(),
  maxHr: z.number().positive().optional(),
  lat: z.number().optional(),
  lon: z.number().optional(),
  weather: z
    .object({ tempC: z.number(), windKph: z.number(), precipMm: z.number() })
    .optional(),
  updatedAt: z.string(),
});
export type Activity = z.infer<typeof Activity>;

/** One day of wearable wellness data (resting HR, HRV, sleep, steps). */
export const WellnessDay = z.object({
  userId: z.string(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  restingHr: z.number().positive(),
  hrvMs: z.number().positive().optional(),
  sleepHours: z.number().nonnegative(),
  steps: z.number().int().nonnegative(),
  source: z.string(),
});
export type WellnessDay = z.infer<typeof WellnessDay>;

export interface OAuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // epoch seconds
}

export interface User {
  id: string;
  displayName: string;
  stravaAthleteId?: number;
  stravaTokens?: OAuthTokens;
  maxHr?: number;
  createdAt: string;
}

export interface DailyStory {
  userId: string;
  date: string;
  text: string;
  createdAt: string;
}

export interface DeadLetter {
  id: string;
  job: unknown;
  error: string;
  attempts: number;
  failedAt: string;
}
