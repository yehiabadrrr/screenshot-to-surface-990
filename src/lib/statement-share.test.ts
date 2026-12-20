import { describe, expect, it } from "vitest";
import type { StatementView } from "./money/pay-rows";
import { statementLines, statementPrintHtml, statementWhatsAppText } from "./statement-share";

const t = (k: string, v?: Record<string, string | number>) =>
  v ? k.replace(/\{(\w+)\}/g, (m, n: string) => (n in v ? String(v[n]) : m)) : k;

const view: StatementView = {
  teacher: {
    id: "T-1",
    name: "Mona <Saad>",
    phone: null,
    branchId: null,
    active: true,
    leftOn: null,
  },
  centerName: "Nile & Co",
  month: "2026-11-01",
  status: "approved",
  ended: true,
  figures: {
    sessionsHeld: 12,
    presentStudents: 140,
    collections: 1_240_000,
    payKind: "percentage",
    payAmount: null,
    payPercent: 40,
    base: 496_000,
    late: 0,
    bonuses: 10_000,
    deductions: 0,
    due: 506_000,
    advanceDeducted: 100_000,
    payouts: 406_000,
    paid: 506_000,
    remaining: 0,
  },
  sessions: [
    {
      sessionId: "s1",
      date: "2026-11-03",
      classCode: "C-101",
      className: "Math",
      branchName: null,
      present: 12,
      absent: 1,
      excused: 0,
      makeups: 0,
      substitute: false,
      classTeacherName: null,
    },
  ],
  classes: [],
  adjustments: [],
  payouts: [],
  advances: [],
  advancePool: 0,
  late: [],
  drafts: [],
  // 00:30 on 1 December in Cairo.
  approvedAt: "2026-11-30T22:30:00Z",
  approvedByName: "Owner",
  balance: 0,
};

describe("statement share", () => {
  it("lists the formula first, then only the lines that add something, as the database gave them", () => {
    expect(statementLines(view, t, "en")).toEqual([
      ["Pay", "40% × 12,400 = EGP 4,960"],
      ["Bonuses", "+EGP 100"],
      ["Due", "EGP 5,060"],
      ["Advance deducted", "−EGP 1,000"],
      ["Paid out", "−EGP 4,060"],
      ["Remaining", "EGP 0"],
    ]);
  });

  it("builds the WhatsApp text with the teacher, center, status and figures", () => {
    const text = statementWhatsAppText(view, t, "en");
    expect(text.split("\n").slice(0, 4)).toEqual([
      "Statement · \u2068Mona <Saad>\u2069 · November 2026",
      "\u2068Nile & Co\u2069",
      "Status: Approved",
      "12 sessions · 140 present",
    ]);
    expect(text).toContain("Pay: 40% × 12,400 = EGP 4,960");
  });

  it("prints a right-to-left page in Arabic, escapes names, keeps the formula left to right and dates the approval in Cairo", () => {
    const html = statementPrintHtml(view, t, "ar");
    expect(html).toContain('<html lang="ar" dir="rtl">');
    expect(html).toContain("<bdi>Mona &lt;Saad&gt;</bdi>");
    expect(html).toContain("<bdi>Nile &amp; Co</bdi>");
    expect(html).not.toContain("<Saad>");
    expect(html).toContain('<bdi dir="ltr">40% × 12,400 = 4,960 ج.م</bdi>');
    expect(html).toMatch(/Approved by \u2068Owner\u2069 on 1 /);
    expect(statementPrintHtml(view, t, "en")).toContain('dir="ltr"');
  });
});
