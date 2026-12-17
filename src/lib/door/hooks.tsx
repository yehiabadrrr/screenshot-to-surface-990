/**
 * Door Mode's state and writes. Real centers: one door_snapshot (cached for offline), patched in place by every
 * check-in, with writes sent at once when online and kept in the door outbox otherwise (src/lib/door/outbox.ts).
 * The Demo Center and /demo: the same model built from the in-browser ledger, writes applied at once.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCenter } from "@/lib/center-context";
import { useDevice } from "@/components/app/device-gate";
import { useLedger } from "@/lib/ledger-store";
import { cairoToday } from "@/lib/business-date";
import { balancesAsOf, packageRemaining, type Method } from "@/lib/money-engine";
import { classWeekdays, weekdayOf } from "@/lib/schedule";
import {
  doorCheckIn,
  doorUndo,
  getDoorSnapshot,
  quickEnroll as quickEnrollFn,
  type DoorCheckInInput,
  type QuickEnrollInput,
} from "@/lib/api/door";
import { isTransient } from "@/lib/money/save-queue";
import { buildIndex } from "./search";
import { applyCheckIn, applyUndo, buildDoorModel, type DoorModel, type DoorPayment } from "./model";
import { isStale, loadSnapshot, saveSnapshot } from "./cache";
import {
  discardItem,
  enqueue,
  flushOutbox,
  loadOutbox,
  retryItem,
  saveOutbox,
  undoInOutbox,
  type OutboxItem,
} from "./outbox";

export type DoorMethod = "cash" | "instapay" | "wallet";
export type CheckInArgs = {
  classId: string;
  studentId: string;
  amount: number;
  method: DoorMethod;
  reference: string | null;
  additional: boolean;
  makeupEnrollmentId: string | null;
  /** The make-up's own class (the payment is credited to it). */
  makeupClassId: string | null;
};
/** What a check-in did, for the card, the receipt and the 10-second Undo. */
export type CheckInOutcome = {
  key: string;
  classId: string;
  studentId: string;
  payment: DoorPayment | null;
  /** Another device collected first (online): this check-in recorded no payment. */
  already: DoorPayment | null;
  /** Not in the database yet: in this browser's outbox. */
  queued: boolean;
  /** This check-in made the attendance mark (Undo removes it). */
  madeMark: boolean;
};

/** Cairo wall-clock minutes since midnight (sessions are scheduled in Cairo time). */
export function cairoMinutesNow(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Cairo",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const v = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return v("hour") * 60 + v("minute");
}

const newKey = () => crypto.randomUUID();
const ONLINE_TIMEOUT_MS = 8000;
const withTimeout = <T,>(p: Promise<T>) =>
  Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new TypeError("timeout")), ONLINE_TIMEOUT_MS),
    ),
  ]);
const isOnline = () => (typeof navigator === "undefined" ? true : navigator.onLine);

export type DoorState = ReturnType<typeof useRemoteDoor> | ReturnType<typeof useLocalDoor>;

/* ------------------------------------------------------------------ real centers */

