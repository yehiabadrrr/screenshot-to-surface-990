// @vitest-environment node
/**
 * Live RLS suite against the Supabase TEST project (gtgzndksvkrorxrvvuko), never production. Runs only when
 * SUPABASE_TEST_URL, SUPABASE_TEST_PUBLISHABLE_KEY and SUPABASE_TEST_OTP are set (shell, CI secrets or
 * .env.test.local); otherwise it is skipped.
 *
 * Users sign in exactly as staff do (phone + one-time code), using Supabase test phone numbers that accept one
 * fixed code (supabase/remote/test/supabase/config.toml), with the publishable key only. No service-role key.
 * Centers A and B each get one user per role, created through the real flow: create_center, then invitations
 * accepted by each person. The fixture is idempotent; reruns reuse the same users and centers.
 *
 * Run: npm run test:rls-live. Setup: supabase/README.md → "Live RLS suite".
 */
import { beforeAll, describe, expect, it } from "vitest";
import { loadEnv } from "vite";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database, MembershipRole, StaffRole } from "@/lib/supabase/types";
import { saveClassInput, saveTeacherInput } from "@/lib/catalog/schema";
import { writeClass, writeTeacher } from "@/lib/catalog/writes";

const env = { ...loadEnv("test", process.cwd(), ""), ...process.env } as Record<
  string,
  string | undefined
>;
const cfg = {
  url: env["SUPABASE_TEST_URL"],
  key: env["SUPABASE_TEST_PUBLISHABLE_KEY"],
  otp: env["SUPABASE_TEST_OTP"],
};
const configured = Boolean(cfg.url && cfg.key && cfg.otp);
if (configured && !cfg.url!.includes("gtgzndksvkrorxrvvuko"))
  throw new Error("The live RLS suite only runs against the test project (gtgzndksvkrorxrvvuko).");

type Client = SupabaseClient<Database>;
type Tag = "A" | "B";
const ROLES = ["owner", "accountant", "front_desk", "teacher", "assistant"] as const;
/** Test numbers (01 + 9 digits). Center A: 010000001xx, center B: 010000002xx. */
const PHONE: Record<Tag, Record<(typeof ROLES)[number], string>> = {
  A: {
    owner: "01000000101",
    accountant: "01000000102",
    front_desk: "01000000103",
    teacher: "01000000104",
    assistant: "01000000105",
  },
  B: {
    owner: "01000000201",
    accountant: "01000000202",
    front_desk: "01000000203",
    teacher: "01000000204",
    assistant: "01000000205",
  },
};
/** A would-be assistant that teacher A invites on every run (approved, then removed again). */
const CANDIDATE = "01000000106";
const DESK_PIN = "2580";

