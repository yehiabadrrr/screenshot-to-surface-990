import { describe, expect, it } from "vitest";
import { readSignedInAt, sessionExpired, SIGNED_IN_AT_KEY } from "./auth-session";

const DAY = 24 * 60 * 60 * 1000;
const memory = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    m,
  };
};

describe("30-day sign-in", () => {
  it("expires after 30 days, not before", () => {
    const t0 = Date.UTC(2026, 10, 1);
    expect(sessionExpired(t0, t0 + 30 * DAY)).toBe(false);
    expect(sessionExpired(t0, t0 + 30 * DAY + 1)).toBe(true);
  });
  it("starts the clock now for a session without a stored time", () => {
    const s = memory();
    expect(readSignedInAt(s, 1000)).toBe(1000);
    expect(s.m.get(SIGNED_IN_AT_KEY)).toBe("1000");
  });
  it("keeps a valid stored time and repairs a future or broken one", () => {
    expect(readSignedInAt(memory({ [SIGNED_IN_AT_KEY]: "500" }), 1000)).toBe(500);
    expect(readSignedInAt(memory({ [SIGNED_IN_AT_KEY]: "5000" }), 1000)).toBe(1000);
    expect(readSignedInAt(memory({ [SIGNED_IN_AT_KEY]: "x" }), 1000)).toBe(1000);
  });
});
