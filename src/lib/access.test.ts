import { describe, expect, it } from "vitest";
import { canOpen, canOpenInDemo, homeFor, routeOf, usesPin, CONSOLE_ROUTES } from "./access";

describe("console access by role", () => {
  it("owners open every screen; accountants every screen but members (a teacher's own page is the teacher's)", () => {
    for (const r of CONSOLE_ROUTES) {
      expect(canOpen("owner", r)).toBe(r !== "/me");
      expect(canOpen("accountant", r)).toBe(r !== "/members" && r !== "/me");
    }
  });
  it("teachers land on their own week and statements; only the demo shows that page to anyone else", () => {
    expect(homeFor("teacher")).toBe("/me");
    expect(canOpen("teacher", "/me")).toBe(true);
    for (const role of ["owner", "accountant", "front_desk", "assistant"] as const) {
      expect(canOpen(role, "/me")).toBe(false);
      expect(canOpenInDemo(role, "/me")).toBe(true);
    }
    expect(canOpenInDemo("assistant", "/finance")).toBe(false);
  });
  it("only owners manage members", () => {
    for (const role of ["accountant", "front_desk", "teacher", "assistant"] as const)
      expect(canOpen(role, "/members")).toBe(false);
  });
  it("front desk: students, classes, attendance, messages; no reports, finance or teachers", () => {
    expect(canOpen("front_desk", "/students/S-1001")).toBe(true);
    expect(canOpen("front_desk", "/attendance")).toBe(true);
    for (const r of ["/overview", "/finance", "/teachers", "/reports"])
      expect(canOpen("front_desk", r)).toBe(false);
  });
  it("Door Mode: owner, accountant and front desk; it is the front desk's home", () => {
    for (const role of ["owner", "accountant", "front_desk"] as const)
      expect(canOpen(role, "/door")).toBe(true);
    for (const role of ["teacher", "assistant"] as const)
      expect(canOpen(role, "/door")).toBe(false);
    expect(homeFor("front_desk")).toBe("/door");
  });
  it("teachers: attendance and their classes; assistants: attendance only (no prices)", () => {
    expect(canOpen("teacher", "/classes")).toBe(true);
    expect(canOpen("assistant", "/classes")).toBe(false);
    for (const role of ["teacher", "assistant"] as const) {
      expect(canOpen(role, "/attendance")).toBe(true);
      for (const r of [
        "/overview",
        "/students",
        "/finance",
        "/teachers",
        "/reports",
        "/communications",
      ])
        expect(canOpen(role, r)).toBe(false);
    }
  });
  it("every role's home is a screen it can open", () => {
    for (const role of ["owner", "accountant", "front_desk", "assistant", "teacher"] as const)
      expect(canOpen(role, homeFor(role))).toBe(true);
  });
  it("maps nested paths and rejects unknown ones", () => {
    expect(routeOf("/students/S-1")).toBe("/students");
    expect(routeOf("/studentsx")).toBeNull();
    expect(canOpen("owner", "/nowhere")).toBe(false);
  });
  it("only front-desk roles use a PIN", () => {
    expect(usesPin("front_desk")).toBe(true);
    expect(usesPin("owner")).toBe(true);
    expect(usesPin("teacher")).toBe(false);
    expect(usesPin("assistant")).toBe(false);
  });
});
