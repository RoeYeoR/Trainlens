import { afterEach, expect, it, vi } from "vitest";
import { StravaClient } from "../src/providers/strava/client.js";
import { MemoryStore } from "../src/store/memory.js";

afterEach(() => vi.unstubAllGlobals());

// Regression: with an expired token, 4 concurrent workers each refreshed it (4 token
// requests). Strava rotates refresh tokens, so parallel refreshes can invalidate each other.
it("refreshes an expired token once for concurrent callers", async () => {
  let tokenCalls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      tokenCalls++;
      await new Promise((r) => setTimeout(r, 20)); // keep the refresh in flight
      return new Response(
        JSON.stringify({ access_token: `a${tokenCalls}`, refresh_token: `r${tokenCalls}`, expires_at: 9_999_999_999 }),
        { status: 200 },
      );
    }),
  );
  const store = new MemoryStore();
  const user = {
    id: "u1",
    displayName: "U",
    stravaTokens: { accessToken: "old", refreshToken: "r0", expiresAt: 0 },
    createdAt: "2026-01-01",
  };
  await store.upsertUser(user);
  const client = new StravaClient({ apiBase: "x", oauthBase: "https://o.test", clientId: "c", clientSecret: "s" }, store);

  const tokens = await Promise.all([1, 2, 3, 4].map(() => client.accessToken(user)));

  expect(tokenCalls).toBe(1);
  expect(new Set(tokens)).toEqual(new Set(["a1"]));
  expect((await store.getUser("u1"))!.stravaTokens!.refreshToken).toBe("r1");
});
