import { Firestore } from "@google-cloud/firestore";
import type { Activity, DailyStory, DeadLetter, User, WellnessDay } from "../domain/types.js";
import type { Store } from "./store.js";

const ALREADY_EXISTS = 6; // gRPC status code

/**
 * Firestore layout:
 *   users/{userId}
 *   users/{userId}/activities/{activityId}
 *   users/{userId}/wellness/{yyyy-mm-dd}
 *   users/{userId}/stories/{yyyy-mm-dd}
 *   events/{idempotencyKey}        <- create() fails if it exists => duplicate delivery
 *   deadLetters/{id}
 * Activity ids are encoded because "strava:123" contains no '/', but we stay defensive.
 */
export class FirestoreStore implements Store {
  private db = new Firestore({ ignoreUndefinedProperties: true });

  private user(id: string) {
    return this.db.collection("users").doc(id);
  }

  async getUser(id: string) {
    const snap = await this.user(id).get();
    return snap.exists ? (snap.data() as User) : undefined;
  }
  async upsertUser(user: User) {
    await this.user(user.id).set(user, { merge: true });
  }
  async findUserByStravaAthlete(athleteId: number) {
    const q = await this.db.collection("users").where("stravaAthleteId", "==", athleteId).limit(1).get();
    return q.empty ? undefined : (q.docs[0]!.data() as User);
  }

  async recordEventOnce(key: string, payload: unknown) {
    try {
      // create() is atomic: two concurrent deliveries of the same event cannot both succeed.
      await this.db.collection("events").doc(key).create({ payload, receivedAt: new Date().toISOString() });
      return true;
    } catch (e) {
      if ((e as { code?: number }).code === ALREADY_EXISTS) return false;
      throw e;
    }
  }

  async upsertActivity(a: Activity) {
    await this.user(a.userId).collection("activities").doc(encodeURIComponent(a.id)).set(a);
  }
  async deleteActivity(userId: string, activityId: string) {
    await this.user(userId).collection("activities").doc(encodeURIComponent(activityId)).delete();
  }
  async listActivities(userId: string, fromIso: string, toIso: string) {
    const q = await this.user(userId)
      .collection("activities")
      .where("startTime", ">=", fromIso)
      .where("startTime", "<", toIso)
      .orderBy("startTime")
      .get();
    return q.docs.map((d) => d.data() as Activity);
  }

  async upsertWellness(day: WellnessDay) {
    await this.user(day.userId).collection("wellness").doc(day.date).set(day);
  }
  async listWellness(userId: string, fromDate: string, toDate: string) {
    const q = await this.user(userId)
      .collection("wellness")
      .where("date", ">=", fromDate)
      .where("date", "<=", toDate)
      .orderBy("date")
      .get();
    return q.docs.map((d) => d.data() as WellnessDay);
  }

  async saveStory(story: DailyStory) {
    await this.user(story.userId).collection("stories").doc(story.date).set(story);
  }
  async getStory(userId: string, date: string) {
    const snap = await this.user(userId).collection("stories").doc(date).get();
    return snap.exists ? (snap.data() as DailyStory) : undefined;
  }

  async pushDeadLetter(dl: DeadLetter) {
    await this.db.collection("deadLetters").doc(dl.id).set(dl);
  }
  async listDeadLetters(limit = 50) {
    const q = await this.db.collection("deadLetters").orderBy("failedAt", "desc").limit(limit).get();
    return q.docs.map((d) => d.data() as DeadLetter);
  }
}
