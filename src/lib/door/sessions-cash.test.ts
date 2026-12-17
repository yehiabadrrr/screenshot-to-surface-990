import { describe, expect, it } from "vitest";
import { sessionsNow, type TodaySession } from "@/lib/schedule";
import { cashDifference, countedPiastres, DENOMINATIONS } from "./cash";

const s = (id: string, start: string, minutes = 90, branch = "Main"): TodaySession => ({
  id,
  classCode: id,
  branch,
  start,
  minutes,
});
const at = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return h * 60 + m;
};

describe("sessionsNow", () => {
  const today = [
    s("A", "16:00"),
    s("B", "16:30"),
    s("C", "18:00"),
    s("D", "16:00", 90, "Nasr City"),
  ];
  it("opens on the session starting now: from 30 minutes before the start to its end", () => {
    expect(sessionsNow(today, at("15:29"), "Main").current).toEqual([]);
    expect(sessionsNow(today, at("15:30"), "Main").current.map((x) => x.id)).toEqual(["A"]);
    expect(sessionsNow(today, at("17:29"), "Main").current.map((x) => x.id)).toEqual(["A", "B"]);
    expect(sessionsNow(today, at("17:30"), "Main").current.map((x) => x.id)).toEqual(["B", "C"]);
  });
  it("keeps to the branch, or every branch for all", () => {
    expect(sessionsNow(today, at("16:05"), "Nasr City").current.map((x) => x.id)).toEqual(["D"]);
    expect(sessionsNow(today, at("16:05"), "all").current.map((x) => x.id)).toEqual([
      "A",
      "D",
      "B",
    ]);
  });
  it("offers the next session today when none is running", () => {
    expect(sessionsNow(today, at("12:00"), "Main")).toMatchObject({
      current: [],
      next: { id: "A" },
    });
    expect(sessionsNow(today, at("20:00"), "Main")).toMatchObject({ current: [], next: undefined });
  });
});

describe("cash count", () => {
  it("counts notes of 200 / 100 / 50 / 20 / 10 / 5 into piastres", () => {
    expect(DENOMINATIONS).toEqual([200, 100, 50, 20, 10, 5]);
    expect(countedPiastres({ 200: 3, 100: 2, 50: 1, 20: 0, 10: 4, 5: 1 })).toBe(
      (600 + 200 + 50 + 40 + 5) * 100,
    );
    expect(countedPiastres({})).toBe(0);
  });
  it("ignores negative or fractional counts", () => {
    expect(countedPiastres({ 100: -2, 50: 1.5 })).toBe(0);
  });
  it("reports the difference against expected", () => {
    expect(cashDifference(100000, 95000)).toBe(-5000);
    expect(cashDifference(100000, 100000)).toBe(0);
  });
});