/** Real centers. (The page picks this or useLocalDoor by component, so hooks never change order.) */
export function useRemoteDoor() {
  const { center, user: account } = useCenter();
  // On a shared front-desk device the outbox belongs to the person switched in: their queued payments are sent
  // (and land in their shift) only while they are the one switched in.
  const device = useDevice();
  const user = device ? { id: device.person.user_id, name: device.person.name } : account;
  const qc = useQueryClient();
  const today = cairoToday();
  const cached = useMemo(() => loadSnapshot(center.id, today), [center.id, today]);
  const query = useQuery({
    queryKey: ["door", center.id, today],
    queryFn: () => getDoorSnapshot({ data: { centerId: center.id, date: today } }),
    ...(cached ? { initialData: cached, initialDataUpdatedAt: 0 } : {}),
    staleTime: 30_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });
  const [outbox, setOutbox] = useState<OutboxItem[]>(() => loadOutbox(center.id, user.id));
  const outboxRef = useRef(outbox);
  outboxRef.current = outbox;
  const [online, setOnline] = useState(isOnline);
  const [model, setModel] = useState<DoorModel | undefined>();
  const modelRef = useRef(model);
  modelRef.current = model;

  const commitOutbox = useCallback(
    (items: OutboxItem[]) => {
      outboxRef.current = items;
      setOutbox(items);
      saveOutbox(center.id, user.id, items);
    },
    [center.id, user.id],
  );
  const patch = useCallback((f: (m: DoorModel) => DoorModel) => {
    setModel((m) => (m ? f(m) : m));
  }, []);

  // A new snapshot replaces the model; check-ins still in the outbox are laid over it again.
  useEffect(() => {
    if (!query.data) return;
    if (query.data !== cached) saveSnapshot(center.id, query.data);
    let m = buildDoorModel(query.data);
    for (const item of outboxRef.current)
      if (item.kind === "checkin")
        m = applyCheckIn(m, item.classId, item.studentId, optimisticPayment(item.input, user.name));
    setModel(m);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.data]);

  const send = useCallback(
    async (item: OutboxItem) =>
      item.kind === "checkin"
        ? // Waited in the outbox: the cash was taken, so the database keeps it even if another device collected.
          withTimeout(doorCheckIn({ data: { ...item.input, offline: true } }))
        : withTimeout(doorUndo({ data: { key: item.key, checkIn: item.checkIn } })),
    [],
  );
  const flushing = useRef(false);
  // The item being sent at this moment: an Undo of it is queued after it instead of dropping it.
  const sendingKey = useRef<string | null>(null);
  const flushAgain = useRef(false);
  const flushRef = useRef<() => Promise<void>>(async () => undefined);
  const flush = useCallback(async () => {
    if (flushing.current || !outboxRef.current.some((x) => !x.failed) || !isOnline()) return;
    flushing.current = true;
    try {
      const { left, sent } = await flushOutbox(
        outboxRef.current,
        async (item) => {
          // Undone (dropped from the queue) after this flush started: never sent.
          if (!outboxRef.current.some((x) => x.key === item.key)) return null;
          sendingKey.current = item.key;
          try {
            return await send(item);
          } finally {
            sendingKey.current = null;
          }
        },
        (e) => !isTransient(e),
      );
      // The queue as it is now: items removed meanwhile stay removed, items added meanwhile stay after the rest.
      const sentKeys = new Set(sent.map((s) => s.item.key));
      const now = outboxRef.current;
      commitOutbox([
        ...left.filter((l) => now.some((x) => x.key === l.key)),
        ...now.filter((x) => !sentKeys.has(x.key) && !left.some((l) => l.key === x.key)),
      ]);
      for (const { item, result } of sent)
        if (
          item.kind === "checkin" &&
          result &&
          "payment" in result &&
          result.payment &&
          !outboxRef.current.some((x) => x.kind === "undo" && x.checkIn === item.key)
        )
          patch((m) => applyCheckIn(m, item.classId, item.studentId, result.payment));
      if (sent.length) void qc.invalidateQueries({ queryKey: ["door", center.id] });
    } finally {
      flushing.current = false;
      if (flushAgain.current) {
        flushAgain.current = false;
        setTimeout(() => void flushRef.current(), 0);
      }
    }
  }, [send, commitOutbox, patch, qc, center.id]);
  flushRef.current = flush;

  useEffect(() => {
    const up = () => {
      setOnline(true);
      void flush();
    };
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    const timer = setInterval(() => void flush(), 15_000);
    void flush();
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
      clearInterval(timer);
    };
  }, [flush]);

  const checkIn = useCallback(
    async (a: CheckInArgs): Promise<CheckInOutcome> => {
      const key = newKey();
      const input: Omit<DoorCheckInInput, "offline"> = {
        key,
        centerId: center.id,
        classId: a.classId,
        date: today,
        studentId: a.studentId,
        enrollmentId: a.makeupEnrollmentId,
        amountPiastres: a.amount,
        method: a.method,
        reference: a.reference,
        additional: a.additional,
      };
      const madeMark = modelRef.current?.marks.get(`${a.classId}|${a.studentId}`) === undefined;
      const queue = (): CheckInOutcome => {
        commitOutbox(
          enqueue(outboxRef.current, {
            kind: "checkin",
            key,
            input,
            classId: a.classId,
            studentId: a.studentId,
            at: new Date().toISOString(),
          }),
        );
        const payment = optimisticPayment(input, user.name);
        patch((m) => applyCheckIn(m, a.classId, a.studentId, payment));
        return {
          key,
          classId: a.classId,
          studentId: a.studentId,
          payment,
          already: null,
          queued: true,
          madeMark,
        };
      };
      if (!isOnline()) return queue();
      try {
        const res = await withTimeout(doorCheckIn({ data: { ...input, offline: false } }));
        patch((m) => applyCheckIn(m, a.classId, a.studentId, res.payment ?? res.already));
        return {
          key,
          classId: a.classId,
          studentId: a.studentId,
          payment: res.payment,
          // Only a collection can be "already collected"; a plain check-in just sees the earlier payment.
          already: res.payment || !a.amount ? null : res.already,
          queued: false,
          madeMark: Boolean(res.created),
        };
      } catch (e) {
        if (isTransient(e)) return queue();
        throw e;
      }
    },
    [center.id, today, user.name, commitOutbox, patch],
  );

  const undo = useCallback(
    async (o: CheckInOutcome) => {
      patch((m) => applyUndo(m, o.classId, o.studentId, o.payment?.id ?? null, o.madeMark));
      const item = {
        kind: "undo" as const,
        key: newKey(),
        checkIn: o.key,
        classId: o.classId,
        studentId: o.studentId,
        at: new Date().toISOString(),
      };
      const inFlight = sendingKey.current === o.key;
      const r = undoInOutbox(outboxRef.current, item, sendingKey.current);
      if (!r.sent) return commitOutbox(r.items); // never left this browser: nothing to reverse
      if (inFlight) {
        // Being sent right now: the reversal goes right after it, from the queue.
        commitOutbox(r.items);
        flushAgain.current = true;
        return;
      }
      if (isOnline())
        try {
          await withTimeout(doorUndo({ data: { key: item.key, checkIn: o.key } }));
          return;
        } catch (e) {
          if (!isTransient(e)) throw e;
        }
      commitOutbox(r.items);
    },
    [patch, commitOutbox],
  );

  const quickEnroll = useCallback(
    // The form makes its keys once, so tapping Save again after a slow or lost answer replays the first save.
    async (input: Omit<QuickEnrollInput, "centerId">) => {
      if (!isOnline()) throw new Error("No connection. Add the student later.");
      const res = await quickEnrollFn({ data: { ...input, centerId: center.id } });
      await qc.invalidateQueries({ queryKey: ["door", center.id] });
      return res;
    },
    [center.id, qc],
  );

  return {
    local: false,
    today,
    model,
    loading: !model && query.isPending,
    error: !model && query.error ? query.error : null,
    stale: model ? isStale(model.takenAt) : false,
    online,
    outbox,
    checkIn,
    undo,
    quickEnroll,
    /** Sends a refused queue item again. */
    retry: (key: string) => {
      commitOutbox(retryItem(outboxRef.current, key));
      void flush();
    },
    /** Removes a refused queue item: it never reached the database. */
    discard: (key: string) => {
      const item = outboxRef.current.find((x) => x.key === key);
      commitOutbox(discardItem(outboxRef.current, key));
      if (item?.kind === "checkin")
        patch((m) => applyUndo(m, item.classId, item.studentId, item.key, false));
    },
    refresh: () => void query.refetch(),
  };
}

