// @vitest-environment node
/**
 * supabase/tests/09_step7_teacher_pay_cases.test.sql is generated from the shared teacher pay cases, so the database
 * is checked against exactly the cases the engine is (src/lib/teacher-pay-engine.test.ts). This test fails when the
 * file is stale; regenerate with UPDATE_PAY_PGTAP=1. src/test/pgtap.test.ts runs the file.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SUPABASE_DIR } from "./pglite-supabase";
import cases from "./fixtures/teacher-pay-cases";
import { teacherPayPgtap } from "./fixtures/teacher-pay-sql";

const file = path.join(SUPABASE_DIR, "tests", "09_step7_teacher_pay_cases.test.sql");

describe("teacher pay cases (pgTAP file)", () => {
  it("is generated from the shared cases", () => {
    const expected = teacherPayPgtap(cases);
    if (process.env["UPDATE_PAY_PGTAP"] === "1") writeFileSync(file, expected);
    expect(readFileSync(file, "utf8").replace(/\r\n/g, "\n")).toBe(expected);
  });
});
