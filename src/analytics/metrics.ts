import type { Activity, WellnessDay } from "../domain/types.js";
import { addDays, isoDate } from "../lib/util.js";

const DEFAULT_MAX_HR = 190;

/**
 * Training load per session: a simplified Banister TRIMP.
 *   load = minutes * hrRatio * 0.64 * e^(1.92 * hrRatio)
 * Without heart rate we fall back to a flat moderate intensity so sessions still count.
 */
export function sessionLoad(a: Activity, maxHr = DEFAULT_MAX_HR): number {
  const minutes = a.durationSec / 60;
  const ratio = a.avgHr ? Math.min(1, a.avgHr / maxHr) : 0.7;
  return Math.round(minutes * ratio * 0.64 * Math.exp(1.92 * ratio));
}

export function dailyLoads(activities: Activity[], from: string, to: string, maxHr?: number) {
  const loads: Record<string, number> = {};
  for (let d = from; d <= to; d = addDays(d, 1)) loads[d] = 0;
  for (const a of activities) {
    const d = isoDate(a.startTime);
    if (d in loads) loads[d]! += sessionLoad(a, maxHr);
  }
  return loads;
}

export type LoadZone = "detraining" | "optimal" | "caution" | "high-risk";

/**
 * Acute:chronic workload ratio - last 7 days vs last 28 days (daily averages).
 * < 0.8 detraining, 0.8-1.3 optimal, 1.3-1.5 caution, > 1.5 high injury risk.
 */
export function trainingLoad(activities: Activity[], date: string, maxHr?: number) {
  const loads = dailyLoads(activities, addDays(date, -27), date, maxHr);
  const values = Object.entries(loads);
  const acute = values.slice(-7).reduce((s, [, v]) => s + v, 0) / 7;
  const chronic = values.reduce((s, [, v]) => s + v, 0) / 28;
  const ratio = chronic > 0 ? acute / chronic : 0;
  const zone: LoadZone = ratio < 0.8 ? "detraining" : ratio <= 1.3 ? "optimal" : ratio <= 1.5 ? "caution" : "high-risk";
  return {
    date,
    acuteDailyLoad: Math.round(acute),
    chronicDailyLoad: Math.round(chronic),
    ratio: Math.round(ratio * 100) / 100,
    zone,
  };
}

export function periodSummary(activities: Activity[], maxHr?: number) {
  const bySport: Record<string, { sessions: number; km: number; hours: number }> = {};
  let hrWeighted = 0;
  let hrSeconds = 0;
  for (const a of activities) {
    const s = (bySport[a.sport] ??= { sessions: 0, km: 0, hours: 0 });
    s.sessions++;
    s.km += a.distanceM / 1000;
    s.hours += a.durationSec / 3600;
    if (a.avgHr) {
      hrWeighted += a.avgHr * a.durationSec;
      hrSeconds += a.durationSec;
    }
  }
  for (const s of Object.values(bySport)) {
    s.km = Math.round(s.km * 10) / 10;
    s.hours = Math.round(s.hours * 10) / 10;
  }
  return {
    sessions: activities.length,
    totalKm: Math.round(activities.reduce((s, a) => s + a.distanceM, 0) / 100) / 10,
    totalHours: Math.round(activities.reduce((s, a) => s + a.durationSec, 0) / 360) / 10,
    totalLoad: activities.reduce((s, a) => s + sessionLoad(a, maxHr), 0),
    avgHr: hrSeconds ? Math.round(hrWeighted / hrSeconds) : null,
    bySport,
  };
}

export interface Anomaly {
  date: string;
  kind: "resting-hr-elevated" | "low-sleep" | "hrv-drop" | "load-spike";
  detail: string;
}

const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
const std = (xs: number[]) => {
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
};

/**
 * Flags days that deviate from the athlete's own baseline (previous 21 days),
 * not from population norms: 55 bpm is normal for one person and a warning for another.
 */
export function findAnomalies(wellness: WellnessDay[], activities: Activity[], from: string, to: string): Anomaly[] {
  const out: Anomaly[] = [];
  const byDate = new Map(wellness.map((w) => [w.date, w]));
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const today = byDate.get(d);
    if (!today) continue;
    const baseline = wellness.filter((w) => w.date < d && w.date >= addDays(d, -21));
    if (baseline.length >= 7) {
      const rhr = baseline.map((w) => w.restingHr);
      const m = mean(rhr);
      const z = (today.restingHr - m) / Math.max(std(rhr), 1);
      if (z >= 2 || today.restingHr - m >= 5) {
        out.push({
          date: d,
          kind: "resting-hr-elevated",
          detail: `resting HR ${today.restingHr} bpm vs ${m.toFixed(1)} baseline (+${(today.restingHr - m).toFixed(1)})`,
        });
      }
      const hrvBase = baseline.flatMap((w) => (w.hrvMs ? [w.hrvMs] : []));
      if (today.hrvMs && hrvBase.length >= 7 && today.hrvMs < mean(hrvBase) * 0.8) {
        out.push({ date: d, kind: "hrv-drop", detail: `HRV ${today.hrvMs} ms vs ${mean(hrvBase).toFixed(0)} baseline` });
      }
    }
    if (today.sleepHours < 6) out.push({ date: d, kind: "low-sleep", detail: `${today.sleepHours} h sleep` });
  }
  const load = trainingLoad(activities, to);
  if (load.zone === "caution" || load.zone === "high-risk") {
    out.push({ date: to, kind: "load-spike", detail: `acute:chronic load ratio ${load.ratio} (${load.zone})` });
  }
  return out;
}
