// @vitest-environment node
/**
 * Financial engine and attendance on a real PostgreSQL engine (PGlite): applies every migration, then checks
 * the ledger invariants (immutability, server ids, numeric money, idempotency, single reversal, period-correct
 * corrections), role checks, and attendance finalization/amendment posting.
 *
 * PGlite runs one connection, so true concurrency is proven by the database guards it relies on (the session
 * row lock and the unique index on (session, student) postings), which are tested directly below.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const MIGRATIONS = path.resolve(__dirname, "../../supabase/migrations");
const U = {
  owner: "a0000000-0000-4000-8000-000000000001",
  desk: "a0000000-0000-4000-8000-000000000002",
  teacher: "a0000000-0000-4000-8000-000000000003",
  accountant: "a0000000-0000-4000-8000-000000000004",
  other: "b0000000-0000-4000-8000-000000000001",
} as const;

let db: PGlite;
const AUTH_SHIM = `
  create schema auth;
  create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(coalesce(current_setting('request.jwt.claim.sub', true),
      nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'), '')::uuid $$;
  create role anon nologin; create role authenticated nologin;
  grant usage on schema public, auth to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
`;
async function as(sub: string | null) {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claims', $1, false)", [
    sub ? JSON.stringify({ sub, role: "authenticated" }) : "",
  ]);
  await db.exec("set role authenticated");
}
async function su() {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claims', '', false)");
}
const rows = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) =>
  (await db.query<T>(sql, p)).rows;
const one = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) =>
  (await rows<T>(sql, p))[0]!;
const n = (v: unknown) => Number(v);

let center = "",
  branch = "",
  otherCenter = "",
  otherBranch = "";
let perSession = "",
  pkg = "",
  monthly = "";
const st: Record<"s1" | "s2" | "s3" | "s4", string> = { s1: "", s2: "", s3: "", s4: "" };
let today = "",
  pastDate = "",
  pastMonthEnd = "";

beforeAll(async () => {
  db = new PGlite();
  await db.exec(AUTH_SHIM);
  for (const f of readdirSync(MIGRATIONS)
    .filter((x) => x.endsWith(".sql"))
    .sort())
    await db.exec(readFileSync(path.join(MIGRATIONS, f), "utf8"));
  for (const [name, id] of Object.entries(U))
    await db.query("insert into auth.users values ($1, $2, now(), $3)", [
      id,
      `${name}@test.local`,
      JSON.stringify({ full_name: name === "desk" ? "Reem Front Desk" : "" }),
    ]);

  await as(U.owner);
  center = (
    await one<{ id: string }>("select public.create_center('Ledger Center', array['Main']) as id")
  ).id;
  branch = (
    await one<{ id: string }>("select id from public.branches where center_id = $1", [center])
  ).id;
  for (const [k, phone] of [
    ["s1", "01000000001"],
    ["s2", "01000000002"],
    ["s3", "01000000003"],
    ["s4", "01000000004"],
  ] as const)
    st[k] = (
      await one<{ id: string }>(
        "insert into public.students (center_id, branch_id, name, phone, grade) values ($1, $2, $3, $4, 'Adult') returning id",
        [center, branch, `Student ${k}`, phone],
      )
    ).id;
  perSession = (
    await one<{ id: string }>(
      "insert into public.classes (center_id, branch_id, name, rule_kind, session_rate, charge_no_show) values ($1, $2, 'Per Session', 'per_session', 80, false) returning id",
      [center, branch],
    )
  ).id;
  pkg = (
    await one<{ id: string }>(
      "insert into public.classes (center_id, branch_id, name, rule_kind, package_sessions, package_price, count_no_show) values ($1, $2, 'Package', 'package', 8, 1000, true) returning id",
      [center, branch],
    )
  ).id;
  monthly = (
    await one<{ id: string }>(
      "insert into public.classes (center_id, branch_id, name, rule_kind, fee) values ($1, $2, 'Monthly', 'monthly', 450) returning id",
      [center, branch],
    )
  ).id;
  today = (await one<{ d: string }>("select public.cairo_today()::text as d")).d;
  pastDate = (
    await one<{ d: string }>(
      "select (date_trunc('month', public.cairo_today()) - interval '20 days')::date::text as d",
    )
  ).d;
  pastMonthEnd = (
    await one<{ d: string }>(
      "select (date_trunc('month', public.cairo_today()) - interval '1 day')::date::text as d",
    )
  ).d;
  // Enroll from a date before the past test date.
  const start = (await one<{ d: string }>("select ($1::date - 10)::text as d", [pastDate])).d;
  const enroll =
    "insert into public.enrollments (center_id, student_id, class_id, started_on) values ($1, $2, $3, $4)";
  await db.query(enroll, [center, st.s1, perSession, start]);
  await db.query(enroll, [center, st.s2, pkg, start]);
  await db.query(enroll, [center, st.s3, pkg, start]);
  await db.query(enroll, [center, st.s4, monthly, start]);

  await su();
  await db.query(
    "insert into public.memberships (center_id, user_id, role) values ($1, $2, 'front_desk'), ($1, $3, 'teacher'), ($1, $4, 'accountant')",
    [center, U.desk, U.teacher, U.accountant],
  );
  await as(U.other);
  otherCenter = (
    await one<{ id: string }>("select public.create_center('Other', array['X']) as id")
  ).id;
  otherBranch = (
    await one<{ id: string }>("select id from public.branches where center_id = $1", [otherCenter])
  ).id;
});
afterAll(async () => {
  await db?.close();
});

const pay = (
  who: string,
  amount: number | string,
  opts: { date?: string; status?: string; key?: string | null; method?: string } = {},
) =>
  as(who).then(() =>
    one<{ id: string; entry_code: string; amount: string; entered_by_name: string }>(
      "select * from public.record_payment($1, $2, $3, null, $4::date, $5::numeric, $6, $7, null, null, $8)",
      [
        center,
        st.s1,
        branch,
        opts.date ?? today,
        String(amount),
        opts.method ?? "Cash",
        opts.status ?? "Completed",
        opts.key ?? null,
      ],
    ),
  );

describe("ledger invariants", () => {
  it("assigns server-side entry codes per center and records who entered", async () => {
    const p = await pay(U.desk, 100);
    expect(p.entry_code).toBe("TX-1");
    expect(p.entered_by_name).toBe("Reem Front Desk");
    await as(U.other);
    const s = await one<{ id: string }>(
      "insert into public.students (center_id, branch_id, name, phone, grade) values ($1, $2, 'Other S', '01000000009', 'Adult') returning id",
      [otherCenter, otherBranch],
    );
    const q = await one<{ entry_code: string }>(
      "select * from public.record_payment($1, $2, $3, null, public.cairo_today(), 50, 'Cash', 'Completed', null, null, null)",
      [otherCenter, s.id, otherBranch],
    );
    expect(q.entry_code).toBe("TX-1");
  });
  it("keeps exact decimal money and refuses fractions of a piastre, zero and future dates", async () => {
    await pay(U.owner, "0.10");
    await pay(U.owner, "0.20");
    await as(U.owner);
    const sum = await one<{ s: string }>(
      "select sum(amount)::text as s from public.ledger_entries where center_id = $1 and amount < 1",
      [center],
    );
    expect(sum.s).toBe("0.30");
    await expect(pay(U.owner, "10.005")).rejects.toThrow(/greater than zero/);
    await expect(pay(U.owner, 0)).rejects.toThrow(/greater than zero/);
    const tomorrow = (await one<{ d: string }>("select (public.cairo_today() + 1)::text as d")).d;
    await expect(pay(U.owner, 10, { date: tomorrow })).rejects.toThrow(/not in the future/);
  });
  it("returns the original entry when a write is retried with the same idempotency key", async () => {
    const key = "c0ffee00-0000-4000-8000-000000000001";
    const a = await pay(U.desk, 300, { key });
    const b = await pay(U.desk, 300, { key });
    expect(b.id).toBe(a.id);
    await as(U.owner);
    expect(
      (await rows("select id from public.ledger_entries where idempotency_key = $1", [key])).length,
    ).toBe(1);
  });
  it("cannot be updated or deleted by clients or even by the table owner", async () => {
    const p = await pay(U.owner, 200);
    await as(U.owner);
    await expect(
      db.query("update public.ledger_entries set amount = 1 where id = $1", [p.id]),
    ).rejects.toThrow(/permission denied/);
    await expect(
      db.query("delete from public.ledger_entries where id = $1", [p.id]),
    ).rejects.toThrow(/permission denied/);
    await expect(
      db.query(
        "insert into public.ledger_entries (center_id, entry_no, entry_code, type, student_id, branch_id, business_date, amount, method) values ($1, 999, 'TX-999', 'Payment', $2, $3, current_date, 5, 'Cash')",
        [center, st.s1, branch],
      ),
    ).rejects.toThrow(/permission denied/);
    await su();
    await expect(
      db.query("update public.ledger_entries set amount = 1 where id = $1", [p.id]),
    ).rejects.toThrow(/immutable/);
    await expect(
      db.query("delete from public.ledger_entries where id = $1", [p.id]),
    ).rejects.toThrow(/cannot be deleted/);
  });
  it("confirms a pending payment once, and only its status changes", async () => {
    const p = await pay(U.desk, 400, { status: "Pending", method: "InstaPay" });
    await as(U.owner);
    const before = await one<{ pending: string; gross_collections: string }>(
      "select * from public.period_metrics($1, $2::date, $2::date)",
      [center, today],
    );
    expect(n(before.pending)).toBeGreaterThanOrEqual(400);
    await as(U.desk);
    await expect(db.query("select public.confirm_payment($1)", [p.id])).rejects.toThrow(
      /permission/,
    );
    await as(U.accountant);
    await db.query("select public.confirm_payment($1)", [p.id]);
    await expect(db.query("select public.confirm_payment($1)", [p.id])).rejects.toThrow(
      /Only a pending/,
    );
    const after = await one<{ pending: string; gross_collections: string }>(
      "select * from public.period_metrics($1, $2::date, $2::date)",
      [center, today],
    );
    expect(n(after.gross_collections) - n(before.gross_collections)).toBe(400);
    await su();
    await expect(
      db.query("update public.ledger_entries set amount = 1 where id = $1", [p.id]),
    ).rejects.toThrow(/immutable/);
  });
});

describe("corrections", () => {
  it("reverses with a reason, posts a replacement, and never reverses twice", async () => {
    const p = await pay(U.desk, 1050, { method: "InstaPay" });
    await as(U.desk);
    await expect(
      db.query("select * from public.reverse_entry($1, 'typo', null, null)", [p.id]),
    ).rejects.toThrow(/permission/);
    await as(U.accountant);
    await expect(
      db.query("select * from public.reverse_entry($1, '  ', null, null)", [p.id]),
    ).rejects.toThrow(/reason is required/);
    const out = await rows<{
      type: string;
      amount: string;
      reverses_id: string | null;
      replaces_id: string | null;
    }>("select * from public.reverse_entry($1, 'typed 1,050 instead of 1,500', 1500, null)", [
      p.id,
    ]);
    expect(out.map((r) => [r.type, n(r.amount)])).toEqual([
      ["Reversal", 1050],
      ["Payment", 1500],
    ]);
    expect(out[0]!.reverses_id).toBe(p.id);
    expect(out[1]!.replaces_id).toBe(p.id);
    await expect(
      db.query("select * from public.reverse_entry($1, 'again', null, null)", [p.id]),
    ).rejects.toThrow(/Already reversed/);
    await su();
    // Even bypassing the function, a second reversal of the same entry is impossible.
    await expect(
      db.query(
        "insert into public.ledger_entries (center_id, entry_no, entry_code, type, student_id, branch_id, business_date, amount, method, reverses_id, entered_by) values ($1, 9999, 'TX-9999', 'Reversal', $2, $3, current_date, 1050, 'Cash', $4, $5)",
        [center, st.s1, branch, p.id, U.owner],
      ),
    ).rejects.toThrow(/duplicate key/);
  });
  it("books a reversal in its own period: past months and past balances do not change", async () => {
    await as(U.owner);
    const s4Pay = await one<{ id: string }>(
      "select * from public.record_payment($1, $2, $3, null, $4::date, 700, 'Cash', 'Completed', null, null, null)",
      [center, st.s4, branch, pastDate],
    );
    const monthStart = (
      await one<{ d: string }>("select date_trunc('month', $1::date)::date::text as d", [pastDate])
    ).d;
    const pastBefore = await one<{ gross_collections: string }>(
      "select * from public.period_metrics($1, $2::date, $3::date)",
      [center, monthStart, pastMonthEnd],
    );
    const balBefore = await one<{ b: string }>(
      "select coalesce((select balance from public.student_balances($1, $2::date) where student_id = $3), 0)::text as b",
      [center, pastMonthEnd, st.s4],
    );
    await db.query("select * from public.reverse_entry($1, 'bounced transfer', null, null)", [
      s4Pay.id,
    ]);
    const pastAfter = await one<{ gross_collections: string }>(
      "select * from public.period_metrics($1, $2::date, $3::date)",
      [center, monthStart, pastMonthEnd],
    );
    const balAfter = await one<{ b: string }>(
      "select coalesce((select balance from public.student_balances($1, $2::date) where student_id = $3), 0)::text as b",
      [center, pastMonthEnd, st.s4],
    );
    expect(pastAfter.gross_collections).toBe(pastBefore.gross_collections);
    expect(balAfter.b).toBe(balBefore.b);
    const nowBal = await one<{ b: string }>(
      "select coalesce((select balance from public.student_balances($1, public.cairo_today()) where student_id = $2), 0)::text as b",
      [center, st.s4],
    );
    expect(n(nowBal.b)).toBe(n(balBefore.b) + 700);
  });
  it("records refunds and discounts for accountants only, with reasons", async () => {
    await as(U.desk);
    await expect(
      db.query(
        "select * from public.record_adjustment($1, 'Discount', $2, $3, null, public.cairo_today(), 50, null, 'sibling', null)",
        [center, st.s1, branch],
      ),
    ).rejects.toThrow(/permission/);
    await as(U.accountant);
    await expect(
      db.query(
        "select * from public.record_adjustment($1, 'Refund', $2, $3, null, public.cairo_today(), 50, null, 'left', null)",
        [center, st.s1, branch],
      ),
    ).rejects.toThrow(/how the money was returned/);
    const before = await one<{ b: string }>(
      "select coalesce((select balance from public.student_balances($1, public.cairo_today()) where student_id = $2), 0)::text as b",
      [center, st.s1],
    );
    await db.query(
      "select * from public.record_adjustment($1, 'Discount', $2, $3, null, public.cairo_today(), 50, null, 'sibling discount', null)",
      [center, st.s1, branch],
    );
    await db.query(
      "select * from public.record_adjustment($1, 'Refund', $2, $3, null, public.cairo_today(), 20, 'Cash', 'overpaid', null)",
      [center, st.s1, branch],
    );
    const after = await one<{ b: string }>(
      "select coalesce((select balance from public.student_balances($1, public.cairo_today()) where student_id = $2), 0)::text as b",
      [center, st.s1],
    );
    expect(n(after.b) - n(before.b)).toBe(-50 + 20);
  });
});

describe("visibility and roles", () => {
  it("teachers and other centers see no money and cannot post it", async () => {
    await as(U.teacher);
    expect(await rows("select id from public.ledger_entries")).toEqual([]);
    await expect(
      db.query(
        "select * from public.record_payment($1, $2, $3, null, public.cairo_today(), 10, 'Cash', 'Completed', null, null, null)",
        [center, st.s1, branch],
      ),
    ).rejects.toThrow(/permission/);
    await as(U.other);
    expect(
      await rows("select id from public.ledger_entries where center_id = $1", [center]),
    ).toEqual([]);
    expect(
      await rows("select * from public.student_balances($1, public.cairo_today())", [center]),
    ).toEqual([]);
    await expect(
      db.query(
        "select * from public.record_payment($1, $2, $3, null, public.cairo_today(), 10, 'Cash', 'Completed', null, null, null)",
        [center, st.s1, branch],
      ),
    ).rejects.toThrow(/permission/);
    // A payment in one's own center cannot point at another center's student or branch.
    await expect(
      db.query(
        "select * from public.record_payment($1, $2, $3, null, public.cairo_today(), 10, 'Cash', 'Completed', null, null, null)",
        [otherCenter, st.s1, otherBranch],
      ),
    ).rejects.toThrow(/foreign key/);
  });
  it("period metrics reconcile with the entries", async () => {
    await as(U.owner);
    const m = await one<Record<string, string>>(
      "select * from public.period_metrics($1, date_trunc('month', public.cairo_today())::date, public.cairo_today())",
      [center],
    );
    expect(n(m["net_billed"])).toBe(n(m["billed"]) - n(m["discounts"]));
    expect(n(m["net_collections"])).toBe(n(m["gross_collections"]) - n(m["refunds"]));
    const bal = await rows<{ balance: string }>(
      "select balance from public.student_balances($1, public.cairo_today())",
      [center],
    );
    expect(n(m["outstanding"])).toBe(
      bal.filter((b) => n(b.balance) > 0).reduce((s, b) => s + n(b.balance), 0),
    );
  });
});

describe("attendance posting", () => {
  it("bills each mark under the student's rule, once, and locks marks after finalization", async () => {
    await as(U.desk);
    // s2 buys a package (8 sessions); s3 has none (exhausted → unit price 125.00).
    const sold = await one<{ amount: string; package_sessions: number }>(
      "select * from public.sell_package($1, $2, $3, null)",
      [center, st.s2, pkg],
    );
    expect([n(sold.amount), sold.package_sessions]).toEqual([1000, 8]);
    await as(U.teacher);
    await db.query("select public.set_mark($1, $2, $3::date, $4, 'Present')", [
      center,
      perSession,
      today,
      st.s1,
    ]);
    await db.query("select public.set_mark($1, $2, $3::date, $4, 'Present')", [
      center,
      pkg,
      today,
      st.s2,
    ]);
    await db.query("select public.set_mark($1, $2, $3::date, $4, 'Absent')", [
      center,
      pkg,
      today,
      st.s3,
    ]);
    expect(
      (
        await one<{ c: number }>("select public.finalize_session($1, $2, $3::date) as c", [
          center,
          perSession,
          today,
        ])
      ).c,
    ).toBe(1);
    expect(
      (
        await one<{ c: number }>("select public.finalize_session($1, $2, $3::date) as c", [
          center,
          pkg,
          today,
        ])
      ).c,
    ).toBe(2);
    // Second finalization (another device, a retry) posts nothing.
    expect(
      (
        await one<{ c: number }>("select public.finalize_session($1, $2, $3::date) as c", [
          center,
          pkg,
          today,
        ])
      ).c,
    ).toBe(0);
    await as(U.owner);
    const posted = await rows<{ type: string; amount: string; student_id: string }>(
      "select type, amount, student_id from public.ledger_entries where session_id is not null order by entry_no",
    );
    expect(posted.map((p) => [p.type, n(p.amount), p.student_id])).toEqual([
      ["Charge", 80, st.s1],
      ["PackageUse", 0, st.s2],
      ["Charge", 125, st.s3], // absent but count_no_show, no package: unit price with piastres kept
    ]);
    expect(
      (
        await one<{ r: number }>("select public.package_remaining($1, $2, $3) as r", [
          center,
          st.s2,
          pkg,
        ])
      ).r,
    ).toBe(7);
    await as(U.teacher);
    await expect(
      db.query("select public.set_mark($1, $2, $3::date, $4, 'Absent')", [
        center,
        perSession,
        today,
        st.s1,
      ]),
    ).rejects.toThrow(/finalized/);
  });
  it("makes a second posting for the same session and student impossible", async () => {
    await su();
    const s = await one<{ id: string }>(
      "select id from public.attendance_sessions where class_id = $1",
      [perSession],
    );
    await expect(
      db.query(
        "insert into public.ledger_entries (center_id, entry_no, entry_code, type, student_id, class_id, branch_id, business_date, amount, session_id, session_posting, entered_by) values ($1, 8888, 'INV-8888', 'Charge', $2, $3, $4, current_date, 80, $5, true, $6)",
        [center, st.s1, perSession, branch, s.id, U.owner],
      ),
    ).rejects.toThrow(/duplicate key/);
  });
  it("amends a finalized mark with a reversal and re-posting, and audits every change", async () => {
    await as(U.teacher);
    await expect(
      db.query("select * from public.amend_mark($1, $2, $3::date, $4, 'Excused', 'doctor note')", [
        center,
        perSession,
        today,
        st.s1,
      ]),
    ).rejects.toThrow(/permission/);
    await as(U.desk);
    await expect(
      db.query("select * from public.amend_mark($1, $2, $3::date, $4, 'Excused', '')", [
        center,
        perSession,
        today,
        st.s1,
      ]),
    ).rejects.toThrow(/reason is required/);
    const a1 = await one<{ reversal_id: string | null; created_id: string | null }>(
      "select * from public.amend_mark($1, $2, $3::date, $4, 'Excused', 'doctor note')",
      [center, perSession, today, st.s1],
    );
    expect(a1.reversal_id).not.toBeNull();
    expect(a1.created_id).toBeNull();
    const a2 = await one<{ reversal_id: string | null; created_id: string | null }>(
      "select * from public.amend_mark($1, $2, $3::date, $4, 'Present', 'came late')",
      [center, perSession, today, st.s1],
    );
    expect(a2.reversal_id).toBeNull();
    expect(a2.created_id).not.toBeNull();
    // Package: Present → Absent with count_no_show still uses the session, so no money moves.
    const a3 = await one<{ reversal_id: string | null; created_id: string | null }>(
      "select * from public.amend_mark($1, $2, $3::date, $4, 'Absent', 'left early')",
      [center, pkg, today, st.s2],
    );
    expect([a3.reversal_id, a3.created_id]).toEqual([null, null]);
    await as(U.owner);
    expect((await rows("select id from public.attendance_amendments")).length).toBe(3);
    const bal = await one<{ b: string }>(
      "select coalesce((select balance from public.student_balances($1, public.cairo_today()) where student_id = $2), 0)::text as b",
      [center, st.s3],
    );
    expect(n(bal.b)).toBe(125);
  });
});

describe("monthly fees", () => {
  it("posts one fee per monthly enrollment and month, idempotently", async () => {
    await as(U.accountant);
    const month = today.slice(0, 7) + "-01";
    expect(
      (
        await one<{ c: number }>("select public.post_monthly_fees($1, $2::date) as c", [
          center,
          month,
        ])
      ).c,
    ).toBe(1);
    expect(
      (
        await one<{ c: number }>("select public.post_monthly_fees($1, $2::date) as c", [
          center,
          month,
        ])
      ).c,
    ).toBe(0);
    const next = (
      await one<{ d: string }>(
        "select (date_trunc('month', public.cairo_today()) + interval '1 month')::date::text as d",
      )
    ).d;
    await expect(
      db.query("select public.post_monthly_fees($1, $2::date)", [center, next]),
    ).rejects.toThrow(/up to the current month/);
    await as(U.owner);
    const fee = await one<{ amount: string; business_date: string; student_id: string }>(
      "select amount, business_date::text, student_id from public.ledger_entries where billing_month is not null",
    );
    expect([n(fee.amount), fee.business_date, fee.student_id]).toEqual([450, month, st.s4]);
  });
});

describe("operator cascade", () => {
  it("deleting a whole center (operator action) removes its ledger despite the immutability trigger", async () => {
    await su();
    expect(
      n(
        (
          await one<{ c: string }>(
            "select count(*) as c from public.ledger_entries where center_id = $1",
            [otherCenter],
          )
        ).c,
      ),
    ).toBeGreaterThan(0);
    await db.query("delete from public.centers where id = $1", [otherCenter]);
    expect(
      n(
        (
          await one<{ c: string }>(
            "select count(*) as c from public.ledger_entries where center_id = $1",
            [otherCenter],
          )
        ).c,
      ),
    ).toBe(0);
  });
});
