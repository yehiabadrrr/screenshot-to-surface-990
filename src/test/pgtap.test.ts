// @vitest-environment node
/**
 * Runs the pgTAP files in supabase/tests on PGlite with a pgTAP stand-in (see pglite-supabase.ts), so they
 * also run in `npm test`. CI runs the same files with the real pgTAP via `supabase test db`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { SUPABASE_DIR, supabaseLikeDb } from "./pglite-supabase";

const TESTS = path.join(SUPABASE_DIR, "tests");
const files = readdirSync(TESTS)
  .filter((n) => n.endsWith(".test.sql"))
  .sort();

let db: PGlite;
beforeAll(async () => {
  db = await supabaseLikeDb({ pgtap: true });
}, 120_000);
afterAll(async () => {
  await db?.close();
});

/** Output lines of every statement in the file, as pg_prove would print them. */
async function run(file: string): Promise<string[]> {
  const sql = readFileSync(path.join(TESTS, file), "utf8").replace(
    /^\s*create extension[^;]*pgtap[^;]*;/gim,
    "",
  );
  try {
    const results = await db.exec(sql);
    return results.flatMap((r) =>
      r.rows.flatMap((row) =>
        Object.values(row as Record<string, unknown>)
          .filter((v): v is string => typeof v === "string")
          .flatMap((v) => v.split("\n")),
      ),
    );
  } catch (err) {
    await db.exec("rollback").catch(() => undefined);
    throw err;
  } finally {
    await db.exec("reset role").catch(() => undefined);
  }
}

describe("pgTAP: supabase/tests", () => {
  it("has test files", () => {
    expect(files.length).toBeGreaterThan(0);
  });
  for (const file of files)
    it(file, async () => {
      const lines = await run(file);
      const plan = lines.find((l) => /^1\.\.\d+$/.test(l));
      expect(plan, "the file declares a plan").toBeDefined();
      const failures = lines.filter((l) => l.startsWith("not ok") || l.startsWith("# Looks like"));
      const detail = lines.filter(
        (l, i) =>
          failures.includes(l) || (l.startsWith("# ") && lines[i - 1]?.startsWith("not ok")),
      );
      expect(detail, "failing assertions").toEqual([]);
      const ran = lines.filter((l) => /^ok \d+/.test(l)).length;
      expect(ran).toBe(Number(plan!.slice(3)));
    });
});
