import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import express, { type NextFunction, type Request, type Response } from "express";
import * as z from "zod";
import { Coach } from "./agent/coach.js";
import { dailyLoads, findAnomalies, periodSummary, trainingLoad } from "./analytics/metrics.js";
import { config } from "./config.js";
import { createJobHandler } from "./ingest/pipeline.js";
import { InProcessQueue } from "./ingest/queue.js";
import { RateLimiter } from "./lib/rateLimit.js";
import { readCookie, SESSION_COOKIE, sessionValue, verifySession } from "./lib/session.js";
import { addDays, isoDate, log, logError } from "./lib/util.js";
import { demoFreshness } from "./providers/simulator/freshness.js";
import { generateHistory, simState, simulatorRouter, type Faults } from "./providers/simulator/simulator.js";
import { rateLimitState, StravaClient } from "./providers/strava/client.js";
import { handleStravaEvent, type EventOutcome } from "./providers/strava/webhook.js";
import { weatherAt } from "./providers/weather/openMeteo.js";
import { FirestoreStore } from "./store/firestore.js";
import { MemoryStore } from "./store/memory.js";
import type { Store } from "./store/store.js";

const store: Store = config.store === "firestore" ? new FirestoreStore() : new MemoryStore(config.memoryStoreFile);

const realStrava = new StravaClient(
  {
    apiBase: config.strava.apiBase,
    oauthBase: config.strava.oauthBase,
    clientId: config.strava.clientId,
    clientSecret: config.strava.clientSecret,
  },
  store,
);
const selfBase = `http://127.0.0.1:${config.port}/sim/strava`;
const simStrava = new StravaClient(
  { apiBase: `${selfBase}/api/v3`, oauthBase: `${selfBase}/oauth`, clientId: "sim", clientSecret: "sim" },
  store,
  { baseDelayMs: 200 },
);

