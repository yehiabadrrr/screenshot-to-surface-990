// @vitest-environment node
/**
 * supabase/seed.sql is generated from the demo data and must load on top of every migration. Its balances must
 * equal the app's money engine (src/lib/money-engine.ts) for every Demo Center student.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { balancesAsOf, reversedIds } from "@/lib/money-engine";
import { classes, students, teachers } from "@/lib/data";
import { DEMO_CENTER_ID } from "@/lib/demo-seed";
import { SUPABASE_DIR, supabaseLikeDb } from "./pglite-supabase";
import { buildDemoDatabaseSeedSql, seededEntries } from "./demo-db-seed";

const file = path.join(SUPABASE_DIR, "seed.sql");
type Totals = {
  invoiced: number;
  discounts: number;
  paid: number;
  refunded: number;
  balance: number;
};
let db: PGlite;

beforeAll(async () => {
  db = await supabaseLikeDb();
}, 60_000);
afterAll(async () => {
  await db?.close();
});

describe("Demo Center seed (supabase/seed.sql)", () => {
  it("matches the demo data", () => {
    const expected = buildDemoDatabaseSeedSql();
    if (process.env["UPDATE_DEMO_SEED"] === "1") writeFileSync(file, expected);
    expect(readFileSync(file, "utf8").replace(/\r\n/g, "\n")).toBe(expected);
  });

  it("loads on top of every migration, twice without changes", async () => {
    const sql = readFileSync(file, "utf8");
    await db.exec(sql);
    const count = async () =>
      (
        await db.query<{ n: number }>(
          "select count(*)::int as n from public.ledger_entries where center_id = $1",
          [DEMO_CENTER_ID],
        )
      ).rows[0]!.n;
    const first = await count();
    await db.exec(sql);
    expect(await count()).toBe(first);
    expect(first).toBe(seededEntries.length);
  }, 60_000);

  it("creates the sample catalog", async () => {
    const one = async (q: string) =>
      (await db.query<{ n: number }>(q, [DEMO_CENTER_ID])).rows[0]!.n;
    expect(await one("select count(*)::int as n from public.teachers where center_id = $1")).toBe(
      teachers.length,
    );
    expect(await one("select count(*)::int as n from public.classes where center_id = $1")).toBe(
      classes.length,
    );
    expect(
      await one("select count(*)::int as n from public.teacher_pay_rules where center_id = $1"),
    ).toBe(teachers.length);
    expect(
      await one("select count(*)::int as n from public.enrollments where center_id = $1"),
    ).toBeGreaterThan(300);
    // Joining invoices are off while seeding: every invoice comes from the demo ledger.
    expect(
      await one(
        "select count(*)::int as n from public.ledger_entries where center_id = $1 and created_by_name = 'System' and note like 'Monthly fee%'",
      ),
    ).toBe(0);
  });

  it("agrees with the app's ledger engine to the piastre for every demo student", async () => {
    // All-time totals, non-reversed entries (equal to netting reversals on their own date); integer piastres.
    const rev = reversedIds(seededEntries);
    const expected = new Map<string, Totals>();
    for (const e of seededEntries) {
      if (e.type === "Reversal" || e.type === "PackageUse" || rev.has(e.id)) continue;
      const t = expected.get(e.studentId) ?? {
        invoiced: 0,
        discounts: 0,
        paid: 0,
        refunded: 0,
        balance: 0,
      };
      if (e.type === "Charge") t.invoiced += e.amount;
      if (e.type === "Discount") t.discounts += e.amount;
      if (e.type === "Payment") t.paid += e.amount;
      if (e.type === "Refund") t.refunded += e.amount;
      expected.set(e.studentId, t);
    }
    const engine = balancesAsOf(seededEntries, "9999-12-31");
    for (const [code, t] of expected) {
      t.balance = t.invoiced - t.discounts - t.paid + t.refunded;
      expect(t.balance, code).toBe(engine.get(code) ?? 0);
    }

    const rows = (
      await db.query<Record<keyof Totals, string> & { code: string }>(
        `select s.student_code as code, b.invoiced_piastres::text as invoiced, b.discounts_piastres::text as discounts,
                b.paid_piastres::text as paid, b.refunded_piastres::text as refunded, b.balance_piastres::text as balance
           from public.student_balances b join public.students s on s.id = b.student_id
          where b.center_id = $1`,
        [DEMO_CENTER_ID],
      )
    ).rows;
    const actual = new Map(
      rows.map((r) => [
        r.code,
        {
          invoiced: Number(r.invoiced),
          discounts: Number(r.discounts),
          paid: Number(r.paid),
          refunded: Number(r.refunded),
          balance: Number(r.balance),
        },
      ]),
    );
    const zero: Totals = { invoiced: 0, discounts: 0, paid: 0, refunded: 0, balance: 0 };
    for (const st of students) {
      const want = expected.get(st.id) ?? zero;
      const have = actual.get(st.id) ?? zero;
      expect(have, st.id).toEqual(want);
      for (const v of Object.values(have)) expect(Number.isInteger(v), st.id).toBe(true);
    }
    expect(students).toHaveLength(300);
  });
});
