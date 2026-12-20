import Anthropic from "@anthropic-ai/sdk";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import * as z from "zod";
import { config } from "../config.js";
import { findAnomalies, periodSummary, sessionLoad, trainingLoad } from "../analytics/metrics.js";
import { addDays, isoDate } from "../lib/util.js";
import type { Store } from "../store/store.js";

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("Date as YYYY-MM-DD");
const endExclusive = (day: string) => `${addDays(day, 1)}T00:00:00.000Z`;
const startOf = (day: string) => `${day}T00:00:00.000Z`;

/**
 * Every number the coach states must come from one of these tools - they read the
 * normalized store, so the model explains data instead of inventing it.
 */
export function coachTools(store: Store, userId: string) {
  return [
    betaZodTool({
      name: "get_period_summary",
      description:
        "Totals for a date range: sessions, km, hours, training load, average HR, broken down by sport. Use it to answer 'how much did I train' questions.",
      inputSchema: z.object({ from: Day, to: Day }),
      run: async ({ from, to }) => {
        const acts = await store.listActivities(userId, startOf(from), endExclusive(to));
        return JSON.stringify({ from, to, ...periodSummary(acts) });
      },
    }),
    betaZodTool({
      name: "compare_periods",
      description: "Compare two date ranges side by side (e.g. this week vs last week).",
      inputSchema: z.object({ a_from: Day, a_to: Day, b_from: Day, b_to: Day }),
      run: async (i) => {
        const [a, b] = await Promise.all([
          store.listActivities(userId, startOf(i.a_from), endExclusive(i.a_to)),
          store.listActivities(userId, startOf(i.b_from), endExclusive(i.b_to)),
        ]);
        return JSON.stringify({
          a: { from: i.a_from, to: i.a_to, ...periodSummary(a) },
          b: { from: i.b_from, to: i.b_to, ...periodSummary(b) },
        });
      },
    }),
    betaZodTool({
      name: "list_activities",
      description: "Individual sessions in a date range, with HR, load and the weather at the start.",
      inputSchema: z.object({ from: Day, to: Day, sport: z.string().optional().describe("run, ride, swim...") }),
      run: async ({ from, to, sport }) => {
        const acts = await store.listActivities(userId, startOf(from), endExclusive(to));
        return JSON.stringify(
          acts
            .filter((a) => !sport || a.sport === sport)
            .map((a) => ({
              date: a.startTime,
              name: a.name,
              sport: a.sport,
              km: Math.round(a.distanceM / 100) / 10,
              minutes: Math.round(a.durationSec / 60),
              avgHr: a.avgHr,
              load: sessionLoad(a),
              weather: a.weather,
            })),
        );
      },
    }),
    betaZodTool({
      name: "get_training_load",
      description:
        "Acute (7-day) vs chronic (28-day) training load and their ratio on a date. Zones: <0.8 detraining, 0.8-1.3 optimal, 1.3-1.5 caution, >1.5 high injury risk.",
      inputSchema: z.object({ date: Day }),
      run: async ({ date }) => {
        const acts = await store.listActivities(userId, startOf(addDays(date, -27)), endExclusive(date));
        return JSON.stringify(trainingLoad(acts, date));
      },
    }),
    betaZodTool({
      name: "get_wellness",
      description: "Daily wearable data for a date range: resting HR, HRV, sleep hours, steps.",
      inputSchema: z.object({ from: Day, to: Day }),
      run: async ({ from, to }) => JSON.stringify(await store.listWellness(userId, from, to)),
    }),
    betaZodTool({
      name: "find_anomalies",
      description:
        "Days in a range that deviate from the athlete's own 21-day baseline (elevated resting HR, HRV drop, low sleep) plus load spikes.",
      inputSchema: z.object({ from: Day, to: Day }),
      run: async ({ from, to }) => {
        const [wellness, acts] = await Promise.all([
          store.listWellness(userId, addDays(from, -21), to),
          store.listActivities(userId, startOf(addDays(to, -27)), endExclusive(to)),
        ]);
        return JSON.stringify(findAnomalies(wellness, acts, from, to));
      },
    }),
  ];
}

const SYSTEM = `You are TrainLens, an endurance coach who explains an athlete's own training data in plain language.

Rules:
- Every number you state must come from a tool result in this conversation. If the data is not there, say so.
- Explain *why* when the data supports it: connect load, sleep, resting HR and weather.
- Be concise and concrete: short paragraphs, real dates and numbers, one practical suggestion at most.
- You are not a doctor. For symptoms like chest pain or dizziness, tell the athlete to see a professional.`;

export type ChatTurn = { role: "user" | "assistant"; content: string };

export class Coach {
  private client = new Anthropic();

  constructor(private readonly store: Store) {}

  async reply(userId: string, history: ChatTurn[], today = isoDate(new Date())): Promise<string> {
    const final = await this.client.beta.messages.toolRunner({
      model: config.ai.model,
      max_tokens: 16000,
      max_iterations: 8,
      output_config: { effort: config.ai.effort },
      // If the model declines, the API re-runs the request on a fallback model automatically.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM,
      tools: coachTools(this.store, userId),
      messages: [
        ...history.slice(0, -1),
        { role: "user", content: `Today is ${today}.\n\n${history.at(-1)?.content ?? ""}` },
      ],
    });
    if (final.stop_reason === "refusal") return "I can't help with that one.";
    return final.content
      .flatMap((b) => (b.type === "text" ? [b.text] : []))
      .join("\n")
      .trim();
  }

  /** The nightly "story of your training day", generated by a scheduled job. */
  dailyStory(userId: string, date: string) {
    return this.reply(
      userId,
      [
        {
          role: "user",
          content: `Write my training story for ${date} in 4-6 sentences: what I did today, how it fits the last 7 days, how my body is responding (wellness and anomalies), and one suggestion for tomorrow.`,
        },
      ],
      date,
    );
  }
}
