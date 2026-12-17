/**
 * Door Mode's outbox: check-ins and Undos that have not reached the database yet, kept in this browser per center
 * and person until they do. Every item carries the client-generated key the database uses for idempotency, so
 * sending an item twice (a retry, a reload, the queue replayed after reconnecting) writes it once.
 *
 * A check-in that waited here was physically collected while the database could not confirm it, so it is sent with
 * `offline: true`: if another device collected from the same student meanwhile, the database keeps both payments and
 * flags this one as a possible duplicate for the owner (owner's change 1). Pure state functions plus storage.
 */
import type { DoorCheckInInput } from "@/lib/api/door";

export type OutboxItem =
  | {
      kind: "checkin";
      key: string;
      input: Omit<DoorCheckInInput, "offline">;
      classId: string;
      studentId: string;
      at: string;
      error?: string | undefined;
    }
  | {
      kind: "undo";
      key: string;
      checkIn: string;
      classId: string;
      studentId: string;
      at: string;
      error?: string | undefined;
    };

const storeKey = (centerId: string, personId: string) =>
  `markazly-door-outbox:${centerId}:${personId}`;

export function loadOutbox(centerId: string, personId: string): OutboxItem[] {
  try {
    const raw = localStorage.getItem(storeKey(centerId, personId));
    return raw ? (JSON.parse(raw) as OutboxItem[]) : [];
  } catch {
    return [];
  }
}

export function saveOutbox(centerId: string, personId: string, items: OutboxItem[]) {
  try {
    if (items.length) localStorage.setItem(storeKey(centerId, personId), JSON.stringify(items));
    else localStorage.removeItem(storeKey(centerId, personId));
  } catch {
    /* kept in memory for this visit */
  }
}

/** Adds an item once (same key: the first stays). */
export const enqueue = (items: OutboxItem[], item: OutboxItem) =>
  items.some((x) => x.key === item.key) ? items : [...items, item];

/**
 * Undo of a check-in that never left this browser: the check-in is dropped and nothing is sent (nothing was
 * written). Otherwise the Undo is queued after it.
 */
export function undoInOutbox(items: OutboxItem[], undo: Extract<OutboxItem, { kind: "undo" }>) {
  const pending = items.find((x) => x.kind === "checkin" && x.key === undo.checkIn);
  if (pending) return { items: items.filter((x) => x !== pending), sent: false };
  return { items: enqueue(items, undo), sent: true };
}

/**
 * Sends items one at a time, in order. Stops at the first failure (kept, with its error) so a later Undo is never
 * sent before its check-in. Returns what is left and the results of what was sent.
 */
export async function flushOutbox<R>(
  items: OutboxItem[],
  send: (item: OutboxItem) => Promise<R>,
): Promise<{ left: OutboxItem[]; sent: { item: OutboxItem; result: R }[] }> {
  const sent: { item: OutboxItem; result: R }[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    try {
      sent.push({ item, result: await send(item) });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      return { left: [{ ...item, error }, ...items.slice(i + 1)], sent };
    }
  }
  return { left: [], sent };
}
