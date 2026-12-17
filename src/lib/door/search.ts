/**
 * Door Mode search, in the browser over the cached roster (fast, and it works offline). One box accepts:
 *  - a student code, scanned or typed: "S-1234", "s1234", "1234", "س-١٢٣٤";
 *  - the last 3–4 digits of the student's or the parent's phone;
 *  - a few letters of the name, any word order, ignoring Arabic spelling variants (أ/إ/آ → ا, ة → ه, ى → ي) and
 *    diacritics, with Arabic-Indic digits accepted everywhere.
 * Results are ranked: exact code, then phone ending, then name (more whole-word prefixes first).
 */
import { foldDigits } from "@/lib/phone";

export type DoorStudent = {
  id: string;
  code: string;
  name: string;
  phone: string;
  parentPhone?: string | null | undefined;
};

const DIACRITICS = /[ً-ٰٟـ]/g; // harakat, superscript alif, tatweel

/** Folds Arabic spelling variants and digits so that what people type matches what was entered. */
export function foldArabic(s: string): string {
  return foldDigits(s ?? "")
    .replace(DIACRITICS, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .toLowerCase();
}

type Entry = { s: DoorStudent; codeNo: string; words: string[]; name: string; phones: string[] };
export type SearchIndex = Entry[];

export function buildIndex(students: DoorStudent[]): SearchIndex {
  return students.map((s) => {
    const name = foldArabic(s.name).replace(/\s+/g, " ").trim();
    return {
      s,
      codeNo: s.code.replace(/\D/g, ""),
      name,
      words: name.split(" ").filter(Boolean),
      phones: [s.phone, s.parentPhone ?? ""]
        .map((p) => foldDigits(p).replace(/\D/g, ""))
        .filter(Boolean),
    };
  });
}

/** "S-1234", "s1234", "س-١٢٣٤" or plain digits → the digits; otherwise null. */
function codeDigits(q: string): string | null {
  const m = /^(?:s|س)?\s*-?\s*(\d+)$/.exec(q);
  return m ? m[1]! : null;
}

export function searchStudents(index: SearchIndex, query: string, limit = 8): DoorStudent[] {
  const q = foldArabic(query).trim();
  if (!q) return [];
  const scored: { s: DoorStudent; score: number }[] = [];
  const digits = codeDigits(q);
  if (digits !== null) {
    for (const e of index) {
      let score = 0;
      if (e.codeNo === digits) score = 1000;
      else if (digits.length >= 3 && e.phones.some((p) => p.endsWith(digits))) score = 500;
      else if (digits.length >= 2 && e.codeNo.startsWith(digits)) score = 100;
      if (score) scored.push({ s: e.s, score });
    }
  } else {
    const tokens = q.split(/\s+/).filter(Boolean);
    for (const e of index) {
      let score = 0;
      let all = true;
      for (const t of tokens) {
        const wi = e.words.findIndex((w) => w.startsWith(t));
        if (wi >= 0) score += 20 - Math.min(wi, 10) + (e.words[wi] === t ? 5 : 0);
        else if (t.length >= 2 && e.name.includes(t)) score += 5;
        else {
          all = false;
          break;
        }
      }
      if (all) scored.push({ s: e.s, score });
    }
  }
  return scored
    .sort((a, b) => b.score - a.score || a.s.name.localeCompare(b.s.name, "ar"))
    .slice(0, limit)
    .map((x) => x.s);
}
