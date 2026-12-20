import type { Activity, DailyStory, DeadLetter, User, WellnessDay } from "../domain/types.js";

/**
 * Persistence boundary. MemoryStore runs locally and in tests; FirestoreStore runs on Cloud Run.
 * Everything above this interface is storage-agnostic.
 */
export interface Store {
  getUser(id: string): Promise<User | undefined>;
  upsertUser(user: User): Promise<void>;
  findUserByStravaAthlete(athleteId: number): Promise<User | undefined>;

  /** Records a raw inbound event. Returns false if the key was already seen (duplicate delivery). */
  recordEventOnce(key: string, payload: unknown): Promise<boolean>;

  upsertActivity(activity: Activity): Promise<void>;
  deleteActivity(userId: string, activityId: string): Promise<void>;
  listActivities(userId: string, fromIso: string, toIso: string): Promise<Activity[]>;

  upsertWellness(day: WellnessDay): Promise<void>;
  listWellness(userId: string, fromDate: string, toDate: string): Promise<WellnessDay[]>;

  saveStory(story: DailyStory): Promise<void>;
  getStory(userId: string, date: string): Promise<DailyStory | undefined>;

  pushDeadLetter(dl: DeadLetter): Promise<void>;
  listDeadLetters(limit?: number): Promise<DeadLetter[]>;
}
