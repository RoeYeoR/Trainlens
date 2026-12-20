import { createHash } from "node:crypto";

/** Stable hash of a JSON value (keys sorted) - used as an idempotency key. */
export function stableHash(value: unknown): string {
  return createHash("sha256").update(stableStringify(value)).digest("hex").slice(0, 32);
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

export const isoDate = (d: Date | string) => new Date(d).toISOString().slice(0, 10);

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return isoDate(d);
}

export const log = (msg: string, fields: Record<string, unknown> = {}) =>
  // Structured JSON logs - Cloud Logging parses these automatically on Cloud Run.
  console.log(JSON.stringify({ severity: "INFO", message: msg, ...fields }));

export const logError = (msg: string, fields: Record<string, unknown> = {}) =>
  console.error(JSON.stringify({ severity: "ERROR", message: msg, ...fields }));
