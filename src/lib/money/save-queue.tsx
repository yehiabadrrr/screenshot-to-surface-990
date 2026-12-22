/**
 * Writes for real centers: shown at once, saved in the background, and kept as "not saved yet" with Retry when
 * saving fails. Each job carries the idempotency key(s) of its form submission, so a retry (after a timeout, a
 * reload or going back online) can never record the same payment twice: the database returns the first result.
 *
 * Jobs run one at a time, in order. Unsaved jobs are kept in this browser (localStorage, per center and person)
 * so a reload does not lose them; they are retried when the console opens and when the browser comes back online.
 * The Demo Center and /demo never use the queue: their writes go straight to the in-browser engine.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { LedgerEntry, Mark, Method } from "@/lib/money-engine";
import * as api from "@/lib/api/money";
import { DB_METHOD, DB_STATUS } from "./rows";

export type JobInput =
  | {
      kind: "payment";
      studentCode: string;
      studentUuid: string;
      amount: number;
      method: Method;
      classCode?: string | undefined;
      classUuid?: string | undefined;
      branch: string;
      reference?: string | undefined;
      note?: string | undefined;
    }
  | {
      kind: "correction";
      replacementKey: string;
      /** The entry being corrected, as shown (for the optimistic reversal and replacement). */
      original: LedgerEntry;
      entryUuid: string;
      reason: string;
      amount?: number | undefined;
    }
  | {
      kind: "extra";
      studentCode: string;
      studentUuid: string;
      extraId: string;
      name: string;
      /** Unit price, piastres. */
      price: number;
      quantity: number;
      classCode?: string | undefined;
      branch: string;
    }
  | {
      kind: "package";
      studentCode: string;
      classCode: string;
      enrollmentUuid: string;
      sessions: number;
      price: number;
      branch: string;
    }
  | {
      kind: "marks";
      classCode: string;
      classUuid: string;
      date: string;
      /** student code → mark (undefined clears it); uuids alongside. */
      marks: Record<string, Mark>;
      studentUuids: Record<string, string>;
      onlyUnmarked?: boolean | undefined;
    }
  | {
      kind: "approve";
      classCode: string;
      classUuid: string;
      date: string;
      sessionUuid?: string | undefined;
    }
  | {
      kind: "amend";
      classCode: string;
      classUuid: string;
      date: string;
      sessionUuid: string;
      studentCode: string;
      studentUuid: string;
      from: Mark;
      to: NonNullable<Mark>;
      reason: string;
    }
  /* Teacher pay (step 7). `teacherUuid` is the teacher's id; the name is for the row shown while saving. */
  | {
      kind: "teacherPayout";
      teacherUuid: string;
      teacherName: string;
      payoutKind: "payout" | "advance";
      amount: number;
      method: Method;
      date: string;
      month?: string | undefined;
      reference?: string | undefined;
      reason?: string | undefined;
    }
  | {
      kind: "teacherAdjustment";
      teacherUuid: string;
      teacherName: string;
      adjustmentKind: "bonus" | "deduction";
      month: string;
      amount: number;
      reason: string;
    }
  | {
      kind: "approveStatement";
      teacherUuid: string;
      teacherName: string;
      month: string;
      /** The due amount the approver saw: the database refuses if it moved since. */
      expectedDue: number;
    }
  | {
      kind: "reverseTeacherEntry";
      teacherUuid: string;
      teacherName: string;
      entryUuid: string;
      entryCode: string;
      amount: number;
      reason: string;
    };

/** Pay jobs, for the statement's "saving" rows. */
export type PayJobInput = Extract<
  JobInput,
  { kind: "teacherPayout" | "teacherAdjustment" | "approveStatement" | "reverseTeacherEntry" }
>;

export type Job = {
  key: string;
  input: JobInput;
  state: "saving" | "failed";
  error?: string | undefined;
  /** Who made the change and when, for the optimistic row. */
  by: string;
  at: string;
};

interface Queue {
  jobs: Job[];
  /** `key`: the form submission's idempotency key; enqueuing the same key again returns the first job. */
  enqueue: (input: JobInput, key?: string) => Job;
  retry: (key?: string) => void;
  /** Drops a failed job the person decided not to keep (it was never saved). */
  discard: (key: string) => void;
}

const Ctx = createContext<Queue | null>(null);
const newKey = () => crypto.randomUUID();
export { newKey };

