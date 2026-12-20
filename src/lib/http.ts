/**
 * fetch wrapper for flaky third-party APIs:
 * - per-attempt timeout
 * - retries on network errors, 429 and 5xx with exponential backoff + full jitter
 * - honours Retry-After (seconds or HTTP date) on 429/503
 * - never retries other 4xx (they will not get better by waiting)
 */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
    readonly body: string,
  ) {
    super(`HTTP ${status} from ${url}: ${body.slice(0, 200)}`);
  }
  get retryable() {
    return this.status === 429 || this.status >= 500;
  }
}

export interface RetryOptions {
  retries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onRetry?: (info: { attempt: number; delayMs: number; reason: string }) => void;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function parseRetryAfter(header: string | null, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

export function backoffDelay(attempt: number, base: number, max: number, random = Math.random) {
  // "full jitter": uniform in [0, min(max, base * 2^attempt)]
  return Math.round(random() * Math.min(max, base * 2 ** attempt));
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  opts: RetryOptions = {},
): Promise<Response> {
  const {
    retries = 4,
    baseDelayMs = 500,
    maxDelayMs = 30_000,
    timeoutMs = 10_000,
    sleep = defaultSleep,
    onRetry,
  } = opts;

  for (let attempt = 0; ; attempt++) {
    let delayMs: number;
    let reason: string;
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      if (res.ok) return res;
      const err = new HttpError(res.status, url, await res.text());
      if (!err.retryable || attempt >= retries) throw err;
      const retryAfter = parseRetryAfter(res.headers.get("retry-after"));
      delayMs = Math.min(maxDelayMs, retryAfter ?? backoffDelay(attempt, baseDelayMs, maxDelayMs));
      reason = `HTTP ${res.status}`;
    } catch (e) {
      if (e instanceof HttpError) throw e;
      if (attempt >= retries) throw e;
      delayMs = backoffDelay(attempt, baseDelayMs, maxDelayMs);
      reason = e instanceof Error ? e.name : "network error";
    }
    onRetry?.({ attempt: attempt + 1, delayMs, reason });
    await sleep(delayMs);
  }
}
