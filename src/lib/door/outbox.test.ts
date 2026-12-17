import { beforeEach, describe, expect, it } from "vitest";
import {
  discardItem,
  enqueue,
  flushOutbox,
  retryItem,
  loadOutbox,
  saveOutbox,
  undoInOutbox,
  type OutboxItem,
} from "./outbox";
import { clearDoorCaches, isStale, loadSnapshot, saveSnapshot, STALE_AFTER_MS } from "./cache";
import type { DoorSnapshot } from "./model";

const checkin = (key: string): OutboxItem => ({
  kind: "checkin",
  key,
  classId: "c",
  studentId: "s",
  at: "",
  input: {
    key,
    centerId: "00000000-0000-4000-8000-000000000001",
    classId: "00000000-0000-4000-8000-000000000002",
    date: "2026-12-17",
    studentId: "00000000-0000-4000-8000-000000000003",
    enrollmentId: null,
    amountPiastres: 10000,
    method: "cash",
    reference: null,
    additional: false,
  },
});

beforeEach(() => localStorage.clear());

describe("door outbox", () => {
  const undo = (key: string, checkIn: string): OutboxItem => ({
    kind: "undo",
    key,
    checkIn,
    classId: "c",
    studentId: "s",
    at: "",
  });
  it("an Undo of a check-in being sent right now is queued after it, never dropped", () => {
    const u = undo("u1", "k1") as Extract<OutboxItem, { kind: "undo" }>;
    const r = undoInOutbox([checkin("k1")], u, "k1");
    expect(r.sent).toBe(true);
    expect(r.items.map((x) => x.key)).toEqual(["k1", "u1"]);
  });
  it("an item the database refuses is set aside and the rest still sync", async () => {
    const sent: string[] = [];
    const send = async (i: OutboxItem) => {
      if (i.key === "k1") throw new Error("Enrollment not found");
      sent.push(i.key);
      return i.key;
    };
    const r = await flushOutbox([checkin("k1"), checkin("k2")], send, () => true);
    expect(sent).toEqual(["k2"]);
    expect(r.left).toEqual([{ ...checkin("k1"), error: "Enrollment not found", failed: true }]);
    // Set aside: skipped by later flushes until retried.
    const again = await flushOutbox(r.left, send, () => true);
    expect(again.sent).toEqual([]);
    expect(retryItem(r.left, "k1")[0]!.failed).toBe(false);
    expect(discardItem([...r.left, undo("u1", "k1")], "k1")).toEqual([]);
  });
  it("a connection failure still stops the flush, in order", async () => {
    const send = async (i: OutboxItem) => {
      if (i.key === "k1") throw new TypeError("Failed to fetch");
      return i.key;
    };
    const r = await flushOutbox([checkin("k1"), checkin("k2")], send, () => false);
    expect(r.sent).toEqual([]);
    expect(r.left.map((x) => x.key)).toEqual(["k1", "k2"]);
  });
  it("adds each key once", () => {
    const a = enqueue([], checkin("k1"));
    expect(enqueue(a, checkin("k1"))).toHaveLength(1);
  });
  it("an Undo of a check-in that never left drops it and sends nothing", () => {
    const r = undoInOutbox([checkin("k1")], {
      kind: "undo",
      key: "u1",
      checkIn: "k1",
      classId: "c",
      studentId: "s",
      at: "",
    });
    expect(r).toEqual({ items: [], sent: false });
  });
  it("replaying the same queue twice sends the same keys: the database writes them once", async () => {
    const seen = new Map<string, number>();
    const send = async (i: OutboxItem) => {
      seen.set(i.key, (seen.get(i.key) ?? 0) + 1);
      return i.key;
    };
    const items = [checkin("k1"), checkin("k2")];
    await flushOutbox(items, send);
    await flushOutbox(items, send);
    expect([...seen.keys()]).toEqual(["k1", "k2"]);
  });
  it("stops at the first failure and keeps the rest in order", async () => {
    let n = 0;
    const r = await flushOutbox([checkin("k1"), checkin("k2"), checkin("k3")], async (i) => {
      if (++n === 2) throw new Error("Failed to fetch");
      return i.key;
    });
    expect(r.sent.map((s) => s.result)).toEqual(["k1"]);
    expect(r.left.map((i) => i.key)).toEqual(["k2", "k3"]);
    expect(r.left[0]?.error).toBe("Failed to fetch");
  });
  it("survives a reload, per center and person", () => {
    saveOutbox("c1", "p1", [checkin("k1")]);
    expect(loadOutbox("c1", "p1").map((i) => i.key)).toEqual(["k1"]);
    expect(loadOutbox("c1", "p2")).toEqual([]);
    saveOutbox("c1", "p1", []);
    expect(localStorage.length).toBe(0);
  });
});

describe("door snapshot cache", () => {
  const snap = { date: "2026-12-17", taken_at: new Date().toISOString() } as DoorSnapshot;
  it("keeps one center and only today's copy", () => {
    saveSnapshot("c1", snap);
    saveSnapshot("c2", snap);
    expect(loadSnapshot("c1", "2026-12-17")).toBeUndefined();
    expect(loadSnapshot("c2", "2026-12-17")).toBeDefined();
    expect(loadSnapshot("c2", "2026-12-18")).toBeUndefined();
  });
  it("is cleared on sign-out (and device unpair)", () => {
    saveSnapshot("c2", snap);
    clearDoorCaches();
    expect(loadSnapshot("c2", "2026-12-17")).toBeUndefined();
  });
  it("is out of date after a long offline stretch", () => {
    const now = Date.now();
    expect(isStale(new Date(now - STALE_AFTER_MS - 1).toISOString(), now)).toBe(true);
    expect(isStale(new Date(now - 60_000).toISOString(), now)).toBe(false);
  });
});