async function run(centerId: string, job: Job) {
  const i = job.input;
  switch (i.kind) {
    case "payment":
      return api.recordPayment({
        data: {
          key: job.key,
          centerId,
          studentId: i.studentUuid,
          amountPiastres: i.amount,
          method: DB_METHOD[i.method],
          classId: i.classUuid,
          reference: i.reference,
          note: i.note,
        },
      });
    case "correction":
      return api.correctEntry({
        data: {
          reversalKey: job.key,
          replacementKey: i.replacementKey,
          entryId: i.entryUuid,
          reason: i.reason,
          amountPiastres: i.amount,
        },
      });
    case "package":
      return api.sellPackage({ data: { key: job.key, enrollmentId: i.enrollmentUuid } });
    case "extra":
      return api.chargeExtra({
        data: {
          key: job.key,
          centerId,
          studentId: i.studentUuid,
          extraId: i.extraId,
          quantity: i.quantity,
        },
      });
    case "marks":
      return api.markAttendance({
        data: {
          centerId,
          classId: i.classUuid,
          date: i.date,
          marks: Object.fromEntries(
            Object.entries(i.marks).map(([code, m]) => [
              i.studentUuids[code]!,
              m ? DB_STATUS[m] : null,
            ]),
          ),
          onlyUnmarked: i.onlyUnmarked,
        },
      });
    case "approve": {
      // Opening the session (no marks) returns its id; approving twice with this key returns the first result.
      const sessionId =
        i.sessionUuid ??
        (await api.markAttendance({
          data: { centerId, classId: i.classUuid, date: i.date, marks: {} },
        }));
      return api.approveSession({ data: { key: job.key, sessionId } });
    }
    case "teacherPayout":
      return api.recordTeacherPayout({
        data: {
          key: job.key,
          centerId,
          teacherId: i.teacherUuid,
          kind: i.payoutKind,
          amountPiastres: i.amount,
          method: DB_METHOD[i.method],
          date: i.date,
          month: i.month,
          reference: i.reference,
          reason: i.reason,
        },
      });
    case "teacherAdjustment":
      return api.recordTeacherAdjustment({
        data: {
          key: job.key,
          centerId,
          teacherId: i.teacherUuid,
          month: i.month,
          kind: i.adjustmentKind,
          amountPiastres: i.amount,
          reason: i.reason,
        },
      });
    case "approveStatement":
      return api.approveStatement({
        data: {
          key: job.key,
          teacherId: i.teacherUuid,
          month: i.month,
          expectedDuePiastres: i.expectedDue,
        },
      });
    case "reverseTeacherEntry":
      return api.reverseEntry({
        data: { key: job.key, entryId: i.entryUuid, reason: i.reason },
      });
    case "amend":
      return api.amendAttendance({
        data: {
          key: job.key,
          sessionId: i.sessionUuid,
          studentId: i.studentUuid,
          status: DB_STATUS[i.to],
          reason: i.reason,
        },
      });
  }
}

/**
 * Failures worth trying again on their own: a lost connection, a sign-in check that failed on the server ("session
 * has expired", e.g. a token refreshed mid-request) and generic database errors. Refusals (no permission, already
 * approved, invalid amount, a key reused for other details) fail at once.
 */
