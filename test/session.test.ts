import { expect, it } from "vitest";
import { readCookie, sessionValue, verifySession } from "../src/lib/session.js";

const secret = "test-secret";

it("accepts a value the server signed and rejects tampering", () => {
  const v = sessionValue("strava-123", secret);
  expect(verifySession(v, secret)).toBe("strava-123");
  expect(verifySession(v.replace("strava-123", "strava-456"), secret)).toBeNull(); // someone else's id
  expect(verifySession(v, "other-secret")).toBeNull();
  expect(verifySession("strava-123", secret)).toBeNull();
  expect(verifySession(undefined, secret)).toBeNull();
});

it("reads a cookie from the header", () => {
  expect(readCookie("a=1; tl_session=x.y%3D; b=2", "tl_session")).toBe("x.y=");
  expect(readCookie(undefined, "tl_session")).toBeUndefined();
});
