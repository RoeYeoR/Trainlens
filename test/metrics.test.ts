import { describe, expect, it } from "vitest";
import { findAnomalies, periodSummary, sessionLoad, trainingLoad } from "../src/analytics/metrics.js";
import type { Activity } from "../src/domain/types.js";
import { generateHistory } from "../src/providers/simulator/simulator.js";
import { normalizeStravaActivity } from "../src/providers/strava/normalize.js";

const today = "2026-12-20";
const history = generateHistory("demo", 42, today);
const activities: Activity[] = history.activities.map((a) => normalizeStravaActivity(a, "demo", "simulator"));

describe("training metrics", () => {
  it("gives harder sessions more load", () => {
    const base = activities[0]!;
    expect(sessionLoad({ ...base, avgHr: 170 })).toBeGreaterThan(sessionLoad({ ...base, avgHr: 130 }));
  });

  it("detects the simulated final-week training spike", () => {
    const load = trainingLoad(activities, today);
    expect(load.ratio).toBeGreaterThan(1.3);
    expect(["caution", "high-risk"]).toContain(load.zone);
  });

  it("flags elevated resting HR against the athlete's own baseline", () => {
    const anomalies = findAnomalies(history.wellness, activities, "2026-12-14", today);
    const kinds = new Set(anomalies.map((a) => a.kind));
    expect(kinds.has("resting-hr-elevated")).toBe(true);
    expect(kinds.has("load-spike")).toBe(true);
    // the spike starts in the last 3 days only
    expect(anomalies.filter((a) => a.kind === "resting-hr-elevated").every((a) => a.date >= "2026-12-18")).toBe(true);
  });

  it("summarizes by sport", () => {
    const s = periodSummary(activities);
    expect(s.sessions).toBe(activities.length);
    expect(Object.keys(s.bySport)).toEqual(expect.arrayContaining(["run", "ride"]));
  });
});
