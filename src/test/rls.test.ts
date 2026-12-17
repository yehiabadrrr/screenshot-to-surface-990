// @vitest-environment node
/**
 * Row-level security on a real PostgreSQL engine (PGlite). Applies every migration in
 * supabase/migrations, in order, on top of a minimal stand-in for Supabase's auth schema, then
 * acts as different users through the `authenticated` / `anon` roles exactly as PostgREST does.
 *
 * This proves the SQL policies, grants, triggers and functions. It is NOT final proof of Supabase
 * security: see src/test/rls-live.test.ts, which repeats the tenant checks against a real project.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DEMO_CENTER_ID } from "@/lib/demo-seed";

const MIGRATIONS = path.resolve(__dirname, "../../supabase/migrations");
const U = {
  a: "aaaaaaaa-0000-4000-8000-00000000000a",
  b: "bbbbbbbb-0000-4000-8000-00000000000b",
  frontDesk: "cccccccc-0000-4000-8000-00000000000c",
  teacher: "dddddddd-0000-4000-8000-00000000000d",
  invitee: "eeeeeeee-0000-4000-8000-00000000000e",
  unconfirmed: "ffffffff-0000-4000-8000-00000000000f",
} as const;

let db: PGlite;

/** Stand-in for Supabase: auth.users, auth.uid() from the request JWT claims, and the API roles. */
const AUTH_SHIM = `
  create schema auth;
  create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb,
    phone text unique, phone_confirmed_at timestamptz, is_anonymous boolean not null default false);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(coalesce(
      current_setting('request.jwt.claim.sub', true),
      nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
    ), '')::uuid
  $$;
  create role anon nologin;
  create role authenticated nologin;
  grant usage on schema public, auth to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
`;

async function asRole(role: "authenticated" | "anon", sub: string | null) {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claims', $1, false)", [
    sub ? JSON.stringify({ sub, role }) : "",
  ]);
  await db.exec(`set role ${role}`);
}
async function asSuperuser() {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claims', '', false)");
}
const as = (sub: string) => asRole("authenticated", sub);
const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await db.query<T>(sql, params)).rows;
const affected = async (sql: string, params: unknown[] = []) =>
  (await db.query(sql, params)).affectedRows ?? 0;

let centerA = "",
  centerB = "",
  branchA = "",
  branchB = "",
  studentA = "",
  studentB = "";

beforeAll(async () => {
  db = new PGlite();
  await db.exec(AUTH_SHIM);
  for (const f of readdirSync(MIGRATIONS)
    .filter((n) => n.endsWith(".sql"))
    .sort()) {
    await db.exec(readFileSync(path.join(MIGRATIONS, f), "utf8"));
  }
  for (const [name, id] of Object.entries(U))
    await db.query("insert into auth.users (id, email, email_confirmed_at) values ($1, $2, $3)", [
      id,
      `${name}@test.local`,
      name === "unconfirmed" ? null : new Date().toISOString(),
    ]);

  await as(U.a);
  centerA = (
    await rows<{ id: string }>(
      "select public.create_center('Center A', array['Main','Annex']) as id",
    )
  )[0]!.id;
  branchA = (
    await rows<{ id: string }>(
      "select id from public.branches where center_id = $1 and name = 'Main'",
      [centerA],
    )
  )[0]!.id;
  studentA = (
    await rows<{ id: string }>(
      "insert into public.students (center_id, branch_id, name, phone, grade) values ($1, $2, 'Alice Student', '01012345678', 'Prep 3') returning id",
      [centerA, branchA],
    )
  )[0]!.id;
  // Staff for Center A (fixture; the invitation flow itself is tested below).
  await asSuperuser();
  await db.query(
    "insert into public.memberships (center_id, user_id, role) values ($1, $2, 'front_desk'), ($1, $3, 'teacher')",
    [centerA, U.frontDesk, U.teacher],
  );

  await as(U.b);
  centerB = (
    await rows<{ id: string }>("select public.create_center('Center B', array['Downtown']) as id")
  )[0]!.id;
  branchB = (
    await rows<{ id: string }>("select id from public.branches where center_id = $1", [centerB])
  )[0]!.id;
  studentB = (
    await rows<{ id: string }>(
      "insert into public.students (center_id, branch_id, name, phone, grade) values ($1, $2, 'Bob Student', '01112345678', 'Adult') returning id",
      [centerB, branchB],
    )
  )[0]!.id;
  await asSuperuser();
}, 120_000);

