import { describe, expect, it } from "vitest";
import { isolate, shortDateL } from "./l10n";

describe("shortDateL", () => {
  it("shows a business date as that day, whatever the time zone", () => {
    expect(shortDateL("2026-12-21", "en")).toBe("21 Dec");
  });
  it("shows a timestamp as its Cairo calendar date (00:30 in Cairo is still 20 December in UTC)", () => {
    expect(shortDateL("2026-12-20T22:30:00Z", "en")).toBe("21 Dec");
    expect(shortDateL("2026-12-20T21:59:00+00:00", "en")).toBe("20 Dec");
  });
});

describe("isolate", () => {
  it("wraps text in invisible first-strong isolates", () => {
    expect(isolate("Dr. Hesham")).toBe("\u2068Dr. Hesham\u2069");
  });
});