const newClient = (): Client =>
  createClient<Database>(cfg.url!, cfg.key!, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

const label = (role: string, tag: string) =>
  `RLS ${role.replace("_", " ").replace(/^\w/, (c) => c.toUpperCase())} ${tag}`;

/** Signs in with a test number and the fixed code, and names the account the first time. */
async function signIn(phone: string, name: string) {
  const client = newClient();
  const e164 = `+2${phone}`;
  const sent = await client.auth.signInWithOtp({ phone: e164 });
  if (sent.error) throw new Error(`Could not send a code to ${phone}: ${sent.error.message}`);
  const { data, error } = await client.auth.verifyOtp({
    phone: e164,
    token: cfg.otp!,
    type: "sms",
  });
  if (error || !data.user) throw new Error(`Sign-in failed for ${phone}: ${error?.message}`);
  if (data.user.user_metadata?.["full_name"] !== name) {
    const upd = await client.auth.updateUser({ data: { full_name: name } });
    if (upd.error) throw new Error(`Could not name ${phone}: ${upd.error.message}`);
  }
  return { client, userId: data.user.id };
}

const must = <T>(
  r: { data: T; error: { message: string } | null },
  what: string,
): NonNullable<T> => {
  if (r.error || r.data === null || r.data === undefined)
    throw new Error(`${what}: ${r.error?.message ?? "no data"}`);
  return r.data as NonNullable<T>;
};

type Person = { client: Client; userId: string };
type Center = {
  tag: Tag;
  centerId: string;
  branchId: string;
  studentId: string;
  /** The teacher record linked to the teacher account, and its class (per session, the probe enrolled). */
  teacherId: string;
  classId: string;
  /** Another teacher's class in the same center: invisible to the teacher and the assistant. */
  otherClassId: string;
  people: Record<MembershipRole, Person>;
};

async function ensureRow<T extends { id: string }>(
  find: () => PromiseLike<{ data: T | null; error: { message: string } | null }>,
  create: () => PromiseLike<{ data: T | null; error: { message: string } | null }>,
  what: string,
): Promise<string> {
  const found = await find();
  if (found.error) throw new Error(`${what}: ${found.error.message}`);
  if (found.data) return found.data.id;
  return must(await create(), what).id;
}

/** Builds (or finds) center A or B with one member per role, all joined through invitations. */
async function center(tag: Tag): Promise<Center> {
  const owner = await signIn(PHONE[tag].owner, label("owner", tag));
  const db = owner.client;
  const name = `RLS test center ${tag}`;
  const mine = must(
    await db
      .from("memberships")
      .select("center_id")
      .eq("user_id", owner.userId)
      .eq("role", "owner"),
    "owner memberships",
  );
  const centers = must(
    await db
      .from("centers")
      .select("id, name, is_demo")
      .in(
        "id",
        mine.map((m) => m.center_id),
      ),
    "centers",
  );
  let centerId = centers.find((c) => !c.is_demo && c.name === name)?.id;
  if (!centerId)
    centerId = must(
      await db.rpc("create_center", { p_name: name, p_branches: ["Main"] }),
      "create_center",
    );
  const branchId = must(
    await db.from("branches").select("id").eq("center_id", centerId).limit(1).single(),
    "branch",
  ).id;
  const teacherRecord = (teacherName: string) =>
    ensureRow(
      () =>
        db
          .from("teachers")
          .select("id")
          .eq("center_id", centerId)
          .eq("name", teacherName)
          .maybeSingle(),
      () =>
        db
          .from("teachers")
          .insert({ center_id: centerId, branch_id: branchId, name: teacherName, subject: "Math" })
          .select("id")
          .single(),
      `teacher ${teacherName}`,
    );
  const teacherId = await teacherRecord(`RLS Teacher record ${tag}`);
  const otherTeacherId = await teacherRecord(`RLS Other teacher ${tag}`);
  const classFor = (className: string, tId: string) =>
    ensureRow(
      () =>
        db
          .from("classes")
          .select("id")
          .eq("center_id", centerId)
          .eq("name", className)
          .maybeSingle(),
      () =>
        db
          .from("classes")
          .insert({
            center_id: centerId,
            branch_id: branchId,
            teacher_id: tId,
            name: className,
            rule_kind: "per_session",
            session_rate_piastres: 10000,
            charge_no_show: false,
          })
          .select("id")
          .single(),
      `class ${className}`,
    );
  const classId = await classFor(`RLS Class ${tag}`, teacherId);
  const otherClassId = await classFor(`RLS Other class ${tag}`, otherTeacherId);
  const studentId = await ensureRow(
    () =>
      db
        .from("students")
        .select("id")
        .eq("center_id", centerId)
        .eq("name", `RLS Probe ${tag}`)
        .maybeSingle(),
    () =>
      db
        .from("students")
        .insert({
          center_id: centerId,
          branch_id: branchId,
          name: `RLS Probe ${tag}`,
          phone: tag === "A" ? "01000000001" : "01100000002",
          grade: "Adult",
        })
        .select("id")
        .single(),
    "probe student",
  );
  await ensureRow(
    () =>
      db
        .from("enrollments")
        .select("id")
        .eq("student_id", studentId)
        .eq("class_id", classId)
        .eq("status", "active")
        .maybeSingle(),
    () =>
      db
        .from("enrollments")
        .insert({ center_id: centerId, student_id: studentId, class_id: classId })
        .select("id")
        .single(),
    "enrollment",
  );

  const people = { owner } as Record<MembershipRole, Person>;
  for (const role of ROLES.filter((r): r is StaffRole => r !== "owner")) {
    const person = await signIn(PHONE[tag][role], label(role, tag));
    const member = must(
      await person.client
        .from("memberships")
        .select("role")
        .eq("center_id", centerId)
        .eq("user_id", person.userId),
      "membership",
    );
    if (!member.length) {
      const [inv] = must(
        await db.rpc("create_invitation", {
          p_center: centerId,
          p_role: role,
          p_phone: PHONE[tag][role],
          p_name: label(role, tag),
          p_teacher: role === "teacher" || role === "assistant" ? teacherId : null,
        }),
        `invite ${role}`,
      );
      const res = must(
        await person.client.rpc("accept_invitation", { p_token: inv!.token }),
        `accept ${role}`,
      );
      if (res.status !== "joined") throw new Error(`${role} ${tag} did not join: ${res.status}`);
    } else if (member[0]!.role !== role) {
      throw new Error(`${label(role, tag)} has role ${member[0]!.role}, expected ${role}`);
    }
    people[role] = person;
  }
  return { tag, centerId, branchId, studentId, teacherId, classId, otherClassId, people };
}

describe.skipIf(!configured)("live Supabase RLS: two centers, one user per role", () => {
  let A: Center, B: Center;
  beforeAll(async () => {
    A = await center("A");
    B = await center("B");
  }, 180_000);

  it("uses different users and centers", () => {
    expect(A.centerId).not.toBe(B.centerId);
    const ids = [...Object.values(A.people), ...Object.values(B.people)].map((p) => p.userId);
    expect(new Set(ids).size).toBe(10);
  });

  describe("tenant isolation", () => {
    for (const [self, other] of [
      ["A", "B"],
      ["B", "A"],
    ] as const) {
      const me = () => (self === "A" ? A : B);
      const them = () => (self === "A" ? B : A);

      it(`every role in ${self} reads nothing of ${other}`, async () => {
        for (const role of ROLES) {
          const { client } = me().people[role];
          const [c, b, m, s, t, k] = await Promise.all([
            client.from("centers").select("id"),
            client.from("branches").select("center_id"),
            client.from("memberships").select("center_id"),
            client.from("students").select("center_id"),
            client.from("teachers").select("center_id"),
            client.from("classes").select("center_id"),
          ]);
          for (const r of [c, b, m, s, t, k]) expect(r.error, role).toBeNull();
          expect(
            c.data!.map((x) => x.id),
            role,
          ).not.toContain(them().centerId);
          for (const rows of [b.data!, m.data!, s.data!, t.data!, k.data!])
            expect(
              rows.map((x) => x.center_id),
              role,
            ).not.toContain(them().centerId);
        }
      });

      it(`${self}'s owner cannot read, write or join ${other}`, async () => {
        const { client, userId } = me().people.owner;
        expect(
          (await client.from("students").select("id").eq("id", them().studentId)).data,
        ).toEqual([]);
        const ins = await client.from("students").insert({
          center_id: them().centerId,
          branch_id: them().branchId,
          name: "Cross-tenant insert",
          phone: "01200000003",
          grade: "Adult",
        });
        expect(ins.error?.code).toBe("42501");
        const upd = await client
          .from("students")
          .update({ name: "Hijacked" })
          .eq("id", them().studentId)
          .select("id");
        expect(upd.data ?? []).toEqual([]);
        const join = await client
          .from("memberships")
          .insert({ center_id: them().centerId, user_id: userId, role: "owner" });
        expect(join.error).not.toBeNull();
        const invite = await client.rpc("create_invitation", {
          p_center: them().centerId,
          p_role: "accountant",
          p_phone: null,
          p_name: "x",
          p_teacher: null,
        });
        expect(invite.error?.code).toBe("42501");
        const check = await them()
          .people.owner.client.from("students")
          .select("name")
          .eq("id", them().studentId)
          .single();
        expect(check.data?.name).toBe(`RLS Probe ${other}`);
      });
    }
  });

  describe("roles inside center A", () => {
    it("front desk: students yes; classes read-only; no pay rules, no invitations", async () => {
      const { client } = A.people.front_desk;
      expect((await client.from("students").select("id").eq("id", A.studentId)).data).toHaveLength(
        1,
      );
      const cls = await client.from("classes").insert({
        center_id: A.centerId,
        branch_id: A.branchId,
        name: "Desk class",
        fee_piastres: 1,
      });
      expect(cls.error?.code).toBe("42501");
      expect((await client.from("teacher_pay_rules").select("id")).data).toEqual([]);
      const inv = await client.rpc("create_invitation", {
        p_center: A.centerId,
        p_role: "front_desk",
        p_phone: null,
        p_name: "x",
        p_teacher: null,
      });
      expect(inv.error?.code).toBe("42501");
    });

    it("accountant: reads pay rules but cannot invite staff or add branches", async () => {
      const { client } = A.people.accountant;
      expect((await client.from("teacher_pay_rules").select("id")).error).toBeNull();
      const inv = await client.rpc("create_invitation", {
        p_center: A.centerId,
        p_role: "front_desk",
        p_phone: null,
        p_name: "x",
        p_teacher: null,
      });
      expect(inv.error?.code).toBe("42501");
      const br = await client.from("branches").insert({ center_id: A.centerId, name: "Annex" });
      expect(br.error?.code).toBe("42501");
    });

    it("teacher: sees only their own class and students in it; cannot add students or set a PIN", async () => {
      const { client } = A.people.teacher;
      const classes = must(await client.from("classes").select("id"), "teacher classes");
      expect(classes.map((c) => c.id)).toEqual([A.classId]);
      expect((await client.from("students").select("id")).data?.map((s) => s.id)).toEqual([
        A.studentId,
      ]);
      const ins = await client.from("students").insert({
        center_id: A.centerId,
        branch_id: A.branchId,
        name: "Teacher insert",
        phone: "01200000004",
        grade: "Adult",
      });
      expect(ins.error?.code).toBe("42501");
      const pin = await client.rpc("set_my_pin", { p_center: A.centerId, p_pin: "1111" });
      expect(pin.error?.code).toBe("42501");
    });

    it("assistant: the linked teacher's class through the price-free view; no prices, no ledger", async () => {
      const { client } = A.people.assistant;
      const raw = client as unknown as SupabaseClient;
      const dir = must(await raw.from("class_directory").select("id"), "assistant classes");
      expect(dir.map((c: { id: string }) => c.id)).toEqual([A.classId]);
      expect((await client.from("classes").select("id")).data).toEqual([]);
      expect((await raw.from("ledger_entries").select("id")).data).toEqual([]);
    });

    it("a teacher invites their assistant; it waits for the owner's approval", async () => {
      const teacher = A.people.teacher.client;
      const owner = A.people.owner.client;
      const candidate = await signIn(CANDIDATE, "RLS Candidate A");
      // Start clean even if an earlier run stopped half-way: no open invitation, not a member.
      for (const i of must(await owner.rpc("list_invitations", { p_center: A.centerId }), "list"))
        if (i.phone === CANDIDATE && !i.accepted_at && !i.revoked_at)
          await owner.rpc("revoke_invitation", { p_invitation: i.id });
      await owner
        .from("memberships")
        .delete()
        .eq("center_id", A.centerId)
        .eq("user_id", candidate.userId);
      const [inv] = must(
        await teacher.rpc("create_invitation", {
          p_center: A.centerId,
          p_role: "assistant",
          p_phone: CANDIDATE,
          p_name: "RLS Candidate A",
          p_teacher: A.teacherId,
        }),
        "teacher invites assistant",
      );
      const res = must(
        await candidate.client.rpc("accept_invitation", { p_token: inv!.token }),
        "candidate accepts",
      );
      expect(res.status).toBe("pending_approval");
      const candidateRaw = candidate.client as unknown as SupabaseClient;
      expect((await candidateRaw.from("class_directory").select("id")).data).toEqual([]);
      const pending = must(await owner.rpc("list_invitations", { p_center: A.centerId }), "list");
      const row = pending.find((i) => i.id === inv!.id);
      expect(row?.accepted_by_name).toBe("RLS Candidate A");
      expect((await teacher.rpc("approve_invitation", { p_invitation: inv!.id })).error?.code).toBe(
        "42501",
      );
      expect((await owner.rpc("approve_invitation", { p_invitation: inv!.id })).error).toBeNull();
      const classes = must(
        await candidateRaw.from("class_directory").select("id"),
        "candidate classes",
      );
      expect(classes.map((c: { id: string }) => c.id)).toEqual([A.classId]);
      // Clean up so the next run repeats the whole flow.
      const removed = await owner
        .from("memberships")
        .delete()
        .eq("center_id", A.centerId)
        .eq("user_id", candidate.userId)
        .select("id");
      expect(removed.data).toHaveLength(1);
    }, 60_000);

    it("a shared front-desk device records the person who switched in, and nothing while locked", async () => {
      const desk = A.people.front_desk;
      const owner = A.people.owner.client;
      expect(
        (await desk.client.rpc("set_my_pin", { p_center: A.centerId, p_pin: DESK_PIN })).error,
      ).toBeNull();
      const code = must(
        await owner.rpc("create_device_pairing", { p_center: A.centerId, p_label: "RLS desk" }),
        "pairing code",
      );
      const device = newClient();
      const anon = await device.auth.signInAnonymously();
      expect(anon.error).toBeNull();
      const deviceId = anon.data.user!.id;
      // Ledger tables are not in the hand-written app types yet; query them untyped.
      const dev = device as unknown as SupabaseClient;
      try {
        expect(must(await device.rpc("claim_device", { p_code: code }), "claim")).toBe(A.centerId);
        const staff = must(await device.rpc("device_staff", { p_center: A.centerId }), "staff");
        expect(staff.map((s) => s.user_id)).toContain(desk.userId);
        expect(staff.map((s) => s.user_id)).not.toContain(A.people.teacher.userId);

        const wrong = must(
          await device.rpc("switch_staff", {
            p_center: A.centerId,
            p_user: desk.userId,
            p_pin: "0000",
          }),
          "wrong pin",
        );
        expect(wrong.ok).toBe(false);
        const right = must(
          await device.rpc("switch_staff", {
            p_center: A.centerId,
            p_user: desk.userId,
            p_pin: DESK_PIN,
          }),
          "right pin",
        );
        expect(right.ok).toBe(true);

        const shift = must(
          await dev
            .from("shifts")
            .insert({ center_id: A.centerId, branch_id: A.branchId })
            .select("id, opened_by")
            .single(),
          "open shift",
        ) as { id: string; opened_by: string };
        expect(shift.opened_by).toBe(desk.userId);
        const pay = must(
          await dev
            .from("ledger_entries")
            .insert({
              center_id: A.centerId,
              type: "payment",
              student_id: A.studentId,
              branch_id: A.branchId,
              amount_piastres: 100,
              method: "cash",
              shift_id: shift.id,
              note: "Live RLS suite",
            })
            .select("created_by, created_by_name")
            .single(),
          "payment",
        ) as { created_by: string; created_by_name: string };
        expect(pay).toEqual({ created_by: desk.userId, created_by_name: label("front_desk", "A") });
        const discount = await dev.from("ledger_entries").insert({
          center_id: A.centerId,
          type: "discount",
          student_id: A.studentId,
          branch_id: A.branchId,
          amount_piastres: 100,
          reason: "x",
        });
        expect(discount.error?.code).toBe("42501");
        expect(
          (await dev.rpc("close_shift", { p_shift: shift.id, p_counted_cash: 100 })).error,
        ).toBeNull();

        expect((await device.rpc("lock_device", {})).error).toBeNull();
        const locked = await dev.from("ledger_entries").insert({
          center_id: A.centerId,
          type: "payment",
          student_id: A.studentId,
          branch_id: A.branchId,
          amount_piastres: 100,
          method: "cash",
        });
        expect(locked.error?.message).toBe("Switch in with your PIN first");
      } finally {
        await owner
          .from("memberships")
          .delete()
          .eq("center_id", A.centerId)
          .eq("user_id", deviceId);
      }
    }, 60_000);
  });

  it("the owner creates a teacher and a class with a schedule (the app's own save code)", async () => {
    const db = A.people.owner.client;
    const stamp = new Date().toISOString().slice(0, 16).replace(/\D/g, "");
    const teacherId = await writeTeacher(
      db,
      saveTeacherInput.parse({
        centerId: A.centerId,
        branchId: A.branchId,
        name: `Live teacher ${stamp}`,
        subject: "Physics",
        phone: "01012345678",
        model: { type: "per_session", amount: 15000 },
      }),
    );
    const classId = await writeClass(
      db,
      saveClassInput.parse({
        centerId: A.centerId,
        branchId: A.branchId,
        teacherId,
        name: `Live class ${stamp}`,
        kind: "Tutoring",
        capacity: 25,
        rule: { kind: "monthly", fee: 45000 },
        schedule: [
          { weekday: 6, start: "16:30" },
          { weekday: 2, start: "18:00", durationMinutes: 120 },
        ],
      }),
    );
    const cls = must(
      await db
        .from("classes")
        .select("class_code, teacher_id, fee_piastres")
        .eq("id", classId)
        .single(),
      "class",
    );
    expect(cls.class_code).toMatch(/^C-\d+$/);
    expect(cls).toMatchObject({ teacher_id: teacherId, fee_piastres: 45000 });
    expect(
      (await db.from("class_schedules").select("weekday").eq("class_id", classId)).data?.length,
    ).toBe(2);
    const pay = must(
      await db
        .from("teacher_pay_rules")
        .select("kind, amount_piastres")
        .eq("teacher_id", teacherId),
      "pay rule",
    );
    expect(pay).toEqual([{ kind: "per_session", amount_piastres: 15000 }]);
    // Visible to the center's front desk, invisible to center B and to the teacher of another class.
    expect(
      (await A.people.front_desk.client.from("classes").select("id").eq("id", classId)).data,
    ).toHaveLength(1);
    expect(
      (await B.people.owner.client.from("classes").select("id").eq("id", classId)).data,
    ).toEqual([]);
    expect(
      (await A.people.teacher.client.from("classes").select("id").eq("id", classId)).data,
    ).toEqual([]);
    // Keep the test center tidy: deactivate (the catalog has no deletes).
    await db.from("classes").update({ active: false }).eq("id", classId);
    await db.from("teachers").update({ active: false }).eq("id", teacherId);
  }, 60_000);

  it("an anonymous client reads no tenant data", async () => {
    const anon = newClient();
    for (const table of ["centers", "branches", "memberships", "students", "classes"] as const) {
      const { data, error } = await anon.from(table).select("*").limit(1);
      expect(error !== null || (data ?? []).length === 0).toBe(true);
    }
  });
});
