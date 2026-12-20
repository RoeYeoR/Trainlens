import "dotenv/config";

// Secrets created by piping from a shell often end in a newline, which breaks an HTTP header.
if (process.env.ANTHROPIC_API_KEY) process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY.trim();

function env(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) throw new Error(`Missing required env var ${name}`);
  return value;
}

export const config = {
  port: Number(env("PORT", "8080")),
  publicBaseUrl: env("PUBLIC_BASE_URL", "http://localhost:8080"),
  store: env("STORE", "memory") as "memory" | "firestore",
  memoryStoreFile: process.env.MEMORY_STORE_FILE, // optional JSON persistence for local dev
  // Shared secret for Cloud Scheduler -> /jobs/*. Trimmed: secrets created from a shell often end in a newline.
  jobsToken: env("JOBS_TOKEN", "dev-jobs-token").trim(),
  sessionSecret: env("SESSION_SECRET", "dev-session-secret").trim(), // signs the cookie that scopes a visitor to their own data
  simCooldownMs: Number(env("SIM_COOLDOWN_MS", "0")), // throttle the public /sim/run endpoint in production
  strava: {
    clientId: process.env.STRAVA_CLIENT_ID ?? "",
    clientSecret: process.env.STRAVA_CLIENT_SECRET ?? "",
    verifyToken: env("STRAVA_VERIFY_TOKEN", "dev-verify-token"),
    subscriptionId: process.env.STRAVA_SUBSCRIPTION_ID, // reject webhook events from other subscriptions
    apiBase: env("STRAVA_API_BASE", "https://www.strava.com/api/v3"),
    oauthBase: env("STRAVA_OAUTH_BASE", "https://www.strava.com/oauth"),
  },
  weather: {
    forecastBase: env("OPEN_METEO_BASE", "https://api.open-meteo.com/v1"),
    archiveBase: env("OPEN_METEO_ARCHIVE_BASE", "https://archive-api.open-meteo.com/v1"),
  },
  chatLimits: {
    perVisitor: Number(env("CHAT_LIMIT_PER_VISITOR", "10")), // questions per visitor per 10 minutes
    perDay: Number(env("CHAT_LIMIT_PER_DAY", "200")), // questions per day across everyone: a cost ceiling
  },
  ai: {
    model: "claude-opus-5-5",
    effort: (process.env.AI_EFFORT ?? "medium") as "low" | "medium" | "high",
  },
};