// Cache weather per ~1 km cell and hour: many sessions share a start point and hour.
const weatherCache = new Map<string, ReturnType<typeof weatherAt>>();
const cachedWeather = (lat: number, lon: number, startIso: string) => {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)},${startIso.slice(0, 13)}`;
  if (!weatherCache.has(key)) weatherCache.set(key, weatherAt(lat, lon, startIso).catch((e) => (weatherCache.delete(key), Promise.reject(e))));
  return weatherCache.get(key)!;
};

let queue: InProcessQueue;
const handler = createJobHandler({
  store,
  stravaFor: (user) => (user.id.startsWith("demo") ? simStrava : realStrava),
  weatherAt: cachedWeather,
  queue: () => queue,
});
queue = new InProcessQueue(handler, store, { concurrency: 4, baseDelayMs: 500 });
const coach = new Coach(store);

const app = express();
// Cloud Run sits behind one Google front end that appends the client IP to X-Forwarded-For.
app.set("trust proxy", 1);
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), "../public")));

const wrap =
  (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch(next);

// ---------- Strava OAuth ----------
const oauthStates = new Map<string, number>(); // state -> expiry (CSRF protection)

app.get("/auth/strava", (_req, res) => {
  const state = randomBytes(16).toString("hex");
  oauthStates.set(state, Date.now() + 10 * 60_000);
  res.redirect(realStrava.authorizeUrl(`${config.publicBaseUrl}/auth/strava/callback`, state));
});

app.get(
  "/auth/strava/callback",
  wrap(async (req, res) => {
    const { code, state, error } = req.query as Record<string, string | undefined>;
    const expiry = state ? oauthStates.get(state) : undefined;
    if (state) oauthStates.delete(state);
    if (error || !code || !expiry || expiry < Date.now()) {
      res.status(400).send("Strava authorization failed or expired. <a href='/'>Back</a>");
      return;
    }
    const t = await realStrava.exchangeCode(code);
    if (!t.athlete) throw new Error("token response without athlete");
    const userId = `strava-${t.athlete.id}`;
    const existing = await store.getUser(userId);
    await store.upsertUser({
      id: userId,
      displayName: [t.athlete.firstname, t.athlete.lastname].filter(Boolean).join(" ") || userId,
      stravaAthleteId: t.athlete.id,
      stravaTokens: { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: t.expires_at },
      createdAt: existing?.createdAt ?? new Date().toISOString(),
    });
    // Backfill the last 60 days in the background; new activities then arrive by webhook.
    await queue.enqueue({ kind: "strava.backfill", userId, afterEpochSec: Math.floor(Date.now() / 1000) - 60 * 86400 });
    // The signed cookie is what lets this browser - and only this browser - read the account.
    res.cookie(SESSION_COOKIE, sessionValue(userId, config.sessionSecret), {
      httpOnly: true,
      secure: config.publicBaseUrl.startsWith("https://"),
      sameSite: "lax",
      maxAge: 30 * 86400_000,
      path: "/",
    });
    res.redirect(`/?user=${encodeURIComponent(userId)}`);
  }),
);

app.post("/auth/logout", (_req, res) => {
  res.clearCookie(SESSION_COOKIE, { path: "/" });
  res.json({ ok: true });
});

// ---------- Strava webhooks ----------
app.get("/webhooks/strava", (req, res) => {
  // Subscription validation handshake.
  if (req.query["hub.mode"] === "subscribe" && req.query["hub.verify_token"] === config.strava.verifyToken) {
    res.json({ "hub.challenge": req.query["hub.challenge"] });
    return;
  }
  res.sendStatus(403);
});

app.post(
  "/webhooks/strava",
  wrap(async (req, res) => {
    const outcome = await handleStravaEvent(req.body, {
      store,
      queue,
      expectedSubscriptionId: config.strava.subscriptionId,
    });
    res.status(200).json({ outcome });
  }),
);

// ---------- Simulator (demo athlete + fault injection) ----------
app.use("/sim/strava", simulatorRouter());

const SimRun = z.object({
  days: z.number().int().min(7).max(120).default(42),
  faults: z
    .object({
      rateLimitNext: z.number().int().min(0).max(50),
      serverErrorNext: z.number().int().min(0).max(50),
      schemaDrift: z.boolean(),
      duplicateWebhooks: z.boolean(),
      expiredToken: z.boolean(),
    })
    .partial()
    .default({}),
});

// Syncs share the simulator's state, so they run one at a time.
let lastSync: Promise<unknown> = Promise.resolve();
function syncDemo(days: number, faults: Partial<Faults>) {
  const run = lastSync.then(() => runDemoSync(days, faults));
  lastSync = run.catch(() => undefined);
  return run;
}

async function runDemoSync(days: number, faults: Partial<Faults>) {
  const userId = "demo";
  Object.assign(simState.faults, {
    rateLimitNext: 0,
    serverErrorNext: 0,
    schemaDrift: false,
    duplicateWebhooks: false,
    expiredToken: true,
    ...faults,
  } satisfies Faults);
  simState.activities.clear();
  simState.calls = { ok: 0, rateLimited: 0, serverErrors: 0, tokenRefreshes: 0 };

  const nowSec = Math.floor(Date.now() / 1000);
  await store.upsertUser({
    id: userId,
    displayName: "Demo athlete",
    stravaAthleteId: 1,
    stravaTokens: {
      accessToken: "sim-access-initial",
      refreshToken: "sim-refresh-initial",
      expiresAt: simState.faults.expiredToken ? nowSec - 60 : nowSec + 3600,
    },
    createdAt: new Date().toISOString(),
  });

  const history = generateHistory(userId, days);
  for (const day of history.wellness) await queue.enqueue({ kind: "wellness.upsert", day });

  // Each run acts like a fresh push subscription. Generated activities are deterministic, so
  // without this the idempotency keys from the previous run would mark every event a duplicate.
  const subscriptionId = Date.now() % 1_000_000_000;
  const outcomes: Record<EventOutcome, number> = { queued: 0, duplicate: 0, ignored: 0, deauthorized: 0 };
  for (const a of history.activities) {
    simState.activities.set(a.id as number, a);
    const event = {
      object_type: "activity",
      object_id: a.id,
      aspect_type: "create",
      owner_id: 1,
      subscription_id: subscriptionId,
      event_time: Math.floor(Date.parse(String(a.start_date)) / 1000) + 600,
    };
    const deliveries = simState.faults.duplicateWebhooks ? 2 : 1;
    for (let i = 0; i < deliveries; i++) outcomes[await handleStravaEvent(event, { store, queue })]++;
  }
  await queue.drain();

  // Generated IDs are reused on every run, but the number of sessions varies by weekday.
  // Remove leftovers from an earlier, longer run so they don't show up as extra sessions.
  const current = new Set(history.activities.map((a) => String(a.id)));
  const from = `${history.wellness[0].date}T00:00:00.000Z`;
  const stored = await store.listActivities(userId, from, `${addDays(isoDate(new Date()), 1)}T00:00:00.000Z`);
  for (const a of stored) if (!current.has(a.externalId)) await store.deleteActivity(userId, a.id);

  return {
    generated: { activities: history.activities.length, wellnessDays: history.wellness.length },
    webhookOutcomes: outcomes,
    upstreamCalls: simState.calls,
    queue: queue.stats,
  };
}

let lastSimRun = 0;
app.post(
  "/sim/run",
  wrap(async (req, res) => {
    const { days, faults } = SimRun.parse(req.body ?? {});
    if (Date.now() - lastSimRun < config.simCooldownMs) {
      res.status(429).set("retry-after", String(Math.ceil(config.simCooldownMs / 1000))).json({ error: "simulator is cooling down, try again shortly" });
      return;
    }
    lastSimRun = Date.now();
    res.json(await syncDemo(days, faults));
  }),
);

const ensureFreshDemo = demoFreshness({ store, sync: () => syncDemo(42, {}) });

// ---------- Read API for the dashboard ----------
/**
 * The demo athlete is public. A real account is visible only to the browser holding that
 * account's signed session cookie; anyone else gets the same 404 as for an unknown user,
 * so the response doesn't even reveal whether the account exists.
 */
function allowedUser(req: Request, requested: string): string | null {
  if (requested === "demo") return requested;
  return verifySession(readCookie(req.headers.cookie, SESSION_COOKIE), config.sessionSecret) === requested ? requested : null;
}
const userParam = (req: Request) => String(req.query.user ?? "demo");

app.get(
  "/api/summary",
  wrap(async (req, res) => {
    const userId = allowedUser(req, userParam(req));
    if (!userId) {
      res.status(404).json({ error: "unknown user - run the simulator or connect Strava" });
      return;
    }
    if (userId === "demo") await ensureFreshDemo();
    const today = isoDate(new Date());
    const weekStart = addDays(today, -6);
    const [user, acts, wellness] = await Promise.all([
      store.getUser(userId),
      store.listActivities(userId, `${addDays(today, -41)}T00:00:00.000Z`, `${addDays(today, 1)}T00:00:00.000Z`),
      store.listWellness(userId, addDays(today, -41), today),
    ]);
    if (!user) {
      res.status(404).json({ error: "unknown user - run the simulator or connect Strava" });
      return;
    }
    const inRange = (from: string, to: string) => acts.filter((a) => a.startTime.slice(0, 10) >= from && a.startTime.slice(0, 10) <= to);
    // Daily load for the chart: 28 days shown, with a trailing 7-day average (needs 6 earlier days).
    const daily = Object.entries(dailyLoads(acts, addDays(today, -33), today));
    const loadHistory = daily.slice(6).map(([date, load], i) => ({
      date,
      load: Math.round(load),
      avg7: Math.round(daily.slice(i, i + 7).reduce((s, [, v]) => s + v, 0) / 7),
    }));
    res.json({
      loadHistory,
      user: { id: user.id, displayName: user.displayName, stravaConnected: Boolean(user.stravaTokens) },
      thisWeek: periodSummary(inRange(weekStart, today)),
      lastWeek: periodSummary(inRange(addDays(weekStart, -7), addDays(today, -7))),
      load: trainingLoad(acts, today),
      anomalies: findAnomalies(wellness, acts, addDays(today, -6), today),
      recent: acts.slice(-8).reverse(),
      story: await store.getStory(userId, today),
    });
  }),
);

app.get(
  "/api/health",
  wrap(async (_req, res) => {
    res.json({
      ok: true,
      store: config.store,
      queue: { depth: queue.depth, ...queue.stats },
      stravaRateLimit: rateLimitState,
      deadLetters: await store.listDeadLetters(20),
    });
  }),
);

// ---------- AI coach ----------
const ChatBody = z.object({
  user: z.string().default("demo"),
  messages: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().min(1).max(4000) }))
    .min(1)
    .max(30)
    .refine((m) => m.at(-1)?.role === "user", "last message must be from the user"),
});

const perVisitor = new RateLimiter(config.chatLimits.perVisitor, 10 * 60_000);
const perDay = new RateLimiter(config.chatLimits.perDay, 24 * 3600_000);

app.post(
  "/api/chat",
  wrap(async (req, res) => {
    const body = ChatBody.parse(req.body);
    const chatUser = allowedUser(req, body.user);
    if (!chatUser) {
      res.status(404).json({ error: "unknown user" });
      return;
    }
    // Every question costs money, so limit each visitor and cap the total per day.
    const visitorWait = perVisitor.hit(req.ip ?? "unknown");
    const dayWait = visitorWait ? 0 : perDay.hit("all");
    if (visitorWait || dayWait) {
      res
        .status(429)
        .set("retry-after", String(Math.ceil((visitorWait || dayWait) / 1000)))
        .json({
          error: visitorWait
            ? "You've asked a lot of questions - try again in a few minutes."
            : "The demo coach has reached today's question limit. Try again tomorrow.",
        });
      return;
    }
    if (chatUser === "demo") await ensureFreshDemo();
    const reply = await coach.reply(chatUser, body.messages);
    res.json({ reply });
  }),
);

// ---------- Scheduled jobs (Cloud Scheduler -> HTTP) ----------
const requireJobsToken = (req: Request, res: Response, next: NextFunction) => {
  if (req.headers.authorization !== `Bearer ${config.jobsToken}`) {
    res.sendStatus(401);
    return;
  }
  next();
};

app.post(
  "/jobs/daily-story",
  requireJobsToken,
  wrap(async (req, res) => {
    const userId = String(req.body?.user ?? "demo");
    const date = String(req.body?.date ?? isoDate(new Date()));
    const text = await coach.dailyStory(userId, date);
    await store.saveStory({ userId, date, text, createdAt: new Date().toISOString() });
    res.json({ userId, date, text });
  }),
);

// ---------- Errors ----------
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: "invalid request", issues: err.issues });
    return;
  }
  // Missing or invalid Anthropic credentials: the SDK throws before or at the first request.
  if (err instanceof Anthropic.AuthenticationError || (err instanceof Error && /authentication method|apiKey/i.test(err.message))) {
    res.status(503).json({ error: "AI coach is not configured: set ANTHROPIC_API_KEY" });
    return;
  }
  logError("request failed", { error: err instanceof Error ? err.stack : String(err) });
  // The AI provider is up but refusing on account grounds (credits, spend limit, overload):
  // tell the visitor the coach is unavailable instead of a generic 500.
  if (err instanceof Anthropic.APIError && (/credit balance|spend limit/i.test(err.message) || err.status === 429 || err.status === 529)) {
    res.status(503).json({ error: "The AI coach is temporarily unavailable. The rest of the dashboard still works." });
    return;
  }
  res.status(500).json({ error: "internal error" });
});

app.listen(config.port, () => log("trainlens listening", { port: config.port, store: config.store }));