afterAll(async () => {
  await db?.close();
});

describe("tenancy setup", () => {
  it("create_center makes the caller owner of a non-demo center with its branches", async () => {
    await as(U.a);
    expect(await rows("select name, is_demo from public.centers")).toEqual([
      { name: "Center A", is_demo: false },
    ]);
    expect(
      (await rows<{ name: string }>("select name from public.branches order by name")).map(
        (r) => r.name,
      ),
    ).toEqual(["Annex", "Main"]);
    expect(await rows("select role from public.memberships where user_id = $1", [U.a])).toEqual([
      { role: "owner" },
    ]);
  });
  it("create_center refuses unauthenticated callers and centers without branches", async () => {
    await asRole("authenticated", null);
    await expect(db.query("select public.create_center('X', array['Main'])")).rejects.toThrow(
      /Not authenticated/,
    );
    await as(U.a);
    await expect(db.query("select public.create_center('X', array['Main'])")).rejects.toThrow(
      /Center name is required/,
    );
    await expect(
      db.query("select public.create_center('Center X', array[]::text[])"),
    ).rejects.toThrow(/At least one branch/);
    await asSuperuser();
    expect(
      await rows("select count(*)::int as n from public.centers where name = 'Center X'"),
    ).toEqual([{ n: 0 }]); // rolled back, no orphan
  });
  it("assigns student codes per center", async () => {
    await as(U.a);
    expect(
      await rows("select student_code from public.students where id = $1", [studentA]),
    ).toEqual([{ student_code: "S-1001" }]);
    await as(U.b);
    expect(
      await rows("select student_code from public.students where id = $1", [studentB]),
    ).toEqual([{ student_code: "S-1001" }]);
  });
});

