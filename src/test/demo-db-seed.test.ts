// @vitest-environment node
/**
 * supabase/seed.sql is generated from the demo data and must load on top of every migration. Its balances must
 * equal the app's own ledger engine (src/lib/ledger.ts) for every Demo Center student.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { balancesAsOf } from "@/lib/ledger";
import { classes, teachers } from "@/lib/data";
import { DEMO_CENTER_ID } from "@/lib/demo-seed";
import { SUPABASE_DIR, supabaseLikeDb } from "./pglite-supabase";
import { buildDemoDatabaseSeedSql, seededEntries } from "./demo-db-seed";

const file = path.join(SUPABASE_DIR, "seed.sql");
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

  it("gives every student the same balance as the app's ledger engine", async () => {
    const expected = balancesAsOf(seededEntries, "9999-12-31");
    const rows = (
      await db.query<{ code: string; balance: string }>(
        `select s.student_code as code, b.balance::text as balance
           from public.student_balances b join public.students s on s.id = b.student_id
          where b.center_id = $1`,
        [DEMO_CENTER_ID],
      )
    ).rows;
    const actual = new Map(rows.map((r) => [r.code, Number(r.balance)]));
    for (const [code, balance] of expected) expect(actual.get(code) ?? 0, code).toBe(balance);
    for (const [code, balance] of actual) expect(expected.get(code) ?? 0, code).toBe(balance);
  });
});
