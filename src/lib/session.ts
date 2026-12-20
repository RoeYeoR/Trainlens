import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Stateless session: the cookie value is "<userId>.<HMAC of userId>". Only the server can
 * produce a valid signature, so a visitor can read only the account they connected.
 */
export const SESSION_COOKIE = "tl_session";

const sign = (userId: string, secret: string) => createHmac("sha256", secret).update(userId).digest("base64url");

export function sessionValue(userId: string, secret: string): string {
  return `${userId}.${sign(userId, secret)}`;
}

export function verifySession(value: string | undefined, secret: string): string | null {
  if (!value) return null;
  const dot = value.lastIndexOf(".");
  if (dot <= 0) return null;
  const userId = value.slice(0, dot);
  const given = Buffer.from(value.slice(dot + 1));
  const expected = Buffer.from(sign(userId, secret));
  return given.length === expected.length && timingSafeEqual(given, expected) ? userId : null;
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return undefined;
}