describe("isolation between Center A and Center B", () => {
  it("each user reads only its own center, branches, memberships and students", async () => {
    await as(U.a);
    expect(await rows("select id from public.centers")).toEqual([{ id: centerA }]);
    expect(await rows("select id from public.students")).toEqual([{ id: studentA }]);
    expect(
      (await rows<{ center_id: string }>("select distinct center_id from public.memberships")).map(
        (r) => r.center_id,
      ),
    ).toEqual([centerA]);
    await as(U.b);
    expect(await rows("select id from public.centers")).toEqual([{ id: centerB }]);
    expect(await rows("select id from public.students")).toEqual([{ id: studentB }]);
    expect(await rows("select id from public.branches")).toEqual([{ id: branchB }]);
  });
  it("direct reads of the other center by id return nothing", async () => {
    await as(U.a);
    expect(await rows("select * from public.students where id = $1", [studentB])).toEqual([]);
    expect(await rows("select * from public.centers where id = $1", [centerB])).toEqual([]);
    expect(await rows("select * from public.branches where center_id = $1", [centerB])).toEqual([]);
  });
  it("inserting a student into the other center is rejected by RLS", async () => {
    await as(U.a);
    await expect(
      db.query(
        "insert into public.students (center_id, branch_id, name, phone, grade) values ($1, $2, 'Intruder', '01012345678', 'Adult')",
        [centerB, branchB],
      ),
    ).rejects.toThrow(/row-level security/);
  });
  it("a student cannot be attached to another center's branch", async () => {
    await as(U.a);
    await expect(
      db.query(
        "insert into public.students (center_id, branch_id, name, phone, grade) values ($1, $2, 'Mixed', '01012345678', 'Adult')",
        [centerA, branchB],
      ),
    ).rejects.toThrow(/foreign key/);
  });
  it("updates aimed at the other center affect zero rows", async () => {
    await as(U.a);
    expect(
      await affected("update public.students set name = 'Hijacked' where id = $1", [studentB]),
    ).toBe(0);
    expect(
      await affected("update public.centers set name = 'Hijacked' where id = $1", [centerB]),
    ).toBe(0);
    await as(U.b);
    expect(await rows("select name from public.students where id = $1", [studentB])).toEqual([
      { name: "Bob Student" },
    ]);
  });
  it("students cannot be moved between centers, re-coded or deleted through the API roles", async () => {
    await as(U.a);
    await expect(
      db.query("update public.students set center_id = $1 where id = $2", [centerB, studentA]),
    ).rejects.toThrow(/permission denied/);
    await expect(
      db.query("update public.students set student_code = 'S-9' where id = $1", [studentA]),
    ).rejects.toThrow(/permission denied/);
    await expect(db.query("delete from public.students where id = $1", [studentA])).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      db.query(
        "insert into public.students (center_id, branch_id, student_code, name, phone, grade) values ($1, $2, 'S-5', 'Coded', '01012345678', 'Adult')",
        [centerA, branchA],
      ),
    ).rejects.toThrow(/permission denied/);
  });
  it("a user cannot add itself to another center or flag a center as demo", async () => {
    await as(U.a);
    await expect(
      db.query(
        "insert into public.memberships (center_id, user_id, role) values ($1, $2, 'owner')",
        [centerB, U.a],
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      db.query("update public.centers set is_demo = true where id = $1", [centerA]),
    ).rejects.toThrow(/permission denied/);
    await expect(
      db.query("update public.centers set next_student_number = 1 where id = $1", [centerA]),
    ).rejects.toThrow(/permission denied/);
    expect(
      await affected("update public.centers set name = 'Center A renamed' where id = $1", [
        centerA,
      ]),
    ).toBe(1);
  });
  it("the anonymous role reads and writes nothing", async () => {
    await asRole("anon", null);
    await expect(db.query("select * from public.students")).rejects.toThrow(/permission denied/);
    await expect(db.query("select * from public.centers")).rejects.toThrow(/permission denied/);
    await expect(db.query("select public.create_center('Anon', array['Main'])")).rejects.toThrow(
      /permission denied/,
    );
  });
});

describe("roles inside a center", () => {
  it("front desk can create and edit students", async () => {
    await as(U.frontDesk);
    const code = (
      await rows<{ student_code: string }>(
        "insert into public.students (center_id, branch_id, name, phone, grade) values ($1, $2, 'Desk Added', '01212345678', 'Adult') returning student_code",
        [centerA, branchA],
      )
    )[0]!.student_code;
    expect(code).toBe("S-1002");
    expect(
      await affected("update public.students set status = 'Paused' where id = $1", [studentA]),
    ).toBe(1);
  });
  it("a teacher without classes sees no students and cannot create or edit them", async () => {
    await as(U.teacher);
    expect(await rows("select id from public.students")).toEqual([]);
    await expect(
      db.query(
        "insert into public.students (center_id, branch_id, name, phone, grade) values ($1, $2, 'Teacher Added', '01212345678', 'Adult')",
        [centerA, branchA],
      ),
    ).rejects.toThrow(/row-level security/);
    expect(
      await affected("update public.students set name = 'Changed' where id = $1", [studentA]),
    ).toBe(0);
  });
});

