import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Activity, DailyStory, DeadLetter, User, WellnessDay } from "../domain/types.js";
import type { Store } from "./store.js";

interface Snapshot {
  users: Record<string, User>;
  events: Record<string, unknown>;
  activities: Record<string, Activity>; // key: `${userId}/${activityId}`
  wellness: Record<string, WellnessDay>; // key: `${userId}/${date}`
  stories: Record<string, DailyStory>;
  deadLetters: DeadLetter[];
}

const empty = (): Snapshot => ({
  users: {},
  events: {},
  activities: {},
  wellness: {},
  stories: {},
  deadLetters: [],
});

/** In-memory store with optional JSON-file persistence (local dev only). */
export class MemoryStore implements Store {
  private db: Snapshot;

  constructor(private readonly file?: string) {
    this.db = file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : empty();
  }

  private persist() {
    if (this.file) writeFileSync(this.file, JSON.stringify(this.db));
  }

  async getUser(id: string) {
    return this.db.users[id];
  }
  async upsertUser(user: User) {
    this.db.users[user.id] = user;
    this.persist();
  }
  async findUserByStravaAthlete(athleteId: number) {
    return Object.values(this.db.users).find((u) => u.stravaAthleteId === athleteId);
  }

  async recordEventOnce(key: string, payload: unknown) {
    if (key in this.db.events) return false;
    this.db.events[key] = payload;
    this.persist();
    return true;
  }

  async upsertActivity(a: Activity) {
    this.db.activities[`${a.userId}/${a.id}`] = a;
    this.persist();
  }
  async deleteActivity(userId: string, activityId: string) {
    delete this.db.activities[`${userId}/${activityId}`];
    this.persist();
  }
  async listActivities(userId: string, fromIso: string, toIso: string) {
    return Object.values(this.db.activities)
      .filter((a) => a.userId === userId && a.startTime >= fromIso && a.startTime < toIso)
      .sort((a, b) => a.startTime.localeCompare(b.startTime));
  }

  async upsertWellness(day: WellnessDay) {
    this.db.wellness[`${day.userId}/${day.date}`] = day;
    this.persist();
  }
  async listWellness(userId: string, fromDate: string, toDate: string) {
    return Object.values(this.db.wellness)
      .filter((w) => w.userId === userId && w.date >= fromDate && w.date <= toDate)
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  async saveStory(story: DailyStory) {
    this.db.stories[`${story.userId}/${story.date}`] = story;
    this.persist();
  }
  async getStory(userId: string, date: string) {
    return this.db.stories[`${userId}/${date}`];
  }

  async pushDeadLetter(dl: DeadLetter) {
    this.db.deadLetters.unshift(dl);
    this.persist();
  }
  async listDeadLetters(limit = 50) {
    return this.db.deadLetters.slice(0, limit);
  }
}
