// @vitest-environment node
/**
 * One money engine: the TypeScript engine (src/lib/money-engine.ts) and the database (finance_summaries,
 * package_balances, session_outcome) must give the same figures, to the piastre, for the same ledger. The ledger
 * is the Demo Center's (supabase/seed.sql, built from the demo ledger), loaded on top of every migration.
 * For real centers the database is the source of truth and the engine only previews; this proves the previews and
 * the in-browser demo agree with it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  addMonths,
  billedStudents,
  comparisonFilter,
  computeMetrics,
  METHODS,
  packageRemaining,
  sessionOutcome,
  termInstallmentPiastres,
  type BillingRule,
  type Filter,
  type Mark,
  type Method,
} from "@/lib/money-engine";
import { seedLedger } from "@/lib/ledger-seed";
import { DEMO_BRANCH_IDS, DEMO_CENTER_ID } from "@/lib/demo-seed";
import { SUPABASE_DIR, supabaseLikeDb } from "./pglite-supabase";
import { demoId } from "./demo-db-seed";

const OWNER = "d3e0ffff-0000-4000-8000-000000000001";
const DB_METHOD: Record<Method, string> = {
  Cash: "cash",
  InstaPay: "instapay",
  Fawry: "fawry",
  "Bank transfer": "bank",
  Wallet: "wallet",
};
let db: PGlite;

beforeAll(async () => {
  db = await supabaseLikeDb();
  await db.exec(readFileSync(path.join(SUPABASE_DIR, "seed.sql"), "utf8"));
  await db.query(
    "insert into auth.users (id, email, email_confirmed_at) values ($1, 'parity@test.local', now())",
    [OWNER],
  );
  await db.query(
    "insert into public.memberships (center_id, user_id, role) values ($1, $2, 'accountant')",
    [DEMO_CENTER_ID, OWNER],
  );
}, 120_000);
afterAll(async () => {
  await db?.close();
});

const month = (from: string, to: string, branch: Filter["branch"] = "all"): Filter => ({
  from,
  to,
  branch,
});
const NOV = month("2026-11-01", "2026-11-17");
const WINDOWS = [
  month("2026-06-01", "2026-06-30"),
  month("2026-07-01", "2026-07-31"),
  month("2026-08-01", "2026-08-31"),
  month("2026-09-01", "2026-09-30"),
  month("2026-10-01", "2026-10-31"),
  NOV,
  comparisonFilter(NOV),
  month("2026-10-15", "2026-11-05"),
];

type Row = {
  billed_piastres: string;
  discounts_piastres: string;
  payments_piastres: string;
  refunds_piastres: string;
  reversed_piastres: string;
  reversed_count: number;
  outstanding_piastres: string;
  prepaid_piastres: string;
  students_owing: number;
  billed_students: number;
  payments_by_method: Record<string, { piastres: number; count: number }>;
  refunds_by_method: Record<string, { piastres: number; count: number }>;
};

async function summaries(windows: Filter[], branch: string | null) {
  await db.query("select set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({ sub: OWNER, role: "authenticated" }),
  ]);
  await db.exec("set role authenticated");
  try {
    return (
      await db.query<Row>("select * from public.finance_summaries($1, $2::jsonb, $3)", [
        DEMO_CENTER_ID,
        JSON.stringify(windows.map((w) => ({ from: w.from, to: w.to }))),
        branch,
      ])
    ).rows;
  } finally {
    await db.exec("reset role");
  }
}

function engineFigures(f: Filter) {
  const m = computeMetrics(seedLedger, f);
  return {
    billed: m.billed,
    discounts: m.discounts,
    payments: m.grossCollections,
    refunds: m.refunds,
    reversed: m.reversed,
    reversedCount: m.reversedCount,
    outstanding: m.outstanding,
    prepaid: m.prepaid,
    studentsOwing: m.studentsOwing,
    billedStudents: billedStudents(seedLedger, f),
    byMethod: Object.fromEntries(
      m.byMethod
        .filter((x) => x.count || x.amount)
        .map((x) => [DB_METHOD[x.method], [x.amount, x.count]]),
    ),
    refundsByMethod: Object.fromEntries(
      m.refundsByMethod.filter((x) => x.amount).map((x) => [DB_METHOD[x.method], x.amount]),
    ),
  };
}
function sqlFigures(r: Row) {
  return {
    billed: Number(r.billed_piastres),
    discounts: Number(r.discounts_piastres),
    payments: Number(r.payments_piastres),
    refunds: Number(r.refunds_piastres),
    reversed: Number(r.reversed_piastres),
    reversedCount: r.reversed_count,
    outstanding: Number(r.outstanding_piastres),
    prepaid: Number(r.prepaid_piastres),
    studentsOwing: r.students_owing,
    billedStudents: r.billed_students,
    byMethod: Object.fromEntries(
      Object.entries(r.payments_by_method).map(([k, v]) => [
        k,
        [Number(v.piastres), Number(v.count)],
      ]),
    ),
    refundsByMethod: Object.fromEntries(
      Object.entries(r.refunds_by_method)
        .filter(([, v]) => Number(v.piastres))
        .map(([k, v]) => [k, Number(v.piastres)]),
    ),
  };
}

describe("engine and SQL agree on the demo ledger", () => {
  it("every period figure, all branches", async () => {
    const rows = await summaries(WINDOWS, null);
    expect(rows).toHaveLength(WINDOWS.length);
    WINDOWS.forEach((w, i) =>
      expect(sqlFigures(rows[i]!), `${w.from}…${w.to}`).toEqual(engineFigures(w)),
    );
  });

  it("every period figure, per branch", async () => {
    for (const [name, id] of Object.entries(DEMO_BRANCH_IDS)) {
      const windows = [NOV, month("2026-10-01", "2026-10-31")].map((w) => ({ ...w, branch: name }));
      const rows = await summaries(windows, id);
      windows.forEach((w, i) =>
        expect(sqlFigures(rows[i]!), `${name} ${w.from}`).toEqual(engineFigures(w)),
      );
    }
  });

  it("prepaid sessions left, for every student and package class", async () => {
    const rows = (
      await db.query<{ code: string; class_id: string; remaining: number }>(
        `select s.student_code as code, p.class_id, p.remaining
           from public.package_balances p join public.students s on s.id = p.student_id
          where p.center_id = $1`,
        [DEMO_CENTER_ID],
      )
    ).rows;
    const sql = new Map(rows.map((r) => [`${r.code}|${r.class_id}`, r.remaining]));
    const pairs = new Set(
      seedLedger
        .filter((e) => e.classId && (e.packageSessions || e.type === "PackageUse"))
        .map((e) => `${e.studentId}|${e.classId}`),
    );
    expect(pairs.size).toBeGreaterThan(0);
    for (const key of pairs) {
      const [student, cls] = key.split("|") as [string, string];
      expect(sql.get(`${student}|${demoId(2, cls.slice(2))}`), key).toBe(
        packageRemaining(seedLedger, student, cls),
      );
    }
    expect(sql.size).toBe(pairs.size);
  });

  it("what each attendance status bills, for every rule", async () => {
    const rules: BillingRule[] = [
      { kind: "monthly", fee: 50000 },
      { kind: "per_session", rate: 12500, chargeNoShow: false },
      { kind: "per_session", rate: 12500, chargeNoShow: true },
      { kind: "package", sessions: 8, price: 100001, countNoShow: false },
      { kind: "package", sessions: 8, price: 100001, countNoShow: true },
      { kind: "term", price: 300001, installments: 4 },
    ];
    const marks: Mark[] = ["Present", "Absent", "Excused", undefined];
    for (const rule of rules)
      for (const mark of marks)
        for (const [remaining, overage] of [
          [3, 0],
          [0, 0],
          [0, 6],
          [0, 7],
        ] as const) {
          const ts = sessionOutcome(rule, mark, remaining, overage);
          const r = (
            await db.query<{ kind: string; amount_piastres: string; overage: boolean }>(
              `select * from public.session_outcome(row($1, $2, $3, $4, $5, $6, $7)::public.billing_rule, $8, $9, $10)`,
              [
                rule.kind,
                rule.kind === "monthly" ? rule.fee : null,
                rule.kind === "per_session" ? rule.rate : null,
                rule.kind === "per_session" ? rule.chargeNoShow : null,
                rule.kind === "package" ? rule.sessions : null,
                rule.kind === "package" ? rule.price : null,
                rule.kind === "package" ? rule.countNoShow : null,
                mark ? mark.toLowerCase() : null,
                remaining,
                overage,
              ],
            )
          ).rows[0]!;
          const label = `${JSON.stringify(rule)} ${mark} ${remaining}/${overage}`;
          expect(r.kind, label).toBe(ts.kind === "charge" ? "invoice" : ts.kind);
          expect(Number(r.amount_piastres), label).toBe(ts.kind === "charge" ? ts.amount : 0);
          expect(r.overage, label).toBe(ts.code === "package_exhausted");
        }
  });

  it("term-fee installments and their due dates", async () => {
    for (const [price, n] of [
      [300000, 3],
      [100001, 4],
      [99999, 12],
      [7, 3],
      [1, 1],
    ] as const)
      for (let k = 1; k <= n; k++) {
        const r = await db.query<{ v: string }>(
          "select public.term_installment_piastres($1, $2, $3) as v",
          [price, n, k],
        );
        expect(Number(r.rows[0]!.v), `${price}/${n}#${k}`).toBe(
          termInstallmentPiastres(price, n, k),
        );
      }
    for (const start of ["2026-01-31", "2026-11-30", "2028-01-31", "2026-12-05"])
      for (const k of [1, 2, 3, 12]) {
        const r = await db.query<{ d: string }>(
          "select to_char(($1::date + make_interval(months => $2 - 1))::date, 'YYYY-MM-DD') as d",
          [start, k],
        );
        expect(r.rows[0]!.d, `${start}+${k - 1}`).toBe(addMonths(start, k - 1));
      }
  });

  it("covers every payment method the app offers", () => {
    expect(Object.keys(DB_METHOD).sort()).toEqual([...METHODS].sort());
  });
});