describe("Demo Center", () => {
  it("is invisible to customers until an operator grants membership", async () => {
    await as(U.a);
    expect(
      await rows("select * from public.students where center_id = $1", [DEMO_CENTER_ID]),
    ).toEqual([]);
    await asSuperuser();
    await db.query(
      "insert into public.memberships (center_id, user_id, role) values ($1, $2, 'owner')",
      [DEMO_CENTER_ID, U.a],
    );
    await as(U.a);
    const demo = await rows<{ n: number; first: string; last: string }>(
      "select count(*)::int as n, min(student_code) as first, max(student_code) as last from public.students where center_id = $1",
      [DEMO_CENTER_ID],
    );
    expect(demo[0]).toEqual({ n: 300, first: "S-1001", last: "S-1300" });
    expect(
      await rows("select is_demo from public.centers where id = $1", [DEMO_CENTER_ID]),
    ).toEqual([{ is_demo: true }]);
    await asSuperuser();
    await db.query("delete from public.memberships where center_id = $1 and user_id = $2", [
      DEMO_CENTER_ID,
      U.a,
    ]);
  });
  it("new demo students continue after the seeded codes, and customer centers stay unseeded", async () => {
    await asSuperuser();
    expect(
      await rows("select next_student_number from public.centers where id = $1", [DEMO_CENTER_ID]),
    ).toEqual([{ next_student_number: 1301 }]);
    expect(
      await rows("select count(*)::int as n from public.students where center_id in ($1, $2)", [
        centerA,
        centerB,
      ]),
    ).toEqual([{ n: 3 }]);
  });
  it("only the Demo Center may hold sample class codes", async () => {
    await as(U.a);
    await expect(
      db.query(
        "insert into public.students (center_id, branch_id, name, phone, grade, class_codes) values ($1, $2, 'Fake Class', '01012345670', 'Adult', array['C-201'])",
        [centerA, branchA],
      ),
    ).rejects.toThrow(/only allowed in the Demo Center/);
    await expect(
      db.query("update public.students set class_codes = array['C-201'] where id = $1", [studentA]),
    ).rejects.toThrow(/only allowed in the Demo Center/);
    await asSuperuser();
    const demoWithClasses = await rows<{ n: number }>(
      "select count(*)::int as n from public.students where center_id = $1 and cardinality(class_codes) > 0",
      [DEMO_CENTER_ID],
    );
    expect(demoWithClasses[0]!.n).toBeGreaterThan(0);
  });
  it("re-applying the seed is idempotent", async () => {
    await asSuperuser();
    const seed = readdirSync(MIGRATIONS).find((n) => n.includes("demo_center_seed"))!;
    await db.exec(readFileSync(path.join(MIGRATIONS, seed), "utf8"));
    expect(
      await rows("select count(*)::int as n from public.students where center_id = $1", [
        DEMO_CENTER_ID,
      ]),
    ).toEqual([{ n: 300 }]);
  });
});