function optimisticPayment(
  input: Omit<DoorCheckInInput, "offline">,
  by: string,
): DoorPayment | null {
  if (!input.amountPiastres) return null;
  return {
    id: input.key,
    entry_code: "",
    receipt_no: null,
    amount_piastres: input.amountPiastres,
    method: input.method,
    reference: input.reference,
    by,
    at: new Date().toISOString(),
    possible_duplicate_of: null,
  };
}

/* ------------------------------------------------------------------ Demo Center and /demo */

const METHOD_NAME: Record<DoorMethod, Method> = {
  cash: "Cash",
  instapay: "InstaPay",
  wallet: "Wallet",
};
/** "4:30 PM" → "16:30". */
const time24 = (t: string) => {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(t.trim());
  if (!m) return "00:00";
  const h = (Number(m[1]) % 12) + (m[3]!.toUpperCase() === "PM" ? 12 : 0);
  return `${String(h).padStart(2, "0")}:${m[2]}`;
};

/** The Demo Center and /demo: the in-browser ledger. */
export function useLocalDoor() {
  const L = useLedger();
  const today = cairoToday();
  const [extra, setExtra] = useState<{ paid: Map<string, DoorPayment[]>; receipt: number }>(() => ({
    paid: new Map(),
    receipt: 1,
  }));
  const model = useMemo<DoorModel>(() => {
    const weekday = weekdayOf(today);
    const students = L.students.map((s) => ({
      id: s.id,
      code: s.id,
      name: s.name,
      phone: s.phone,
      parentPhone: s.guardianPhone || null,
      grade: s.grade,
      status: s.status,
      branchId: s.branch,
    }));
    const enrollments = new Map<string, { id: string; classId: string; rule: null }[]>();
    const roster = new Map<string, Set<string>>();
    const packages = new Map<string, number>();
    for (const s of L.students)
      if (s.status !== "Inactive")
        for (const c of s.classIds) {
          enrollments.set(s.id, [
            ...(enrollments.get(s.id) ?? []),
            { id: `${s.id}|${c}`, classId: c, rule: null },
          ]);
          roster.set(c, (roster.get(c) ?? new Set()).add(s.id));
          if (L.ruleFor(s.id, c).rule.kind === "package")
            packages.set(`${c}|${s.id}`, packageRemaining(L.entries, s.id, c));
        }
    const marks = new Map<string, string>();
    for (const sess of Object.values(L.sessions))
      if (sess.date === today)
        for (const [sid, mark] of Object.entries(sess.marks))
          if (mark) marks.set(`${sess.classId}|${sid}`, mark.toLowerCase());
    return {
      date: today,
      takenAt: new Date().toISOString(),
      students,
      studentById: new Map(students.map((x) => [x.id, x])),
      index: buildIndex(students),
      classes: new Map(
        L.classes.map((c) => [
          c.id,
          { id: c.id, code: c.id, name: c.name, branchId: c.branch, rule: L.classRule(c.id) },
        ]),
      ),
      sessions: L.classes
        .filter((c) => classWeekdays(c.days).includes(weekday))
        .map((c) => ({
          id: c.id,
          classId: c.id,
          classCode: c.id,
          branch: c.branch,
          start: time24(c.time),
          minutes: 90,
        })),
      enrollments: new Map(
        [...enrollments].map(([sid, list]) => [
          sid,
          list.map((e) => ({ ...e, rule: L.ruleFor(sid, e.classId).rule })),
        ]),
      ),
      roster,
      balances: balancesAsOf(L.entries, today),
      packages,
      marks,
      paid: extra.paid,
    };
  }, [L, today, extra.paid]);

  const checkIn = useCallback(
    async (a: CheckInArgs): Promise<CheckInOutcome> => {
      const k = `${a.classId}|${a.studentId}`;
      const madeMark = !model.marks.has(k);
      L.setMarks(a.classId, today, { [a.studentId]: "Present" });
      let payment: DoorPayment | null = null;
      if (a.amount > 0) {
        const e = L.recordPayment({
          studentId: a.studentId,
          classId: a.makeupEnrollmentId ? (a.makeupClassId ?? undefined) : a.classId,
          branch: L.classById(a.classId)?.branch ?? "",
          date: today,
          amount: a.amount,
          method: METHOD_NAME[a.method],
          reference: a.reference ?? undefined,
          note: "Door",
        });
        payment = {
          id: e.id,
          entry_code: e.id,
          receipt_no: extra.receipt,
          amount_piastres: a.amount,
          method: a.method,
          reference: a.reference,
          by: L.currentUser.name,
          at: e.enteredAt,
          possible_duplicate_of: null,
        };
        setExtra((x) => {
          const paid = new Map(x.paid);
          paid.set(k, [...(paid.get(k) ?? []), payment!]);
          return { paid, receipt: x.receipt + 1 };
        });
      }
      return {
        key: payment?.id ?? newKey(),
        classId: a.classId,
        studentId: a.studentId,
        payment,
        already: null,
        queued: false,
        madeMark,
      };
    },
    [L, today, model.marks, extra.receipt],
  );

  const undo = useCallback(
    async (o: CheckInOutcome) => {
      if (o.payment) {
        L.correct(o.payment.id, { reason: "Undo at the door" });
        setExtra((x) => {
          const paid = new Map(x.paid);
          const k = `${o.classId}|${o.studentId}`;
          paid.set(
            k,
            (paid.get(k) ?? []).filter((p) => p.id !== o.payment!.id),
          );
          return { ...x, paid };
        });
      }
      if (o.madeMark) L.setMarks(o.classId, today, { [o.studentId]: undefined });
    },
    [L, today],
  );

  return {
    local: true,
    today,
    model,
    loading: false,
    error: null,
    stale: false,
    online: true,
    outbox: [] as OutboxItem[],
    checkIn,
    undo,
    quickEnroll: async (): Promise<{
      student_id: string;
      student_code: string;
      replayed: boolean;
    }> => {
      throw new Error("The demo center doesn't save new students. Try it in your own center.");
    },
    retry: (_key: string) => undefined,
    discard: (_key: string) => undefined,
    refresh: () => undefined,
  };
}
