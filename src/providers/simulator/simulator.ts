import { Router } from "express";
import type { WellnessDay } from "../../domain/types.js";
import { addDays, isoDate } from "../../lib/util.js";

/**
 * A fake Strava + wearable, so the whole pipeline runs end to end without hardware or
 * a Strava app - and so failures can be injected on demand:
 *   rateLimitNext   - next N API calls return 429 with Retry-After
 *   serverErrorNext - next N API calls return 503
 *   schemaDrift     - activities come back with `distance` renamed (unannounced API change)
 *   duplicateWebhooks - every webhook event is delivered twice
 *   expiredToken    - the demo user's access token starts expired (forces a refresh)
 */
export interface Faults {
  rateLimitNext: number;
  serverErrorNext: number;
  schemaDrift: boolean;
  duplicateWebhooks: boolean;
  expiredToken: boolean;
}

export const simState = {
  faults: { rateLimitNext: 0, serverErrorNext: 0, schemaDrift: false, duplicateWebhooks: false, expiredToken: true } as Faults,
  activities: new Map<number, Record<string, unknown>>(),
  calls: { ok: 0, rateLimited: 0, serverErrors: 0, tokenRefreshes: 0 },
};

/** Deterministic PRNG so demo data is reproducible. */
function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface GeneratedHistory {
  activities: Array<Record<string, unknown>>; // Strava-shaped
  wellness: WellnessDay[];
}

/**
 * A runner/cyclist's last `days` days. The final week contains a training spike
 * (more and harder sessions) followed by rising resting HR and shorter sleep -
 * a realistic pattern for the AI coach to detect and explain.
 */
export function generateHistory(userId: string, days: number, today = isoDate(new Date()), seed = 42): GeneratedHistory {
  const rnd = mulberry32(seed);
  const activities: Array<Record<string, unknown>> = [];
  const wellness: WellnessDay[] = [];
  let nextId = 9_000_000_000 + seed * 1000;

  for (let i = days - 1; i >= 0; i--) {
    const date = addDays(today, -i);
    const dow = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
    const spike = i < 7; // final week
    const recovering = i < 3;

    const planned: Array<{ sport: string; minutes: number; hr: number }> = [];
    if ([0, 2, 4].includes(dow)) planned.push({ sport: "Run", minutes: 40 + rnd() * 15, hr: 145 + rnd() * 8 });
    if (dow === 5) planned.push({ sport: "Run", minutes: 80 + rnd() * 25, hr: 150 + rnd() * 6 }); // long run Friday
    if (dow === 6) planned.push({ sport: "Ride", minutes: 90 + rnd() * 40, hr: 132 + rnd() * 10 });
    if (spike && [1, 3].includes(dow)) planned.push({ sport: "Run", minutes: 50 + rnd() * 15, hr: 162 + rnd() * 6 });
    if (spike) planned.forEach((p) => ((p.minutes *= 1.25), (p.hr += 5)));

    planned.forEach((p, idx) => {
      const speed = p.sport === "Run" ? 2.7 + rnd() * 0.5 : 7 + rnd() * 1.5; // m/s
      const start = new Date(`${date}T0${5 + idx}:${String(Math.floor(rnd() * 50)).padStart(2, "0")}:00Z`);
      activities.push({
        id: nextId++,
        name: p.sport === "Run" ? (p.minutes > 75 ? "Long run" : "Morning run") : "Weekend ride",
        sport_type: p.sport,
        type: p.sport,
        start_date: start.toISOString(),
        moving_time: Math.round(p.minutes * 60),
        elapsed_time: Math.round(p.minutes * 66),
        distance: Math.round(p.minutes * 60 * speed),
        total_elevation_gain: Math.round(rnd() * (p.sport === "Ride" ? 600 : 120)),
        average_heartrate: Math.round(p.hr * 10) / 10,
        max_heartrate: Math.round(p.hr + 15 + rnd() * 10),
        start_latlng: [32.08 + rnd() * 0.05, 34.78 + rnd() * 0.05], // Tel Aviv coast
      });
    });

    wellness.push({
      userId,
      date,
      restingHr: Math.round(51 + rnd() * 3 + (recovering ? 6 + rnd() * 2 : 0)),
      hrvMs: Math.round(68 + rnd() * 10 - (recovering ? 18 : 0)),
      sleepHours: Math.round((7 + rnd() * 1.2 - (recovering ? 1.6 : 0)) * 10) / 10,
      steps: Math.round(7000 + rnd() * 6000),
      source: "simulator",
    });
  }
  return { activities, wellness };
}

/** Fake Strava API + OAuth token endpoint, mounted at /sim/strava. */
export function simulatorRouter() {
  const r = Router();

  r.post("/oauth/token", (_req, res) => {
    simState.calls.tokenRefreshes++;
    res.json({
      access_token: `sim-access-${Date.now()}`,
      refresh_token: `sim-refresh-${Date.now()}`,
      expires_at: Math.floor(Date.now() / 1000) + 6 * 3600,
    });
  });

  r.use("/api/v3", (req, res, next) => {
    const f = simState.faults;
    if (!req.headers.authorization?.startsWith("Bearer sim-access-")) {
      res.status(401).json({ message: "Authorization Error" });
      return;
    }
    if (f.rateLimitNext > 0) {
      f.rateLimitNext--;
      simState.calls.rateLimited++;
      res.set("retry-after", "1").set("x-ratelimit-limit", "200,2000").set("x-ratelimit-usage", "200,1400");
      res.status(429).json({ message: "Rate Limit Exceeded" });
      return;
    }
    if (f.serverErrorNext > 0) {
      f.serverErrorNext--;
      simState.calls.serverErrors++;
      res.status(503).json({ message: "Service Unavailable" });
      return;
    }
    simState.calls.ok++;
    res.set("x-ratelimit-limit", "200,2000").set("x-ratelimit-usage", `${simState.calls.ok % 200},${simState.calls.ok}`);
    next();
  });

  r.get("/api/v3/activities/:id", (req, res) => {
    const a = simState.activities.get(Number(req.params.id));
    if (!a) {
      res.status(404).json({ message: "Record Not Found" });
      return;
    }
    if (simState.faults.schemaDrift) {
      const { distance, ...rest } = a;
      res.json({ ...rest, distance_meters: distance }); // the "unannounced" rename
      return;
    }
    res.json(a);
  });

  r.get("/api/v3/athlete/activities", (req, res) => {
    const after = Number(req.query.after ?? 0);
    const page = Number(req.query.page ?? 1);
    const perPage = Number(req.query.per_page ?? 30);
    const list = [...simState.activities.values()]
      .filter((a) => Date.parse(String(a.start_date)) / 1000 > after)
      .slice((page - 1) * perPage, page * perPage)
      .map((a) => ({ id: a.id }));
    res.json(list);
  });

  return r;
}