describe("memberships and invitations", () => {
  it("an owner cannot insert memberships directly", async () => {
    await as(U.a);
    await expect(
      db.query(
        "insert into public.memberships (center_id, user_id, role) values ($1, $2, 'accountant')",
        [centerA, U.invitee],
      ),
    ).rejects.toThrow(/permission denied/);
  });
  const invite = async (center: string, role: string, phone: string | null, teacher?: string) =>
    (
      await rows<{ token: string; id: string }>(
        "select id, token from public.create_invitation($1, $2, $3, 'Invitee', $4)",
        [center, role, phone, teacher ?? null],
      )
    )[0]!;
  it("an invitation link joins once; a confirmed phone must match the invited number", async () => {
    await as(U.a);
    const { token } = await invite(centerA, "front_desk", "01011112222");
    await asSuperuser();
    await db.query(
      "update auth.users set phone = '201099998888', phone_confirmed_at = now() where id = $1",
      [U.b],
    );
    await as(U.b);
    await expect(db.query("select public.accept_invitation($1)", [token])).rejects.toThrow(
      /different phone number/,
    );
    await as(U.invitee);
    expect(
      (
        await rows<{ preview: { state: string; role: string } }>(
          "select public.invitation_preview($1) as preview",
          [token],
        )
      )[0]!.preview,
    ).toMatchObject({ state: "open", role: "front_desk" });
    expect(
      (
        await rows<{ r: { status: string; center_id: string } }>(
          "select public.accept_invitation($1) as r",
          [token],
        )
      )[0]!.r,
    ).toEqual({ status: "joined", center_id: centerA });
    expect(
      await rows("select role from public.memberships where center_id = $1 and user_id = $2", [
        centerA,
        U.invitee,
      ]),
    ).toEqual([{ role: "front_desk" }]);
    await expect(db.query("select public.accept_invitation($1)", [token])).rejects.toThrow(
      /no longer valid/,
    );
  });
  it("refuses expired and revoked invitations", async () => {
    await as(U.a);
    const t1 = await invite(centerA, "accountant", null);
    await asSuperuser();
    await db.query(
      "update public.invitations set expires_at = now() - interval '1 minute' where id = $1",
      [t1.id],
    );
    await as(U.unconfirmed);
    await expect(db.query("select public.accept_invitation($1)", [t1.token])).rejects.toThrow(
      /no longer valid/,
    );
    await as(U.a);
    const t2 = await invite(centerA, "accountant", "01211112222");
    await db.query("select public.revoke_invitation($1)", [t2.id]);
    await as(U.unconfirmed);
    await expect(db.query("select public.accept_invitation($1)", [t2.token])).rejects.toThrow(
      /no longer valid/,
    );
    await asSuperuser();
    expect(
      (
        await rows<{ r: boolean }>(
          "select revoked_at is not null as r from public.invitations where id = $1",
          [t2.id],
        )
      )[0]!.r,
    ).toBe(true);
  });
  it("only owners invite, accountants cannot, and other centers see nothing", async () => {
    await as(U.frontDesk);
    await expect(invite(centerA, "teacher", null)).rejects.toThrow(/permission/);
    await as(U.b);
    await expect(invite(centerA, "accountant", null)).rejects.toThrow(/permission/);
    expect(await rows("select id from public.invitations")).toEqual([]);
    await as(U.a);
    await expect(invite(centerA, "owner", null)).rejects.toThrow(/Choose a staff role/);
    await asSuperuser();
    await db.query(
      "update public.memberships set role = 'accountant' where center_id = $1 and user_id = $2",
      [centerA, U.invitee],
    );
    await as(U.invitee);
    await expect(invite(centerA, "front_desk", null)).rejects.toThrow(/permission/);
    await as(U.a);
    expect(await invite(centerA, "front_desk", "01511112222")).toHaveProperty("token");
  });
  it("a center keeps at least one owner; memberships are never deleted or edited directly", async () => {
    await as(U.a);
    await expect(
      db.query("delete from public.memberships where center_id = $1 and user_id = $2", [
        centerA,
        U.a,
      ]),
    ).rejects.toThrow(/permission denied/);
    await expect(
      db.query(
        "update public.memberships set role = 'accountant' where center_id = $1 and user_id = $2",
        [centerA, U.a],
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      db.query("select public.deactivate_member($1, $2)", [centerA, U.a]),
    ).rejects.toThrow(/own access/);
    // A second owner keeps the owner role and can be deactivated, because another active owner remains.
    await asSuperuser();
    await db.query(
      "update public.memberships set role = 'owner' where center_id = $1 and user_id = $2",
      [centerA, U.invitee],
    );
    await as(U.a);
    await expect(
      db.query("select public.set_member_role($1, $2, 'accountant')", [centerA, U.invitee]),
    ).rejects.toThrow(/keeps the owner role/);
    await db.query("select public.deactivate_member($1, $2)", [centerA, U.invitee]);
    await as(U.invitee);
    expect(await rows("select id from public.students where center_id = $1", [centerA])).toEqual(
      [],
    );
    await expect(
      db.query("select public.deactivate_member($1, $2)", [centerA, U.a]),
    ).rejects.toThrow(/Only the owner/);
    await as(U.a);
    await db.query("select public.reactivate_member($1, $2)", [centerA, U.invitee]);
    await asSuperuser();
    await db.query(
      "update public.memberships set role = 'accountant' where center_id = $1 and user_id = $2",
      [centerA, U.invitee],
    );
  });
  it("limits center creation to three per user per day", async () => {
    await as(U.teacher);
    for (const n of [1, 2, 3])
      await db.query("select public.create_center($1, array['Main'])", [`Teacher Center ${n}`]);
    await expect(
      db.query("select public.create_center('Teacher Center 4', array['Main'])"),
    ).rejects.toThrow(/Too many centers/);
  });
});

describe("catalog: teachers, classes, schedules, enrollments", () => {
  let teacherA = "",
    classA = "",
    teacherB = "",
    classB = "";
  it("owners create teachers and classes; class codes are assigned per center", async () => {
    await as(U.a);
    teacherA = (
      await rows<{ id: string }>(
        "insert into public.teachers (center_id, branch_id, name, subject) values ($1, $2, 'Mona Teacher', 'Chemistry') returning id",
        [centerA, branchA],
      )
    )[0]!.id;
    const c = await rows<{ id: string; class_code: string }>(
      "insert into public.classes (center_id, branch_id, teacher_id, name, rule_kind, fee_piastres) values ($1, $2, $3, 'Chemistry · Thanaweya 3', 'monthly', 45000) returning id, class_code",
      [centerA, branchA, teacherA],
    );
    classA = c[0]!.id;
    expect(c[0]!.class_code).toBe("C-101");
    await db.query(
      "insert into public.class_schedules (center_id, class_id, weekday, start_time) values ($1, $2, 6, '16:30'), ($1, $2, 2, '16:30')",
      [centerA, classA],
    );
    await as(U.b);
    teacherB = (
      await rows<{ id: string }>(
        "insert into public.teachers (center_id, name) values ($1, 'Bob Teacher') returning id",
        [centerB],
      )
    )[0]!.id;
    const cb = await rows<{ id: string; class_code: string }>(
      "insert into public.classes (center_id, branch_id, name, rule_kind, session_rate_piastres) values ($1, $2, 'Math', 'per_session', 8000) returning id, class_code",
      [centerB, branchB],
    );
    classB = cb[0]!.id;
    expect(cb[0]!.class_code).toBe("C-101");
  });
  it("other centers see nothing and cannot reference across centers", async () => {
    await as(U.b);
    expect(await rows("select id from public.classes where center_id = $1", [centerA])).toEqual([]);
    expect(await rows("select id from public.teachers where id = $1", [teacherA])).toEqual([]);
    expect(
      await rows("select id from public.class_schedules where class_id = $1", [classA]),
    ).toEqual([]);
    await as(U.a);
    await expect(
      db.query(
        "insert into public.classes (center_id, branch_id, teacher_id, name, rule_kind, fee_piastres) values ($1, $2, $3, 'Mixed', 'monthly', 100)",
        [centerA, branchA, teacherB],
      ),
    ).rejects.toThrow(/foreign key/);
    await expect(
      db.query(
        "insert into public.enrollments (center_id, student_id, class_id) values ($1, $2, $3)",
        [centerA, studentB, classA],
      ),
    ).rejects.toThrow(/foreign key/);
    await expect(
      db.query(
        "insert into public.enrollments (center_id, student_id, class_id) values ($1, $2, $3)",
        [centerA, studentA, classB],
      ),
    ).rejects.toThrow(/foreign key/);
    await expect(
      db.query(
        "insert into public.classes (center_id, branch_id, name, rule_kind, fee_piastres) values ($1, $2, 'Intruder', 'monthly', 100)",
        [centerB, branchB],
      ),
    ).rejects.toThrow(/row-level security/);
  });
  it("front desk enrolls; teachers only read; one active enrollment per class; started_on is a Cairo date", async () => {
    await as(U.frontDesk);
    await expect(
      db.query(
        "insert into public.classes (center_id, branch_id, name, rule_kind, fee_piastres) values ($1, $2, 'Desk Class', 'monthly', 100)",
        [centerA, branchA],
      ),
    ).rejects.toThrow(/row-level security/);
    const e = await rows<{ id: string; ok: boolean }>(
      "insert into public.enrollments (center_id, student_id, class_id) values ($1, $2, $3) returning id, started_on = public.cairo_today() as ok",
      [centerA, studentA, classA],
    );
    expect(e[0]!.ok).toBe(true);
    await expect(
      db.query(
        "insert into public.enrollments (center_id, student_id, class_id) values ($1, $2, $3)",
        [centerA, studentA, classA],
      ),
    ).rejects.toThrow(/duplicate key/);
    // Link the teacher account to the class's teacher: teachers see enrollments of their own classes only.
    await as(U.a);
    await db.query("update public.teachers set user_id = $1 where id = $2", [U.teacher, teacherA]);
    await as(U.teacher);
    expect(
      (await rows("select id from public.enrollments where class_id = $1", [classA])).length,
    ).toBe(1);
    await expect(
      db.query(
        "insert into public.enrollments (center_id, student_id, class_id) values ($1, $2, $3)",
        [centerA, studentA, classA],
      ),
    ).rejects.toThrow(/row-level security/);
    await as(U.frontDesk);
    expect(
      await affected(
        "update public.enrollments set status = 'ended', ended_on = public.cairo_today() where id = $1",
        [e[0]!.id],
      ),
    ).toBe(1);
    expect(
      (
        await rows(
          "insert into public.enrollments (center_id, student_id, class_id, rule_kind, session_rate_piastres, charge_no_show) values ($1, $2, $3, 'per_session', 7000, true) returning id",
          [centerA, studentA, classA],
        )
      ).length,
    ).toBe(1);
  });
  it("rejects incomplete billing rules, moves between centers and hard deletes", async () => {
    await as(U.a);
    await expect(
      db.query(
        "insert into public.classes (center_id, branch_id, name, rule_kind) values ($1, $2, 'No Rate', 'per_session')",
        [centerA, branchA],
      ),
    ).rejects.toThrow(/check constraint/);
    await expect(
      db.query(
        "insert into public.classes (center_id, branch_id, name, rule_kind, package_sessions) values ($1, $2, 'Half Package', 'package', 8)",
        [centerA, branchA],
      ),
    ).rejects.toThrow(/check constraint/);
    await expect(
      db.query("update public.classes set center_id = $1 where id = $2", [centerB, classA]),
    ).rejects.toThrow(/permission denied/);
    await expect(
      db.query("update public.classes set class_code = 'C-1' where id = $1", [classA]),
    ).rejects.toThrow(/permission denied/);
    await expect(db.query("delete from public.classes where id = $1", [classA])).rejects.toThrow(
      /permission denied/,
    );
    await expect(db.query("delete from public.teachers where id = $1", [teacherA])).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      db.query("delete from public.enrollments where class_id = $1", [classA]),
    ).rejects.toThrow(/permission denied/);
    expect(await affected("update public.classes set active = false where id = $1", [classA])).toBe(
      1,
    );
  });
});

