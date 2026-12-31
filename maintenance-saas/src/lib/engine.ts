// The tested starter engine (starter/engine/core.js), reused as it was apart from one added field (`people`).
// Only its types live here.
// It has no network code: it runs in the browser on the owner's file, and on the server to check numbers.
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore -- plain JavaScript (CommonJS) from the starter kit
import CoreModule from '../../starter/engine/core.js';

export type Rows = unknown[][];
export interface Sheet {
  name: string;
  rows: Rows;
}
export interface ColumnMap {
  head: number;
  names: string[];
  name: number;
  phone: number;
  date: number;
  area: number;
  next: boolean;
}
export interface Person {
  name: string;
  phone: string;
  date: number;
  area: string;
  due: number;
  days: number;
}
export interface Built {
  total: number;
  /** Everyone with a usable mobile and date, the most overdue first. */
  people: Person[];
  late: Person[];
  soon: number;
  merged: number;
  problems: { line: number; name: string; why: string }[];
}
export interface CoreApi {
  DAY: number;
  text(value: unknown): string;
  parseDate(value: unknown, monthFirst?: boolean): number | null;
  parsePhone(value: unknown): string | null;
  parseText(raw: string): Rows;
  openFile(buffer: ArrayBuffer, name: string, XLSX: unknown): Sheet[];
  guess(rows: Rows): ColumnMap;
  build(rows: Rows, map: ColumnMap, cycleMonths: number, now?: number): Built;
  today(): number;
  addMonths(time: number, months: number): number;
  monthFirst(values: unknown[]): boolean;
}

export const Core = CoreModule as unknown as CoreApi;
/** The starter's placeholder for a missing name. */
export const NO_NAME = 'من غير اسم';