export function isTransient(e: unknown) {
  if (e instanceof TypeError) return true;
  const m = e instanceof Error ? e.message : "";
  return /fetch|network|timeout|session has expired|not signed in|^Could not /i.test(m);
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Sends a job, trying a transient failure up to three more times (after 0.5, 1 and 2 s), refreshing the session
 * first when the server said it had expired. Safe because every write carries its idempotency key.
 */
async function runWithRetries(centerId: string, job: Job, attempts = 4) {
  for (let i = 0; ; i++) {
    try {
      return await run(centerId, job);
    } catch (e) {
      if (i >= attempts - 1 || !isTransient(e)) throw e;
      if (e instanceof Error && /session has expired|not signed in/i.test(e.message))
        await refreshSession();
      await wait(500 * 2 ** i);
    }
  }
}

async function refreshSession() {
  try {
    const { getBrowserSupabase } = await import("@/lib/supabase/client");
    await getBrowserSupabase().auth.refreshSession();
  } catch {
    /* not signed in or no browser client: the retry reports the error */
  }
}

/** Later marks for the same students replace earlier unsaved ones, so a retry never undoes a newer tap. */
function supersede(jobs: Job[], next: JobInput, inflight: string | null): Job[] {
  if (next.kind !== "marks") return jobs;
  return jobs.flatMap((j) => {
    const i = j.input;
    if (j.key === inflight) return [j]; // already on the wire
    if (i.kind !== "marks" || i.classCode !== next.classCode || i.date !== next.date) return [j];
    const marks = Object.fromEntries(
      Object.entries(i.marks).filter(([code]) => !(code in next.marks)),
    );
    return Object.keys(marks).length ? [{ ...j, input: { ...i, marks } }] : [];
  });
}

export function SaveQueueProvider({
  centerId,
  userId,
  by,
  children,
}: {
  centerId: string;
  userId: string;
  by: string;
  children: ReactNode;
}) {
  const qc = useQueryClient();
  const storeKey = `markazly-unsaved:${centerId}:${userId}`;
  const [jobs, setJobs] = useState<Job[]>([]);
  const ref = useRef<Job[]>([]);
  const running = useRef(false);
  const inflight = useRef<string | null>(null);
  const commit = (next: Job[]) => {
    ref.current = next;
    setJobs(next);
    try {
      if (next.length) localStorage.setItem(storeKey, JSON.stringify(next));
      else localStorage.removeItem(storeKey);
    } catch {
      /* storage unavailable: the queue still works for this tab */
    }
  };

  const pump = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    try {
      for (;;) {
        const job = ref.current.find((j) => j.state === "saving");
        if (!job) break;
        inflight.current = job.key;
        try {
          await runWithRetries(centerId, job);
          commit(ref.current.filter((j) => j.key !== job.key));
          await qc.invalidateQueries({ queryKey: ["money", centerId] });
          void qc.invalidateQueries({ queryKey: ["progress", centerId] });
        } catch (e) {
          // Network failures ("Failed to fetch") read as a connection problem; database refusals keep their message.
          const offline =
            e instanceof TypeError || (e instanceof Error && /fetch|network/i.test(e.message));
          const error =
            !offline && e instanceof Error && e.message
              ? e.message
              : "Could not save. Check the connection.";
          commit(
            ref.current.map((j) => (j.key === job.key ? { ...j, state: "failed", error } : j)),
          );
        } finally {
          inflight.current = null;
        }
      }
    } finally {
      running.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [centerId, qc]);

  // Unsaved work from an earlier visit is sent again (same keys, so nothing is recorded twice).
  useEffect(() => {
    let saved: Job[] = [];
    try {
      saved = JSON.parse(localStorage.getItem(storeKey) ?? "[]") as Job[];
    } catch {
      saved = [];
    }
    if (saved.length) {
      commit(saved.map((j) => ({ ...j, state: "saving", error: undefined })));
      void pump();
    }
    const online = () => {
      commit(ref.current.map((j) => ({ ...j, state: "saving", error: undefined })));
      void pump();
    };
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeKey]);

  const enqueue = useCallback<Queue["enqueue"]>(
    (input, key) => {
      const existing = key ? ref.current.find((j) => j.key === key) : undefined;
      if (existing) return existing;
      const job: Job = {
        key: key ?? newKey(),
        input,
        state: "saving",
        by,
        at: new Date().toISOString(),
      };
      commit([...supersede(ref.current, input, inflight.current), job]);
      void pump();
      return job;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [by, pump],
  );
  const retry = useCallback<Queue["retry"]>(
    (key) => {
      commit(
        ref.current.map((j) =>
          !key || j.key === key ? { ...j, state: "saving", error: undefined } : j,
        ),
      );
      void pump();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pump],
  );
  const discard = useCallback<Queue["discard"]>((key) => {
    commit(ref.current.filter((j) => !(j.key === key && j.state === "failed")));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const value = useMemo(() => ({ jobs, enqueue, retry, discard }), [jobs, enqueue, retry, discard]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

const EMPTY: Queue = {
  jobs: [],
  enqueue: () => {
    throw new Error("Saving is not available here");
  },
  retry: () => {},
  discard: () => {},
};

/** The save queue, or an empty one in the Demo Center and /demo (which save in memory). */
export const useSaveQueue = () => useContext(Ctx) ?? EMPTY;
