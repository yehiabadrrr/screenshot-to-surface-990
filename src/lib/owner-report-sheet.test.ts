import { describe, expect, it } from "vitest";
import { ownerReportSheet } from "./owner-report-sheet";
import type { OwnerReportRow } from "./teacher-pay-engine";
import { xlsxFiles } from "./xlsx";

const row = (
  rowKind: OwnerReportRow["rowKind"],
  name: string | null,
  collected: number,
): OwnerReportRow => ({
  rowKind,
  branchId: name,
  branchName: name,
  billed: 100000,
  discounts: 0,
  collected,
  unassigned: 2550,
  outstanding: 5000,
  prepaid: 0,
  owingStudents: 3,
  teacherDues: 40000,
  payouts: 10000,
  net: collected - 40000,
});

describe("owner report sheet", () => {
  it("has the branches, the total in bold, pounds with piastres and the unassigned collections", () => {
    const t = (k: string) => k;
    const s = ownerReportSheet(
      [row("branch", "Main", 90000), row("total", null, 90000)],
      "2026-11-01",
      "Center",
      t,
      "en",
    );
    expect(s.rtl).toBe(false);
    const header = s.rows[3]!;
    expect(header).toContainEqual({ text: "Unassigned collections", bold: true });
    expect(s.rows[4]![0]).toBe("Main");
    expect(s.rows[4]).toContainEqual({ number: 25.5, money: true, bold: false });
    expect(s.rows[5]![0]).toEqual({ text: "Total", bold: true });
    expect(s.rows[5]).toContainEqual({ number: 500, money: true, bold: true });
    expect(xlsxFiles(s)["xl/worksheets/sheet1.xml"]).toContain("<v>3</v>");
    expect(ownerReportSheet([], "2026-11-01", "C", t, "ar").rtl).toBe(true);
  });
});
