/** Temporary entry point: the engine tests are written against this module before the code moves into it. */
export * from "./ledger";
export * from "./billing";
export * from "./finance";
export { teacherPayables, billedStudents } from "./use-finance";
export { payableOf } from "./data";
import type { Metrics } from "./ledger";

/** The overview's reconciliation: collections by method add up to gross collections, to the piastre. */
export const collectionsReconcile = (m: Pick<Metrics, "byMethod" | "grossCollections">) =>
  m.byMethod.reduce((s, x) => s + x.amount, 0) === m.grossCollections;
