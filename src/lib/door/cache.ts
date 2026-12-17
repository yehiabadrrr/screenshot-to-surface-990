/**
 * The offline copy of today's door snapshot (owner's change 4): one center at a time, cleared on sign-out and when
 * a device is unpaired or loses its center, and flagged "may be out of date" after a long offline stretch.
 * Browser storage only; every read and write is guarded (private windows, full storage).
 */
import type { DoorSnapshot } from "./model";

const PREFIX = "markazly-door:";
/** After this long without a fresh snapshot, the screen says balances may be out of date. */
export const STALE_AFTER_MS = 2 * 60 * 60 * 1000;

export function saveSnapshot(centerId: string, snap: DoorSnapshot) {
  try {
    clearDoorCaches(centerId);
    localStorage.setItem(PREFIX + centerId, JSON.stringify(snap));
  } catch {
    /* storage full or unavailable: Door Mode still works online */
  }
}

/** Today's cached snapshot for this center, if there is one. */
export function loadSnapshot(centerId: string, today: string): DoorSnapshot | undefined {
  try {
    const raw = localStorage.getItem(PREFIX + centerId);
    if (!raw) return undefined;
    const snap = JSON.parse(raw) as DoorSnapshot;
    return snap.date === today ? snap : undefined;
  } catch {
    return undefined;
  }
}

/** Removes every center's cached roster except `keep` (all of them when omitted). */
export function clearDoorCaches(keep?: string) {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith(PREFIX) && key !== PREFIX + keep) localStorage.removeItem(key);
    }
  } catch {
    /* nothing to clear */
  }
}

export const isStale = (takenAt: string, now = Date.now()) =>
  now - new Date(takenAt).getTime() > STALE_AFTER_MS;
