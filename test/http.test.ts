import { afterEach, describe, expect, it, vi } from "vitest";
import { backoffDelay, fetchWithRetry, HttpError, parseRetryAfter } from "../src/lib/http.js";

const noSleep = { sleep: async () => {}, baseDelayMs: 1 };

function respond(status: number, headers: Record<string, string> = {}) {
  return new Response(status === 200 ? '{"ok":true}' : "err", { status, headers });
}

afterEach(() => vi.unstubAllGlobals());

describe("fetchWithRetry", () => {
  it("retries 429 using Retry-After, then succeeds", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(respond(429, { "retry-after": "2" })).mockResolvedValueOnce(respond(200));
    vi.stubGlobal("fetch", fetchMock);
    const delays: number[] = [];
    const res = await fetchWithRetry("https://x.test", {}, { ...noSleep, onRetry: (i) => delays.push(i.delayMs) });
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(delays).toEqual([2000]);
  });

  it("does not retry a 404", async () => {
    const fetchMock = vi.fn().mockResolvedValue(respond(404));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchWithRetry("https://x.test", {}, noSleep)).rejects.toBeInstanceOf(HttpError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("gives up after the configured retries on persistent 503", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => respond(503));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchWithRetry("https://x.test", {}, { ...noSleep, retries: 2 })).rejects.toMatchObject({ status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("retries network errors", async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError("fetch failed")).mockResolvedValueOnce(respond(200));
    vi.stubGlobal("fetch", fetchMock);
    expect((await fetchWithRetry("https://x.test", {}, noSleep)).status).toBe(200);
  });
});

describe("helpers", () => {
  it("parses Retry-After seconds and dates", () => {
    expect(parseRetryAfter("3")).toBe(3000);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 4_000)).toBe(6000);
    expect(parseRetryAfter(null)).toBeUndefined();
  });
  it("caps backoff at max", () => {
    expect(backoffDelay(20, 500, 30_000, () => 1)).toBe(30_000);
  });
});
