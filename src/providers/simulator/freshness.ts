import { isoDate, logError } from "../../lib/util.js";
import type { Store } from "../../store/store.js";

/**
 * Keeps the public demo up to date. Demo data is generated relative to "today", so without this
 * the dashboard slowly empties when nobody runs a sync.
 *
 * Call it before reading the demo athlete. It checks the store once per day and syncs only when
 * today's data is missing. Concurrent callers share one refresh. It never throws and never waits
 * longer than `maxWaitMs`: slightly old data is better than a failed page.
 */
export function demoFreshness(deps: {
  store: Pick<Store, "listWellness">;
  sync: () => Promise<unknown>;
  today?: () => string;
  maxWaitMs?: number;
}): () => Promise<void> {
  const today = deps.today ?? (() => isoDate(new Date()));
  let freshOn = "";
  let inFlight: Promise<void> | undefined;

  const refresh = async (date: string) => {
    try {
      // The simulator writes one wellness record for every day, so today's record marks fresh data.
      if ((await deps.store.listWellness("demo", date, date)).length === 0) await deps.sync();
      freshOn = date;
    } catch (e) {
      logError("demo refresh failed", { error: e instanceof Error ? e.message : String(e) });
    }
  };

  return async () => {
    const date = today();
    if (freshOn === date) return;
    inFlight ??= refresh(date).finally(() => (inFlight = undefined));
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => (timer = setTimeout(resolve, deps.maxWaitMs ?? 10_000)));
    await Promise.race([inFlight, timeout]);
    clearTimeout(timer);
  };
}