describe("catalog: schedule replacement", () => {
  it("replaces a class's slots atomically for owners, and refuses other roles and centers", async () => {
    await as(U.a);
    const cls = (
      await rows<{ id: string }>(
        "insert into public.classes (center_id, branch_id, name, rule_kind, fee_piastres) values ($1, $2, 'Slots', 'monthly', 300) returning id",
        [centerA, branchA],
      )
    )[0]!.id;
    await db.query("select public.replace_class_schedule($1, $2::jsonb)", [
      cls,
      JSON.stringify([
        { weekday: 6, start: "16:00" },
        { weekday: 2, start: "16:00", durationMinutes: 120 },
      ]),
    ]);
    await db.query("select public.replace_class_schedule($1, $2::jsonb)", [
      cls,
      JSON.stringify([{ weekday: 1, start: "18:30" }]),
    ]);
    expect(
      await rows(
        "select weekday, start_time::text as t, duration_minutes as d from public.class_schedules where class_id = $1",
        [cls],
      ),
    ).toEqual([{ weekday: 1, t: "18:30:00", d: 90 }]);
    await as(U.frontDesk);
    await expect(
      db.query("select public.replace_class_schedule($1, $2::jsonb)", [
        cls,
        JSON.stringify([{ weekday: 3, start: "10:00" }]),
      ]),
    ).rejects.toThrow(/row-level security/);
    await as(U.b);
    await expect(
      db.query("select public.replace_class_schedule($1, '[]'::jsonb)", [cls]),
    ).rejects.toThrow(/Class not found/);
    await as(U.a);
    expect(
      (await rows("select id from public.class_schedules where class_id = $1", [cls])).length,
    ).toBe(1);
  });
});
