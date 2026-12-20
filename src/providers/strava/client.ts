import type { OAuthTokens, User } from "../../domain/types.js";
import { fetchWithRetry, HttpError, type RetryOptions } from "../../lib/http.js";
import { log } from "../../lib/util.js";
import type { Store } from "../../store/store.js";

export interface StravaEndpoints {
  apiBase: string;
  oauthBase: string;
  clientId: string;
  clientSecret: string;
}

/** Last rate-limit usage Strava reported (X-RateLimit-Usage: "15min,daily"). */
export const rateLimitState = {
  limit15m: undefined as number | undefined,
  limitDaily: undefined as number | undefined,
  used15m: undefined as number | undefined,
  usedDaily: undefined as number | undefined,
  updatedAt: undefined as string | undefined,
};

function recordRateLimit(res: Response) {
  const limit = res.headers.get("x-ratelimit-limit");
  const usage = res.headers.get("x-ratelimit-usage");
  if (!limit || !usage) return;
  const [l15, lDay] = limit.split(",").map(Number);
  const [u15, uDay] = usage.split(",").map(Number);
  Object.assign(rateLimitState, {
    limit15m: l15,
    limitDaily: lDay,
    used15m: u15,
    usedDaily: uDay,
    updatedAt: new Date().toISOString(),
  });
  if (l15 && u15 !== undefined && u15 / l15 > 0.8) {
    log("strava rate limit above 80% of 15-minute window", { used: u15, limit: l15 });
  }
}

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  athlete?: { id: number; firstname?: string; lastname?: string };
}

export class StravaClient {
  constructor(
    private readonly endpoints: StravaEndpoints,
    private readonly store: Store,
    private readonly retry: RetryOptions = {},
  ) {}

  authorizeUrl(redirectUri: string, state: string) {
    const u = new URL(`${this.endpoints.oauthBase}/authorize`);
    u.search = new URLSearchParams({
      client_id: this.endpoints.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      approval_prompt: "auto",
      scope: "read,activity:read_all",
      state,
    }).toString();
    return u.toString();
  }

  async exchangeCode(code: string): Promise<TokenResponse> {
    return this.tokenRequest({ grant_type: "authorization_code", code });
  }

  private async tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
    const res = await fetchWithRetry(
      `${this.endpoints.oauthBase}/token`,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: this.endpoints.clientId,
          client_secret: this.endpoints.clientSecret,
          ...params,
        }),
      },
      this.retry,
    );
    return (await res.json()) as TokenResponse;
  }

  /** In-flight refreshes per user, so concurrent workers share one refresh (single-flight). */
  private refreshing = new Map<string, Promise<OAuthTokens>>();

  /** Returns a valid access token, refreshing (and persisting the rotated refresh token) if needed. */
  async accessToken(user: User, force = false): Promise<string> {
    // Re-read: another worker may already have refreshed and rotated the tokens.
    const latest = (await this.store.getUser(user.id)) ?? user;
    const tokens = latest.stravaTokens;
    if (!tokens) throw new Error(`user ${user.id} has no Strava connection`);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!force && tokens.expiresAt - 60 > nowSec) return tokens.accessToken;

    let inFlight = this.refreshing.get(user.id);
    if (!inFlight) {
      inFlight = this.refresh(latest, tokens).finally(() => this.refreshing.delete(user.id));
      this.refreshing.set(user.id, inFlight);
    }
    return (await inFlight).accessToken;
  }

  private async refresh(user: User, tokens: OAuthTokens): Promise<OAuthTokens> {
    const r = await this.tokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refreshToken });
    const fresh: OAuthTokens = {
      accessToken: r.access_token,
      refreshToken: r.refresh_token, // Strava may rotate it - always store the latest one
      expiresAt: r.expires_at,
    };
    await this.store.upsertUser({ ...user, stravaTokens: fresh });
    log("strava token refreshed", { userId: user.id });
    return fresh;
  }

  private async get(user: User, path: string): Promise<unknown> {
    const call = async (token: string) => {
      const res = await fetchWithRetry(
        `${this.endpoints.apiBase}${path}`,
        { headers: { authorization: `Bearer ${token}` } },
        this.retry,
      );
      recordRateLimit(res);
      return res.json();
    };
    try {
      return await call(await this.accessToken(user));
    } catch (e) {
      // Token revoked or expired early: refresh once and retry, otherwise give up.
      if (e instanceof HttpError && e.status === 401) return call(await this.accessToken(user, true));
      throw e;
    }
  }

  getActivity(user: User, id: number) {
    return this.get(user, `/activities/${id}`);
  }

  listActivities(user: User, afterEpochSec: number, page = 1, perPage = 50) {
    return this.get(user, `/athlete/activities?after=${afterEpochSec}&page=${page}&per_page=${perPage}`) as Promise<
      Array<{ id: number }>
    >;
  }
}
