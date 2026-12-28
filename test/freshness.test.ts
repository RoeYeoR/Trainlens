import { describe, expect, it, vi } from "vitest";
import type { WellnessDay } from "../src/domain/types.js";
import { demoFreshness } from "../src/providers/simulator/freshness.js";

function setup(sync?: () => Promise<unknown>) {
  let date = "2026-12-20";
  const synced = new Set(["2026-12-20"]);
  const store = {
    listWellness: vi.fn(async (_user: string, from: string) => (synced.has(from) ? [{ date: from } as WellnessDay] : [])),
  };
  const run = vi.fn(sync ?? (async () => void synced.add(date)));
  const ensureFresh = demoFreshness({ store, sync: run, today: () => date, maxWaitMs: 50 });
  return { ensureFresh, store, run, setDate: (d: string) => (date = d) };
}

describe("demoFreshness", () => {
  it("does not sync when today's data exists, and checks the store once per day", async () => {
    const t = setup();
    await t.ensureFresh();
    await t.ensureFresh();
    expect(t.run).not.toHaveBeenCalled();
    expect(t.store.listWellness).toHaveBeenCalledTimes(1);
  });

  it("syncs once when the day has changed, even with concurrent visitors", async () => {
    const t = setup();
    await t.ensureFresh();
    t.setDate("2026-12-28");
    await Promise.all([t.ensureFresh(), t.ensureFresh(), t.ensureFresh()]);
    await t.ensureFresh();
    expect(t.run).toHaveBeenCalledTimes(1);
  });

  it("serves the page when a sync fails, and tries again next time", async () => {
    const t = setup(async () => Promise.reject(new Error("boom")));
    t.setDate("2026-12-28");
    await expect(t.ensureFresh()).resolves.toBeUndefined();
    await t.ensureFresh();
    expect(t.run).toHaveBeenCalledTimes(2);
  });

  it("stops waiting for a sync that hangs", async () => {
    const t = setup(() => new Promise(() => {}));
    t.setDate("2026-12-28");
    await expect(t.ensureFresh()).resolves.toBeUndefined();
  });
});
