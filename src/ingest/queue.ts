import { randomUUID } from "node:crypto";
import { ZodError } from "zod";
import type { WellnessDay } from "../domain/types.js";
import { backoffDelay, HttpError } from "../lib/http.js";
import { log, logError } from "../lib/util.js";
import type { Store } from "../store/store.js";

export type Job =
  | { kind: "strava.activity"; userId: string; activityId: number; aspect: "create" | "update" | "delete" }
  | { kind: "strava.backfill"; userId: string; afterEpochSec: number }
  | { kind: "wellness.upsert"; day: WellnessDay };

export interface JobQueue {
  enqueue(job: Job): Promise<void>;
}

/** Errors that will never succeed on retry go straight to the dead-letter queue. */
export function isPermanent(e: unknown): boolean {
  if (e instanceof ZodError) return true; // upstream schema drift / bad payload
  if (e instanceof HttpError) return !e.retryable; // 400/403/404...
  return false;
}

/**
 * In-process queue with bounded concurrency, retries and a dead-letter queue.
 * Same contract as a Pub/Sub push subscription (ack = handler resolves, nack = throws),
 * so the handler can move behind Pub/Sub without changes.
 */
export class InProcessQueue implements JobQueue {
  private pending: Array<{ job: Job; attempt: number }> = [];
  private running = 0;
  private idleWaiters: Array<() => void> = [];
  readonly stats = { processed: 0, retried: 0, deadLettered: 0 };

  constructor(
    private readonly handler: (job: Job) => Promise<void>,
    private readonly store: Store,
    private readonly opts: { concurrency?: number; maxAttempts?: number; baseDelayMs?: number } = {},
  ) {}

  async enqueue(job: Job) {
    this.pending.push({ job, attempt: 1 });
    this.pump();
  }

  /** Resolves when nothing is queued or running (used by the simulator and tests). */
  drain(): Promise<void> {
    if (this.running === 0 && this.pending.length === 0) return Promise.resolve();
    return new Promise((r) => this.idleWaiters.push(r));
  }

  get depth() {
    return this.pending.length + this.running;
  }

  private pump() {
    const concurrency = this.opts.concurrency ?? 4;
    while (this.running < concurrency && this.pending.length > 0) {
      const item = this.pending.shift()!;
      this.running++;
      void this.run(item).finally(() => {
        this.running--;
        this.pump();
        if (this.running === 0 && this.pending.length === 0) {
          this.idleWaiters.splice(0).forEach((r) => r());
        }
      });
    }
  }

  private async run(item: { job: Job; attempt: number }) {
    const maxAttempts = this.opts.maxAttempts ?? 5;
    try {
      await this.handler(item.job);
      this.stats.processed++;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (isPermanent(e) || item.attempt >= maxAttempts) {
        this.stats.deadLettered++;
        logError("job dead-lettered", { job: item.job, attempt: item.attempt, error: message });
        await this.store.pushDeadLetter({
          id: randomUUID(),
          job: item.job,
          error: message,
          attempts: item.attempt,
          failedAt: new Date().toISOString(),
        });
        return;
      }
      this.stats.retried++;
      const delay = backoffDelay(item.attempt, this.opts.baseDelayMs ?? 1000, 60_000);
      log("job failed, retrying", { kind: item.job.kind, attempt: item.attempt, delayMs: delay, error: message });
      this.running++; // keep the queue "busy" while the retry is scheduled so drain() waits for it
      setTimeout(() => {
        this.running--;
        this.pending.push({ job: item.job, attempt: item.attempt + 1 });
        this.pump();
      }, delay);
    }
  }
}
