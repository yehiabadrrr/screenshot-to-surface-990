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
      /** The database refused it (not a connection problem): kept aside until someone retries or removes it. */
      failed?: boolean | undefined;
    }
  | {
      kind: "undo";
      key: string;
      checkIn: string;
      classId: string;
      studentId: string;
      at: string;
      error?: string | undefined;
      failed?: boolean | undefined;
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
 * written). Otherwise, including a check-in that is being sent at this moment (`sendingKey`), the Undo is queued
 * after it, so the reversal follows the payment.
 */
export function undoInOutbox(
  items: OutboxItem[],
  undo: Extract<OutboxItem, { kind: "undo" }>,
  sendingKey: string | null = null,
) {
  const pending = items.find((x) => x.kind === "checkin" && x.key === undo.checkIn);
  if (pending && pending.key !== sendingKey)
    return { items: items.filter((x) => x !== pending), sent: false };
  return { items: enqueue(items, undo), sent: true };
}

/** Sends a refused item again on the next flush. */
export const retryItem = (items: OutboxItem[], key: string) =>
  items.map((x) => (x.key === key ? { ...x, failed: false } : x));

/** Removes a refused item (and an Undo waiting for it): nothing of it reached the database. */
export const discardItem = (items: OutboxItem[], key: string) =>
  items.filter((x) => x.key !== key && !(x.kind === "undo" && x.checkIn === key));

/**
 * Sends items one at a time, in order. A connection failure stops the flush (the item is kept, with its error) so a
 * later Undo is never sent before its check-in. An item the database refuses (`isPermanent`) is set aside as
 * `failed`, kept for someone to retry or remove, and the rest are still sent; set-aside items are skipped.
 * Returns what is left and the results of what was sent.
 */
export async function flushOutbox<R>(
  items: OutboxItem[],
  send: (item: OutboxItem) => Promise<R>,
  isPermanent: (e: unknown) => boolean = () => false,
): Promise<{ left: OutboxItem[]; sent: { item: OutboxItem; result: R }[] }> {
  const sent: { item: OutboxItem; result: R }[] = [];
  const left: OutboxItem[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (item.failed) {
      left.push(item);
      continue;
    }
    try {
      sent.push({ item, result: await send(item) });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      if (isPermanent(e)) {
        left.push({ ...item, error, failed: true });
        continue;
      }
      return { left: [...left, { ...item, error }, ...items.slice(i + 1)], sent };
    }
  }
  return { left, sent };
}
