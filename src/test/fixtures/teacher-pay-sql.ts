/**
 * Writes the shared teacher pay cases (teacher-pay-cases.ts) as one pgTAP file:
 * supabase/tests/09_step7_teacher_pay_cases.test.sql. Each case gets its own center and owner. Fixtures load as the
 * table owner (history: past sessions and entries); every action runs as the center's owner through the API
 * (approve_teacher_statement, record_teacher_payout, record_teacher_adjustment, reverse_entry, pay-rule inserts),
 * and every expectation reads teacher_pay_months / owner_monthly_report as the owner.
 */
import { createHash } from "node:crypto";
import {
  EXPECT_COLUMNS,
  REPORT_COLUMNS,
  type CaseAction,
  type CaseExpect,
  type CaseLateLine,
  type CaseReportRow,
  type PayCase,
} from "./teacher-pay-cases";
import { actionKey, caseBranches, caseStudents, entryKey } from "./teacher-pay-model";

/** A stable uuid for a name. */
export function stableUuid(...parts: string[]) {
  const h = createHash("md5").update(parts.join(":")).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const date = (d: string) =>
  d === "@month" ? "date_trunc('month', public.cairo_today())::date" : `${q(d)}::date`;

export function teacherPayPgtap(cases: PayCase[]): string {
  const out: string[] = [];
  let tests = 0;
  const tap = (sql: string) => {
    tests += 1;
    out.push(sql);
  };

  cases.forEach((c, ci) => {
    const no = ci + 1;
    const id = (kind: string, key: string) => stableUuid("teacher-pay", c.name, kind, key);
    const owner = id("user", "owner");
    const center = id("center", "center");
    const branches = caseBranches(c);
    const branch = (name: string) => id("branch", name);
    const teacher = (key: string) => id("teacher", key);
    const cls = (key: string) => id("class", key);
    const student = (key: string) => id("student", key);
    const enrollment = (s: string, k: string) => id("enrollment", `${s}@${k}`);
    const session = (key: string) => id("session", key);
    const entry = (key: string) => id("entry", key);
    const students = caseStudents(c);
    const roster = (k: string) =>
      [...students].filter(([, s]) => s.classes[0] === k).map(([key]) => key);
    const classDef = new Map(c.classes.map((k) => [k.key, k]));
    const sessionDef = new Map(c.phases.flatMap((p) => p.sessions ?? []).map((s) => [s.key, s]));
    const entryBranch = new Map<string, string>();
    const desc = (...parts: string[]) => q(`${no}. ${[c.name, ...parts].join(" · ")}`);
    const asOwner = () =>
      `select set_config('request.jwt.claims', '{"sub":"${owner}","role":"authenticated"}', true);`;

    out.push("", `-- ${"-".repeat(100)}`, `-- ${no}. ${c.name}`, `-- ${"-".repeat(100)}`);
    out.push(asOwner());
    out.push("select set_config('markazly.history_load', 'on', true);");
    out.push("select set_config('markazly.skip_auto_invoice', 'on', true);");
    out.push(
      `insert into auth.users (id, email, email_confirmed_at) values (${q(owner)}, 'pay-owner-${no}@test.local', now());`,
    );
    out.push(
      `insert into public.centers (id, name) values (${q(center)}, ${q(`Pay case ${no}`)});`,
    );
    out.push(
      `insert into public.branches (id, center_id, name) values\n${branches
        .map((b) => `  (${q(branch(b))}, ${q(center)}, ${q(b)})`)
        .join(",\n")};`,
    );
    out.push(
      `insert into public.memberships (center_id, user_id, role) values (${q(center)}, ${q(owner)}, 'owner');`,
    );
    if (c.teachers.length)
      out.push(
        `insert into public.teachers (id, center_id, branch_id, name, subject, active, left_on) values\n${c.teachers
          .map((t) => {
            const b = t.branch === undefined ? branches[0]! : t.branch;
            return `  (${[q(teacher(t.key)), q(center), b ? q(branch(b)) : "null", q(`Teacher ${t.key}`), "'Math'", t.leftOn ? "false" : "true", t.leftOn ? q(t.leftOn) : "null"].join(", ")})`;
          })
          .join(",\n")};`,
      );
    for (const t of c.teachers)
      for (const a of t.away ?? [])
        out.push(
          `insert into public.teacher_leave_periods (center_id, teacher_id, left_on, returned_on) values (${[q(center), q(teacher(t.key)), q(a.left), q(a.returned)].join(", ")});`,
        );
    for (const t of c.teachers)
      for (const r of t.rules)
        out.push(
          `insert into public.teacher_pay_rules (center_id, teacher_id, kind, amount_piastres, percent, effective_from) values (${[
            q(center),
            q(teacher(t.key)),
            q(r.kind),
            r.amount ?? "null",
            r.percent ?? "null",
            q(r.from),
          ].join(", ")});`,
        );
    if (c.classes.length)
      out.push(
        `insert into public.classes (id, center_id, branch_id, teacher_id, name, subject, grade, rule_kind, fee_piastres) values\n${c.classes
          .map(
            (k) =>
              `  (${[q(cls(k.key)), q(center), q(branch(k.branch ?? branches[0]!)), q(teacher(k.teacher)), q(`Class ${k.key}`), "'Math'", "'Grade'", "'monthly'", "0"].join(", ")})`,
          )
          .join(",\n")};`,
      );
    if (students.size) {
      let n = 0;
      out.push(
        `insert into public.students (id, center_id, branch_id, name, phone, grade) values\n${[
          ...students,
        ]
          .map(([key, s]) => {
            n += 1;
            return `  (${[q(student(key)), q(center), q(branch(s.branch)), q(`Student ${key}`), q(`010${String(no * 1000 + n).padStart(8, "0")}`), "'Grade'"].join(", ")})`;
          })
          .join(",\n")};`,
      );
      out.push(
        `insert into public.enrollments (id, center_id, student_id, class_id) values\n${[
          ...students,
        ]
          .flatMap(([key, s]) =>
            s.classes.map(
              (k) =>
                `  (${[q(enrollment(key, k)), q(center), q(student(key)), q(cls(k))].join(", ")})`,
            ),
          )
          .join(",\n")};`,
      );
    }
    out.push("select set_config('markazly.skip_auto_invoice', 'off', true);");
    out.push("select set_config('markazly.history_load', 'off', true);");

    c.phases.forEach((phase, pi) => {
      out.push("", `-- ${phase.label}`);
      // Sessions: opened as drafts, the register taken, then approved (unless still a draft).
      for (const s of phase.sessions ?? []) {
        out.push(
          `insert into public.sessions (id, center_id, class_id, session_date, teacher_id) values (${[
            q(session(s.key)),
            q(center),
            q(cls(s.class)),
            q(s.date),
            s.teacher ? q(teacher(s.teacher)) : "null",
          ].join(", ")});`,
        );
        const own = roster(s.class);
        const marks = [
          ...own
            .slice(0, s.present)
            .map(
              (k) => `  (${q(center)}, ${q(session(s.key))}, ${q(student(k))}, null, 'present')`,
            ),
          ...own
            .slice(s.present, s.present + (s.absent ?? 0))
            .map((k) => `  (${q(center)}, ${q(session(s.key))}, ${q(student(k))}, null, 'absent')`),
          ...(s.makeups ?? []).map(
            (k) =>
              `  (${q(center)}, ${q(session(s.key))}, ${q(student(k))}, ${q(enrollment(k, students.get(k)!.classes[0]!))}, 'present')`,
          ),
        ];
        if (marks.length)
          out.push(
            `insert into public.attendance (center_id, session_id, student_id, enrollment_id, status) values\n${marks.join(",\n")};`,
          );
        if (!s.draft)
          out.push(
            `update public.sessions set status = 'approved', approved_at = now() where id = ${q(session(s.key))};`,
          );
      }
      for (const key of phase.approveSessions ?? [])
        out.push(
          `update public.sessions set status = 'approved', approved_at = now() where id = ${q(session(key))};`,
        );
      for (const a of phase.amend ?? []) {
        const s = sessionDef.get(a.session)!;
        const own = roster(s.class);
        const changed =
          a.presentDelta < 0
            ? own.slice(s.present + a.presentDelta, s.present)
            : own.slice(s.present, s.present + a.presentDelta);
        out.push("select set_config('markazly.amending', 'on', true);");
        out.push(
          `update public.attendance set status = ${a.presentDelta < 0 ? "'absent'" : "'present'"} where session_id = ${q(session(a.session))} and student_id in (${changed.map((k) => q(student(k))).join(", ")});`,
        );
        out.push("select set_config('markazly.amending', 'off', true);");
      }
      (phase.entries ?? []).forEach((e, n) => {
        const key = entryKey(e, pi, n);
        if (e.type === "reversal") {
          out.push(
            `insert into public.ledger_entries (id, center_id, type, branch_id, reverses_entry_id, business_date, reason) values (${[
              q(entry(key)),
              q(center),
              "'reversal'",
              q(entryBranch.get(e.of)!),
              q(entry(e.of)),
              q(e.date),
              "'Test reversal'",
            ].join(", ")});`,
          );
          return;
        }
        const b = branch(
          e.class
            ? (classDef.get(e.class)!.branch ?? branches[0]!)
            : students.get(e.student)!.branch,
        );
        entryBranch.set(key, b);
        const method = e.type === "payment" || e.type === "refund" ? q(e.method ?? "cash") : "null";
        const reason = e.type === "refund" || e.type === "discount" ? "'Test'" : "null";
        out.push(
          `insert into public.ledger_entries (id, center_id, type, student_id, class_id, branch_id, business_date, amount_piastres, method, reason) values (${[
            q(entry(key)),
            q(center),
            q(e.type),
            q(student(e.student)),
            e.class ? q(cls(e.class)) : "null",
            q(b),
            q(e.date),
            e.amount,
            method,
            reason,
          ].join(", ")});`,
        );
      });

      // Actions and checks run as the center's owner, through the API.
      out.push(asOwner(), "set local role authenticated;");
      (phase.actions ?? []).forEach((a, n) => {
        const key = actionKey(a, pi, n);
        const sql = actionSql(a, { center, key: entry(key), teacher, cls, entry });
        const what = desc(phase.label, actionLabel(a));
        tap(
          a.refused
            ? `select throws_ok($$ ${sql} $$, '${a.refused}', null, ${what});`
            : `select lives_ok($$ ${sql} $$, ${what});`,
        );
      });
      for (const e of phase.expect ?? []) {
        tap(expectSql(e, center, teacher(e.teacher), desc(phase.label, `${e.teacher} ${e.month}`)));
        if (e.lateLines)
          tap(
            lateLinesSql(
              e.lateLines,
              e.month,
              teacher(e.teacher),
              desc(phase.label, `${e.teacher} ${e.month}`, "changes to earlier months"),
            ),
          );
      }
      if (phase.report)
        for (const r of phase.report.rows)
          tap(
            reportSql(
              r,
              center,
              phase.report.month,
              branch,
              desc(phase.label, `report ${phase.report.month} ${r.branch}`),
            ),
          );
      out.push("reset role;");
    });
  });

  return [
    "-- GENERATED by src/test/teacher-pay-pgtap.test.ts from src/test/fixtures/teacher-pay-cases.ts: do not edit.",
    "-- Regenerate with: UPDATE_PAY_PGTAP=1 npx vitest run src/test/teacher-pay-pgtap.test.ts",
    "--",
    "-- Step 7 teacher pay, case by case: the same figures the engine gives (src/lib/teacher-pay-engine.test.ts).",
    "-- Run with `supabase test db` (pgTAP). Also runs in `npm test` on PGlite (src/test/pgtap.test.ts).",
    "begin;",
    "create extension if not exists pgtap with schema extensions;",
    `select plan(${tests});`,
    ...out,
    "",
    "select * from finish();",
    "rollback;",
    "",
  ].join("\n");
}

function actionLabel(a: CaseAction) {
  switch (a.do) {
    case "approve":
      return `approve ${a.teacher} ${a.month} at ${a.due}`;
    case "bonus":
    case "deduction":
      return `${a.do} ${a.amount} for ${a.teacher} ${a.month}`;
    case "advance":
      return `advance ${a.amount} to ${a.teacher} on ${a.date}`;
    case "payout":
      return `payout ${a.amount} to ${a.teacher} for ${a.month}`;
    case "reverse":
      return `reverse ${a.of}`;
    case "rule":
      return `${a.teacher} rule from ${a.from}`;
    case "classTeacher":
      return `${a.class} moves to ${a.teacher}`;
  }
}

function actionSql(
  a: CaseAction,
  ids: {
    center: string;
    key: string;
    teacher: (k: string) => string;
    cls: (k: string) => string;
    entry: (k: string) => string;
  },
) {
  const { center, key, teacher } = ids;
  switch (a.do) {
    case "approve":
      return `select public.approve_teacher_statement(${q(key)}, ${q(teacher(a.teacher))}, ${date(a.month)}, ${a.due})`;
    case "bonus":
    case "deduction":
      return `select public.record_teacher_adjustment(${q(key)}, ${q(center)}, ${q(teacher(a.teacher))}, ${date(a.month)}, '${a.do}', ${a.amount}, 'Test ${a.do}')`;
    case "advance":
      return `select public.record_teacher_payout(${q(key)}, ${q(center)}, ${q(teacher(a.teacher))}, 'advance', ${a.amount}, 'cash', ${date(a.date)}, null, null, null, 'Advance on pay')`;
    case "payout":
      return `select public.record_teacher_payout(${q(key)}, ${q(center)}, ${q(teacher(a.teacher))}, 'payout', ${a.amount}, '${a.method ?? "cash"}', ${date(a.date)}, ${date(a.month)})`;
    case "reverse":
      return `select public.reverse_entry(${q(key)}, ${q(ids.entry(a.of))}, 'Test reversal')`;
    case "rule":
      return `insert into public.teacher_pay_rules (center_id, teacher_id, kind, amount_piastres, percent, effective_from) values (${q(center)}, ${q(teacher(a.teacher))}, '${a.kind}', ${a.amount ?? "null"}, ${a.percent ?? "null"}, ${date(a.from)})`;
    case "classTeacher":
      return `update public.classes set teacher_id = ${q(teacher(a.teacher))} where id = ${q(ids.cls(a.class))}`;
  }
}

function expectSql(e: CaseExpect, center: string, teacherId: string, description: string) {
  const from = `from public.teacher_pay_months(${q(center)}, ${q(teacherId)}) m where m.month = ${date(e.month)}`;
  if (e.missing) return `select is_empty($$ select 1 ${from} $$, ${description});`;
  const fields = (Object.keys(EXPECT_COLUMNS) as (keyof typeof EXPECT_COLUMNS)[]).filter(
    (k) => e[k] !== undefined,
  );
  const have = fields.map((k) => `'${EXPECT_COLUMNS[k]}', m.${EXPECT_COLUMNS[k]}`).join(", ");
  const want = Object.fromEntries(fields.map((k) => [EXPECT_COLUMNS[k], e[k]]));
  return `select is((select jsonb_build_object(${have})::text ${from}), ${q(JSON.stringify(want))}::jsonb::text, ${description});`;
}

/** The statement document's "changes to earlier months", without the sessions and amendments behind them. */
function lateLinesSql(
  lines: CaseLateLine[],
  month: string,
  teacherId: string,
  description: string,
) {
  const want = lines.map((l) => ({
    month: l.month,
    approved: l.approved,
    carried: l.carried,
    now: l.now,
  }));
  return `select is((select coalesce(jsonb_agg(jsonb_build_object('month', l->'month', 'approved', l->'approved_piastres', 'carried', l->'already_carried_piastres', 'now', l->'now_piastres') order by l->>'month'), '[]')::text from jsonb_array_elements(public.teacher_statement(${q(teacherId)}, ${date(month)})->'lines'->'late') l), ${q(JSON.stringify(want))}::jsonb::text, ${description});`;
}

function reportSql(
  r: CaseReportRow,
  center: string,
  month: string,
  branch: (name: string) => string,
  description: string,
) {
  const where =
    r.branch === "total" || r.branch === "none"
      ? `r.row_kind = '${r.branch}'`
      : `r.row_kind = 'branch' and r.branch_id = ${q(branch(r.branch))}`;
  const from = `from public.owner_monthly_report(${q(center)}, ${date(month)}) r where ${where}`;
  if (r.missing) return `select is_empty($$ select 1 ${from} $$, ${description});`;
  const fields = (Object.keys(REPORT_COLUMNS) as (keyof typeof REPORT_COLUMNS)[]).filter(
    (k) => r[k] !== undefined,
  );
  const have = fields.map((k) => `'${REPORT_COLUMNS[k]}', r.${REPORT_COLUMNS[k]}`).join(", ");
  const want = Object.fromEntries(fields.map((k) => [REPORT_COLUMNS[k], r[k]]));
  return `select is((select jsonb_build_object(${have})::text ${from}), ${q(JSON.stringify(want))}::jsonb::text, ${description});`;
}
