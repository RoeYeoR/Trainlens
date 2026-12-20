import { expect, it } from "vitest";
import { RateLimiter } from "../src/lib/rateLimit.js";

it("allows up to the limit per window, then blocks until the window resets", () => {
  let t = 0;
  const rl = new RateLimiter(2, 1000, () => t);
  expect(rl.hit("a")).toBe(0);
  expect(rl.hit("a")).toBe(0);
  t = 400;
  expect(rl.hit("a")).toBe(600); // blocked, 600 ms left
  expect(rl.hit("b")).toBe(0); // other visitors unaffected
  t = 1000;
  expect(rl.hit("a")).toBe(0); // new window
});
