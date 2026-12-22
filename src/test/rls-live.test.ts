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
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEnv } from "vite";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database, MembershipRole, StaffRole } from "@/lib/supabase/types";
import { saveClassInput, saveTeacherInput } from "@/lib/catalog/schema";
import { writeClass, writeTeacher } from "@/lib/catalog/writes";
import * as money from "@/lib/money/db";
import { toStatement } from "@/lib/money/pay-rows";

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
  /** A second student in the same class (the two-device test marks one student per device). */
  secondStudentId: string;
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

  const secondStudentId = await ensureRow(
    () =>
      db
        .from("students")
        .select("id")
        .eq("center_id", centerId)
        .eq("name", `RLS Probe 2 ${tag}`)
        .maybeSingle(),
    () =>
      db
        .from("students")
        .insert({
          center_id: centerId,
          branch_id: branchId,
          name: `RLS Probe 2 ${tag}`,
          phone: tag === "A" ? "01000000003" : "01100000003",
          grade: "Adult",
        })
        .select("id")
        .single(),
    "second probe student",
  );
  await ensureRow(
    () =>
      db
        .from("enrollments")
        .select("id")
        .eq("student_id", secondStudentId)
        .eq("class_id", classId)
        .eq("status", "active")
        .maybeSingle(),
    () =>
      db
        .from("enrollments")
        .insert({ center_id: centerId, student_id: secondStudentId, class_id: classId })
        .select("id")
        .single(),
    "second enrollment",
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
  return {
    tag,
    centerId,
    branchId,
    studentId,
    secondStudentId,
    teacherId,
    classId,
    otherClassId,
    people,
  };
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
        const join = await (client as unknown as SupabaseClient)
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
      expect((await client.from("students").select("id")).data?.map((s) => s.id).sort()).toEqual(
        [A.studentId, A.secondStudentId].sort(),
      );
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
      // Start clean even if an earlier run stopped half-way: no open invitation, not an active member.
      // Memberships are never deleted (migration 20261130090000): the previous run deactivated the candidate,
      // and accepting a new invitation brings them back with the invited role.
      for (const i of must(await owner.rpc("list_invitations", { p_center: A.centerId }), "list"))
        if (i.phone === CANDIDATE && !i.accepted_at && !i.revoked_at)
          await owner.rpc("revoke_invitation", { p_invitation: i.id });
      await owner.rpc("deactivate_member", { p_center: A.centerId, p_user: candidate.userId });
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

      // Role change: assistant → front desk. The assistant link goes; the center's students open up.
      expect(
        (
          await owner.rpc("set_member_role", {
            p_center: A.centerId,
            p_user: candidate.userId,
            p_role: "front_desk",
            p_teacher: null,
          })
        ).error,
      ).toBeNull();
      expect(
        must(await candidate.client.from("students").select("id").eq("center_id", A.centerId), "s")
          .length,
      ).toBeGreaterThan(0);
      const staff = must(await owner.rpc("center_staff", { p_center: A.centerId }), "staff");
      expect(staff.find((p) => p.user_id === candidate.userId)).toMatchObject({
        role: "front_desk",
        teacher_names: [],
        deactivated_at: null,
      });
      // Only the owner changes roles, and nobody deletes a membership.
      expect(
        (
          await teacher.rpc("set_member_role", {
            p_center: A.centerId,
            p_user: candidate.userId,
            p_role: "accountant",
            p_teacher: null,
          })
        ).error?.code,
      ).toBe("42501");
      const del = await (owner as unknown as SupabaseClient)
        .from("memberships")
        .delete()
        .eq("center_id", A.centerId)
        .eq("user_id", candidate.userId)
        .select("id");
      expect(del.data ?? []).toEqual([]);

      // Deactivated: the person reads nothing of the center. (This is also the clean-up for the next run.)
      expect(
        (await owner.rpc("deactivate_member", { p_center: A.centerId, p_user: candidate.userId }))
          .error,
      ).toBeNull();
      expect(
        must(await candidate.client.from("students").select("id"), "students after").length,
      ).toBe(0);
      expect(must(await candidate.client.from("centers").select("id"), "centers after")).toEqual(
        [],
      );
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
        // Unpair (deactivate, never delete): the code was claimed at once, so it does not count toward the
        // 20 unused pairing codes a day; deactivated devices do not count at all.
        await owner.rpc("deactivate_member", { p_center: A.centerId, p_user: deviceId });
      }
      expect(must(await device.rpc("device_active_person", {}), "after unpairing")).toEqual([]);
      expect(must(await dev.from("students").select("id"), "device after")).toEqual([]);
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

  it("extras: the accountant adds one, front desk charges it once per key, teachers see no prices", async () => {
    const acct = A.people.accountant.client as unknown as SupabaseClient;
    const desk = A.people.front_desk.client;
    const extra = await ensureRow<{ id: string }>(
      () =>
        acct
          .from("extras")
          .select("id")
          .eq("center_id", A.centerId)
          .eq("name", "Live booklet")
          .maybeSingle(),
      () =>
        acct
          .from("extras")
          .insert({
            center_id: A.centerId,
            kind: "booklet",
            name: "Live booklet",
            price_piastres: 2500,
          })
          .select("id")
          .single(),
      "extra",
    );
    const key = crypto.randomUUID();
    const first = await money.chargeExtra(desk, {
      key,
      centerId: A.centerId,
      studentId: A.studentId,
      extraId: extra,
      quantity: 2,
    });
    const again = await money.chargeExtra(desk, {
      key,
      centerId: A.centerId,
      studentId: A.studentId,
      extraId: extra,
      quantity: 2,
    });
    expect(again.id).toBe(first.id);
    const rows = must(
      await (desk as unknown as SupabaseClient)
        .from("ledger_entries")
        .select("amount_piastres, created_by_name")
        .eq("id", key),
      "charge",
    );
    expect(rows).toEqual([{ amount_piastres: 5000, created_by_name: label("front_desk", "A") }]);
    const teacherRaw = A.people.teacher.client as unknown as SupabaseClient;
    expect(must(await teacherRaw.from("extras").select("id"), "teacher extras")).toEqual([]);
  }, 60_000);

  it("only the owner edits the center profile and setup presets", async () => {
    const owner = A.people.owner.client;
    const acct = A.people.accountant.client;
    expect(
      (
        await owner
          .from("centers")
          .update({ default_lang: "ar", preset_billing: "per_session", preset_pay: "percentage" })
          .eq("id", A.centerId)
      ).error,
    ).toBeNull();
    const blocked = await acct
      .from("centers")
      .update({ preset_billing: "term" })
      .eq("id", A.centerId)
      .select("id");
    expect(blocked.data ?? []).toEqual([]);
    const progress = must(await owner.rpc("center_progress", { p_center: A.centerId }), "progress");
    expect(progress[0]).toMatchObject({ has_class: true, has_student: true, has_staff: true });
    const other = must(await owner.rpc("center_progress", { p_center: B.centerId }), "other");
    expect(other).toEqual([]);
  }, 60_000);

  it("two devices record payments and approve a session, and both read identical balances after a refresh", async () => {
    // Device 1: the owner's phone. Device 2: the accountant's laptop. Both use the app's own queries (money/db.ts).
    const one = A.people.owner.client;
    const two = A.people.accountant.client;
    const today = (await one.rpc("cairo_today", {})).data as string;
    const second = A.secondStudentId;
    // sessions and attendance are not in the hand-written Database type.
    const raw = (c: Client) => c as unknown as SupabaseClient;
    const students = [A.studentId, second];
    const balances = async (db: Client) =>
      new Map(
        (await money.balancesOf(db, A.centerId, students)).map((r) => [
          r.student_id,
          Number(r.balance_piastres),
        ]),
      );
    const before = await balances(one);

    // A past day with no session yet for this class (every run approves a new one; the ledger is append-only).
    const taken = new Set(
      must(
        await raw(one).from("sessions").select("session_date").eq("class_id", A.classId),
        "sessions",
      ).map((x) => x.session_date as string),
    );
    let day = today;
    for (let i = 1; taken.has(day); i++)
      day = new Date(Date.parse(`${today}T12:00:00Z`) - i * 86_400_000).toISOString().slice(0, 10);

    // Both devices at once: a payment each (one retried with its key), and a mark each in the same session.
    const k1 = crypto.randomUUID();
    const k2 = crypto.randomUUID();
    const pay = (db: Client, key: string, amount: number) =>
      money.recordPayment(db, {
        key,
        centerId: A.centerId,
        studentId: A.studentId,
        amountPiastres: amount,
        method: "cash",
        classId: A.classId,
      });
    const [p1, p2, p1again] = await Promise.all([
      pay(one, k1, 15000),
      pay(two, k2, 25000),
      pay(one, k1, 15000),
    ]);
    expect(p1again.id).toBe(p1.id);
    expect(p2.id).not.toBe(p1.id);
    await Promise.all([
      money.markAttendance(one, {
        centerId: A.centerId,
        classId: A.classId,
        date: day,
        marks: { [A.studentId]: "present" },
      }),
      money.markAttendance(two, {
        centerId: A.centerId,
        classId: A.classId,
        date: day,
        marks: { [second]: "present" },
      }),
    ]);
    const session = must(
      await raw(one)
        .from("sessions")
        .select("id")
        .eq("class_id", A.classId)
        .eq("session_date", day)
        .single(),
      "session",
    ).id;
    const marks = must(
      await raw(two).from("attendance").select("student_id, status").eq("session_id", session),
      "marks",
    );
    expect(marks.map((m) => `${m.student_id}=${m.status}`).sort()).toEqual(
      students.map((id) => `${id}=present`).sort(),
    );

    // The accountant approves; a retry with the same key returns the same result; the owner's own approval is refused.
    const approval = crypto.randomUUID();
    expect(await money.approveSession(two, { key: approval, sessionId: session })).toBe(2);
    expect(await money.approveSession(two, { key: approval, sessionId: session })).toBe(2);
    await expect(
      money.approveSession(one, { key: crypto.randomUUID(), sessionId: session }),
    ).rejects.toThrow("This session is already approved.");

    // "Refresh": fresh clients for both people read the same balances, and they moved by exactly the expected amounts.
    const [after1, after2] = await Promise.all([balances(one), balances(two)]);
    expect([...after1]).toEqual([...after2]);
    expect(after1.get(A.studentId)).toBe((before.get(A.studentId) ?? 0) - 15000 - 25000 + 10000);
    expect(after1.get(second)).toBe((before.get(second) ?? 0) + 10000);
    const [f1, f2] = await Promise.all(
      [one, two].map((db) =>
        money.financeSummaries(db, { centerId: A.centerId, windows: [{ from: today, to: today }] }),
      ),
    );
    expect(f1).toEqual(f2);
    const lines = await money.listLines(two, {
      centerId: A.centerId,
      studentId: A.studentId,
      page: 0,
      pageSize: 5,
    });
    expect(lines.rows.filter((r) => r.id === p1.id || r.id === p2.id)).toHaveLength(2);
    expect(lines.rows.find((r) => r.id === p1.id)?.created_by_name).toBe(label("owner", "A"));
    expect(lines.rows.find((r) => r.id === p2.id)?.created_by_name).toBe(label("accountant", "A"));
  }, 120_000);

  describe("Door Mode (step 6)", () => {
    type Rpc = (
      fn: string,
      args: Record<string, unknown>,
    ) => PromiseLike<{
      data: unknown;
      error: { message: string; code?: string } | null;
    }>;
    const rpc = (p: Person) => (p.client.rpc as unknown as Rpc).bind(p.client);
    /** Tables the hand-written Database type does not list (ledger, attendance): read untyped. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const untyped = (p: Person) => p.client as unknown as SupabaseClient<any, "public", any>;
    type Result = {
      session_id: string;
      attendance_id: string;
      payment: { id: string; receipt_no: number; possible_duplicate_of: string | null } | null;
      already: { id: string } | null;
      replayed: boolean;
    };
    let doorClass = "";
    let today = "";
    /** A fresh student per run in the door class (per session, so enrolling posts nothing). */
    const freshStudent = async (n: number) => {
      const db = A.people.owner.client;
      const id = must(
        await db
          .from("students")
          .insert({
            center_id: A.centerId,
            branch_id: A.branchId,
            name: `RLS Door probe ${Date.now()}-${n}`,
            phone: "01000000009",
            grade: "Adult",
          })
          .select("id")
          .single(),
        "door probe",
      ).id;
      must(
        await db
          .from("enrollments")
          .insert({ center_id: A.centerId, student_id: id, class_id: doorClass })
          .select("id")
          .single(),
        "door enrollment",
      );
      return id;
    };
    const checkIn = async (
      p: Person,
      student: string,
      key: string,
      over: Record<string, unknown> = {},
    ) => {
      const r = await rpc(p)("door_check_in", {
        p_id: key,
        p_center: A.centerId,
        p_class: doorClass,
        p_date: today,
        p_student: student,
        p_amount_piastres: 10000,
        p_method: "cash",
        ...over,
      });
      if (r.error) throw new Error(`door_check_in: ${r.error.message}`);
      return r.data as Result;
    };
    const doorPayments = async (student: string) =>
      must(
        await untyped(A.people.owner)
          .from("ledger_entries")
          .select("id, receipt_no, possible_duplicate_of")
          .eq("student_id", student)
          .eq("type", "payment"),
        "door payments",
      );
    const attendanceRows = async (session: string, student: string) =>
      must(
        await untyped(A.people.owner)
          .from("attendance")
          .select("id")
          .eq("session_id", session)
          .eq("student_id", student),
        "attendance",
      );

    /** door_check_in opens a shift for the front desk; close it so other tests can open their own. */
    const closeDeskShift = async () => {
      const desk = rpc(A.people.front_desk);
      const open = await desk("my_open_shift", { p_center: A.centerId });
      if (open.error) throw new Error(`my_open_shift: ${open.error.message}`);
      if (!open.data) return;
      const closed = await desk("close_my_shift", {
        p_shift: open.data,
        p_counts: {},
        p_note: "Live RLS suite",
      });
      if (closed.error) throw new Error(`close_my_shift: ${closed.error.message}`);
    };

    beforeAll(async () => {
      const db = A.people.owner.client;
      today = must(await db.rpc("cairo_today"), "cairo_today") as string;
      // Another teacher's class: teacher A and their assistant must keep seeing exactly one class.
      const otherTeacher = must(
        await db
          .from("teachers")
          .select("id")
          .eq("center_id", A.centerId)
          .eq("name", "RLS Other teacher A")
          .single(),
        "other teacher",
      ).id;
      doorClass = await ensureRow(
        () =>
          db
            .from("classes")
            .select("id")
            .eq("center_id", A.centerId)
            .eq("name", "RLS Door class A")
            .maybeSingle(),
        () =>
          db
            .from("classes")
            .insert({
              center_id: A.centerId,
              branch_id: A.branchId,
              teacher_id: otherTeacher,
              name: "RLS Door class A",
              rule_kind: "per_session",
              session_rate_piastres: 10000,
              charge_no_show: false,
            })
            .select("id")
            .single(),
        "door class",
      );
      must(
        await db
          .from("classes")
          .update({ teacher_id: otherTeacher })
          .eq("id", doorClass)
          .select("id")
          .single(),
        "door class teacher",
      );
      // Sessions record who taught them, and a teacher sees every class they taught: hand any door session
      // (always draft) to the other teacher too.
      const moved = await untyped(A.people.owner)
        .from("sessions")
        .update({ teacher_id: otherTeacher })
        .eq("class_id", doorClass)
        .neq("teacher_id", otherTeacher);
      if (moved.error) throw new Error(`door sessions: ${moved.error.message}`);
      await closeDeskShift();
    }, 60_000);
    afterAll(closeDeskShift, 60_000);

    it("two devices check in and collect from the same student at once: one attendance row, one payment", async () => {
      const student = await freshStudent(1);
      const [desk, owner] = await Promise.all([
        checkIn(A.people.front_desk, student, crypto.randomUUID()),
        checkIn(A.people.owner, student, crypto.randomUUID()),
      ]);
      const paid = [desk, owner].filter((r) => r.payment);
      expect(paid).toHaveLength(1);
      // The second device gets the first device's payment instead of recording its own.
      const other = desk.payment ? owner : desk;
      expect(other.already?.id).toBe(paid[0]!.payment!.id);
      expect(await attendanceRows(desk.session_id, student)).toHaveLength(1);
      expect(await doorPayments(student)).toHaveLength(1);
    }, 60_000);

    it("an offline queue replayed twice records each payment once; a payment collected meanwhile elsewhere is kept and flagged", async () => {
      const student = await freshStudent(2);
      const k1 = crypto.randomUUID();
      const first = await checkIn(A.people.front_desk, student, k1, { p_offline: true });
      // The same queue sent again, then twice at once (a reload racing the reconnect).
      const again = await checkIn(A.people.front_desk, student, k1, { p_offline: true });
      const racing = await Promise.all([
        checkIn(A.people.front_desk, student, k1, { p_offline: true }),
        checkIn(A.people.front_desk, student, k1, { p_offline: true }),
      ]);
      expect(first.replayed).toBe(false);
      for (const r of [again, ...racing]) {
        expect(r.replayed).toBe(true);
        expect(r.payment?.id).toBe(k1);
      }
      expect(await doorPayments(student)).toHaveLength(1);
      expect(await attendanceRows(first.session_id, student)).toHaveLength(1);

      // Owner's change 1: the accountant collected offline from the same student; replayed, both payments stay.
      const k2 = crypto.randomUUID();
      const late = await checkIn(A.people.accountant, student, k2, { p_offline: true });
      await checkIn(A.people.accountant, student, k2, { p_offline: true });
      expect(late.payment?.possible_duplicate_of).toBe(k1);
      const both = await doorPayments(student);
      expect(both.map((p) => p.id).sort()).toEqual([k1, k2].sort());
    }, 60_000);

    it("the first two check-ins of a shift at once (one person, two devices) both go into one new shift", async () => {
      await closeDeskShift();
      const [s1, s2] = await Promise.all([freshStudent(31), freshStudent(32)]);
      const [r1, r2] = await Promise.all([
        checkIn(A.people.front_desk, s1, crypto.randomUUID()),
        checkIn(A.people.front_desk, s2, crypto.randomUUID()),
      ]);
      expect(r1.payment).not.toBeNull();
      expect(r2.payment).not.toBeNull();
      const shifts = must(
        await untyped(A.people.owner)
          .from("ledger_entries")
          .select("shift_id")
          .in("id", [r1.payment!.id, r2.payment!.id]),
        "door shifts",
      ) as { shift_id: string | null }[];
      expect(shifts.every((x) => x.shift_id)).toBe(true);
      expect(new Set(shifts.map((x) => x.shift_id)).size).toBe(1);
    }, 60_000);

    it("receipt numbers never repeat, even when several devices collect at the same moment", async () => {
      const students = await Promise.all([3, 4, 5].map((n) => freshStudent(n)));
      const people = [A.people.front_desk, A.people.owner, A.people.accountant];
      const results = await Promise.all(
        students.flatMap((s, i) =>
          people.map((p) =>
            checkIn(p, s, crypto.randomUUID(), {
              // "Collect more" on every device, so each call records its own payment.
              p_additional: true,
              p_amount_piastres: 1000 * (i + 1),
            }),
          ),
        ),
      );
      const mine = results.map((r) => r.payment?.receipt_no).filter((n): n is number => !!n);
      expect(mine).toHaveLength(9);
      expect(new Set(mine).size).toBe(9);
      const all = must(
        await untyped(A.people.owner)
          .from("ledger_entries")
          .select("receipt_no")
          .eq("center_id", A.centerId)
          .not("receipt_no", "is", null),
        "receipts",
      ).map((r) => r.receipt_no as number);
      expect(new Set(all).size).toBe(all.length);
    }, 60_000);
  });

  describe("teacher pay (step 7)", () => {
    // The payable is computed and checked on PGlite (pgTAP 09 and 10); here the real Supabase shows who may read and
    // write teacher pay, and that an approved month stays as approved. Every write uses a fresh request key; the
    // ledger is append-only, so each run adds its own entries and approves at most one more month.
    /** Tables the hand-written Database type does not list (teacher_statements, ledger): read untyped. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const untyped = (p: Person) => p.client as unknown as SupabaseClient<any, "public", any>;
    let today: string;
    let thisMonth: string;
    let otherTeacherId: string;
    const num = (v: unknown) => Number(v ?? 0);
    const monthsOf = async (db: Client) => money.payMonths(db, A.centerId, A.teacherId);
    beforeAll(async () => {
      const db = A.people.owner.client;
      today = must(await db.rpc("cairo_today"), "cairo_today") as string;
      thisMonth = `${today.slice(0, 7)}-01`;
      otherTeacherId = must(
        await db
          .from("teachers")
          .select("id")
          .eq("center_id", A.centerId)
          .eq("name", "RLS Other teacher A")
          .single(),
        "other teacher",
      ).id;
    }, 60_000);

    it("a teacher reads only their own statement; front desk, assistants and the other center read none", async () => {
      const { owner, accountant, teacher, assistant, front_desk } = A.people;
      for (const p of [owner, accountant, teacher]) {
        const st = toStatement(await money.teacherStatement(p.client, A.teacherId, thisMonth));
        expect(st.teacher.id).toBe(A.teacherId);
        expect(st.month).toBe(thisMonth);
      }
      await expect(
        money.teacherStatement(teacher.client, otherTeacherId, thisMonth),
      ).rejects.toThrow();
      for (const p of [assistant, front_desk, B.people.owner, B.people.teacher])
        await expect(money.teacherStatement(p.client, A.teacherId, thisMonth)).rejects.toThrow();

      // The pay months list and the payables view follow the same rule.
      const own = await money.payMonths(teacher.client, A.centerId);
      expect(own.length).toBeGreaterThan(0);
      expect(new Set(own.map((r) => r.teacher_id))).toEqual(new Set([A.teacherId]));
      expect(
        (await money.payMonths(owner.client, A.centerId)).some(
          (r) => r.teacher_id === otherTeacherId,
        ),
      ).toBe(true);
      for (const p of [assistant, front_desk, B.people.owner]) {
        expect(await money.payMonths(p.client, A.centerId)).toEqual([]);
        expect(await money.teacherPayables(p.client, A.centerId, [thisMonth])).toEqual([]);
      }
      expect(
        new Set(
          (await money.teacherPayables(teacher.client, A.centerId, [thisMonth])).map(
            (r) => r.teacher_id,
          ),
        ),
      ).toEqual(new Set([A.teacherId]));

      // The owner's report: owner and accountant only.
      for (const p of [owner, accountant]) {
        const rows = await money.ownerReport(p.client, A.centerId, thisMonth);
        expect(rows.find((r) => r.row_kind === "total")).toBeTruthy();
      }
      for (const p of [teacher, assistant, front_desk, B.people.owner])
        await expect(money.ownerReport(p.client, A.centerId, thisMonth)).rejects.toThrow();

      // The stored statements table: no reads outside the owner, the accountant and the teacher themselves.
      for (const p of [assistant, front_desk, B.people.owner, B.people.teacher]) {
        const r = await untyped(p)
          .from("teacher_statements")
          .select("id")
          .eq("center_id", A.centerId);
        expect(r.error !== null || (r.data ?? []).length === 0).toBe(true);
      }
      const mine = await untyped(teacher).from("teacher_statements").select("teacher_id");
      expect((mine.data ?? []).every((r) => r.teacher_id === A.teacherId)).toBe(true);
    }, 120_000);

    it("approving locks the month: the stored statement and its month refuse every change; payouts are keyed and capped", async () => {
      const { owner, accountant, teacher, assistant, front_desk } = A.people;
      const last = new Date(Date.parse(`${thisMonth}T12:00:00Z`) - 15 * 86_400_000)
        .toISOString()
        .slice(0, 8)
        .concat("01");
      let months = await monthsOf(owner.client);
      // First run: give last month activity (a bonus), so there is a month to approve.
      if (!months.some((m) => m.status === "approved" || m.month < thisMonth)) {
        await money.recordTeacherAdjustment(owner.client, {
          key: crypto.randomUUID(),
          centerId: A.centerId,
          teacherId: A.teacherId,
          month: last,
          kind: "bonus",
          amountPiastres: 5000,
          reason: "Live suite: first statement",
        });
        months = await monthsOf(owner.client);
      }
      const target = months.filter((m) => m.status === "open" && m.month < thisMonth)[0];
      if (target) {
        // A bonus so the month has something to pay, then the approval: only the owner or accountant, only with the
        // figures they saw, once.
        await money.recordTeacherAdjustment(accountant.client, {
          key: crypto.randomUUID(),
          centerId: A.centerId,
          teacherId: A.teacherId,
          month: target.month,
          kind: "bonus",
          amountPiastres: 2500,
          reason: "Live suite bonus",
        });
        const open = (await monthsOf(owner.client)).find((m) => m.month === target.month)!;
        const due = num(open.due_piastres);
        for (const p of [teacher, assistant, front_desk, B.people.owner])
          await expect(
            money.approveStatement(p.client, {
              key: crypto.randomUUID(),
              teacherId: A.teacherId,
              month: target.month,
              expectedDuePiastres: due,
            }),
          ).rejects.toThrow();
        await expect(
          money.approveStatement(owner.client, {
            key: crypto.randomUUID(),
            teacherId: A.teacherId,
            month: target.month,
            expectedDuePiastres: due + 1,
          }),
        ).rejects.toThrow("The statement changed since it was opened. Review it again.");
        await expect(
          money.approveStatement(owner.client, {
            key: crypto.randomUUID(),
            teacherId: A.teacherId,
            month: thisMonth,
            expectedDuePiastres: 0,
          }),
        ).rejects.toThrow("This month has not ended yet.");
        const key = crypto.randomUUID();
        const approve = () =>
          money.approveStatement(accountant.client, {
            key,
            teacherId: A.teacherId,
            month: target.month,
            expectedDuePiastres: due,
          });
        // The same approval sent four times at once (a retry crossing its first attempt): saved once, and every one of
        // them gets the saved statement.
        const sent = await Promise.all([approve(), approve(), approve(), approve()]);
        const approved = toStatement(sent[0]);
        for (const s of sent) expect(toStatement(s).approvedAt).toBe(approved.approvedAt);
        expect(approved.status).toBe("approved");
        expect(approved.figures.due).toBe(due);
        expect(approved.approvedByName).toBe(label("accountant", "A"));
        expect(toStatement(await approve()).figures.due).toBe(due);

        // Payouts for the approved month: keyed (a retry records nothing more) and never above what remains.
        const remaining = approved.figures.remaining;
        if (remaining > 0) {
          const pkey = crypto.randomUUID();
          const pay = () =>
            money.recordTeacherPayout(owner.client, {
              key: pkey,
              centerId: A.centerId,
              teacherId: A.teacherId,
              kind: "payout",
              amountPiastres: remaining,
              method: "cash",
              date: today,
              month: target.month,
            });
          // The full amount four times at once, one key: one payout, never "more than what remains".
          const paid = await Promise.all([pay(), pay(), pay(), pay()]);
          expect(new Set(paid.map((p) => p.id))).toEqual(new Set([pkey]));
        }
        await expect(
          money.recordTeacherPayout(owner.client, {
            key: crypto.randomUUID(),
            centerId: A.centerId,
            teacherId: A.teacherId,
            kind: "payout",
            amountPiastres: 1,
            method: "cash",
            date: today,
            month: target.month,
          }),
        ).rejects.toThrow("This is more than what remains for this month.");
        const paid = (await monthsOf(owner.client)).find((m) => m.month === target.month)!;
        expect(num(paid.remaining_piastres)).toBe(0);
      }

      // The latest approved month refuses every change; corrections go to the open month.
      const locked = (await monthsOf(owner.client))
        .filter((m) => m.status === "approved")
        .sort((a, b) => b.month.localeCompare(a.month))[0];
      expect(locked, "an approved month").toBeTruthy();
      const before = must(
        await untyped(owner)
          .from("teacher_statements")
          .select("id, due_piastres, lines")
          .eq("teacher_id", A.teacherId)
          .eq("month", locked!.month)
          .single(),
        "stored statement",
      );
      await expect(
        money.approveStatement(owner.client, {
          key: crypto.randomUUID(),
          teacherId: A.teacherId,
          month: locked!.month,
          expectedDuePiastres: num(locked!.due_piastres),
        }),
      ).rejects.toThrow("This month is already approved.");
      for (const kind of ["bonus", "deduction"] as const)
        await expect(
          money.recordTeacherAdjustment(owner.client, {
            key: crypto.randomUUID(),
            centerId: A.centerId,
            teacherId: A.teacherId,
            month: locked!.month,
            kind,
            amountPiastres: 100,
            reason: "Live suite: late correction",
          }),
        ).rejects.toThrow("This month is approved; record it in the open month.");
      for (const p of [owner, accountant]) {
        const upd = await untyped(p)
          .from("teacher_statements")
          .update({ due_piastres: num(before.due_piastres) + 100 })
          .eq("id", before.id)
          .select("id");
        expect(upd.error !== null || (upd.data ?? []).length === 0).toBe(true);
        const del = await untyped(p)
          .from("teacher_statements")
          .delete()
          .eq("id", before.id)
          .select("id");
        expect(del.error !== null || (del.data ?? []).length === 0).toBe(true);
      }
      const after = must(
        await untyped(owner)
          .from("teacher_statements")
          .select("id, due_piastres, lines")
          .eq("id", before.id)
          .single(),
        "stored statement after",
      );
      expect(after).toEqual(before);
    }, 180_000);

    it("advances: only the owner or accountant record them, keyed; reversed with a reason; front desk and assistants see no teacher pay", async () => {
      const { owner, accountant, teacher, assistant, front_desk } = A.people;
      const advance = (p: Person, key: string) =>
        money.recordTeacherPayout(p.client, {
          key,
          centerId: A.centerId,
          teacherId: A.teacherId,
          kind: "advance",
          amountPiastres: 1000,
          method: "cash",
          date: today,
          reason: "Live suite advance",
        });
      for (const p of [teacher, assistant, front_desk, B.people.owner])
        await expect(advance(p, crypto.randomUUID())).rejects.toThrow();
      const key = crypto.randomUUID();
      const [a1, a2] = await Promise.all([advance(accountant, key), advance(accountant, key)]);
      expect(a2.id).toBe(a1.id);
      const rkey = crypto.randomUUID();
      const reverse = () =>
        money.reverseEntry(owner.client, { key: rkey, entryId: a1.id, reason: "Live suite: undo" });
      const r1 = await reverse();
      expect((await reverse()).id).toBe(r1.id);

      // Who sees teacher pay entries: owner, accountant, and the teacher their own; nobody else.
      const window = { centerId: A.centerId, from: today, to: today };
      for (const p of [owner, accountant, teacher]) {
        const ids = (await money.teacherMoneyLines(p.client, window)).map((r) => r.id);
        expect(ids).toEqual(expect.arrayContaining([a1.id, r1.id]));
      }
      for (const p of [assistant, front_desk, B.people.owner]) {
        expect(await money.teacherMoneyLines(p.client, window)).toEqual([]);
        const direct = await untyped(p)
          .from("ledger_entries")
          .select("id")
          .eq("center_id", A.centerId)
          .not("teacher_id", "is", null);
        expect(direct.error !== null || (direct.data ?? []).length === 0).toBe(true);
      }
      const otherTeacherLines = await untyped(teacher)
        .from("ledger_entries")
        .select("teacher_id")
        .not("teacher_id", "is", null);
      expect((otherTeacherLines.data ?? []).every((r) => r.teacher_id === A.teacherId)).toBe(true);
    }, 120_000);

    it("four copies of one approval or payout at once save it once, and each gets the saved result", async () => {
      // A new teacher each run (deactivated at the end), so there is always a month to approve.
      const { owner, accountant } = A.people;
      const stamp = new Date().toISOString().slice(0, 16).replace(/\D/g, "");
      const teacherId = await writeTeacher(
        owner.client,
        saveTeacherInput.parse({
          centerId: A.centerId,
          branchId: A.branchId,
          name: `Live teacher ${stamp} (parallel)`,
          subject: "Physics",
          phone: "01012345678",
          model: { type: "per_session", amount: 15000 },
        }),
      );
      const last = new Date(Date.parse(`${thisMonth}T12:00:00Z`) - 15 * 86_400_000)
        .toISOString()
        .slice(0, 8)
        .concat("01");
      await money.recordTeacherAdjustment(owner.client, {
        key: crypto.randomUUID(),
        centerId: A.centerId,
        teacherId,
        month: last,
        kind: "bonus",
        amountPiastres: 7500,
        reason: "Live suite: parallel approval",
      });
      const key = crypto.randomUUID();
      const approved = await Promise.all(
        [owner, accountant, owner, accountant].map(async (p) =>
          toStatement(
            await money.approveStatement(p.client, {
              key,
              teacherId,
              month: last,
              expectedDuePiastres: 7500,
            }),
          ),
        ),
      );
      for (const s of approved) {
        expect(s.status).toBe("approved");
        expect(s.figures.due).toBe(7500);
        expect(s.approvedAt).toBe(approved[0]!.approvedAt);
      }
      // The full amount each time: the copies that wait find nothing remaining, and still get the saved payout.
      const pkey = crypto.randomUUID();
      const paid = await Promise.all(
        [1, 2, 3, 4].map(() =>
          money.recordTeacherPayout(owner.client, {
            key: pkey,
            centerId: A.centerId,
            teacherId,
            kind: "payout",
            amountPiastres: 7500,
            method: "cash",
            date: today,
            month: last,
          }),
        ),
      );
      expect(paid.map((p) => p.id)).toEqual([pkey, pkey, pkey, pkey]);
      const row = (await money.payMonths(owner.client, A.centerId, teacherId)).find(
        (m) => m.month === last,
      )!;
      expect([row.status, num(row.payouts_piastres), num(row.remaining_piastres)]).toEqual([
        "approved",
        7500,
        0,
      ]);

      // Time away, through the owner's own edits: kept on return, with the leaving date.
      const left = `${last.slice(0, 8)}10`;
      const teachers = untyped(owner).from("teachers");
      const gone = await teachers.update({ active: false, left_on: left }).eq("id", teacherId);
      expect(gone.error).toBeNull();
      const back = await untyped(owner)
        .from("teachers")
        .update({ active: true })
        .eq("id", teacherId)
        .select("left_on")
        .single();
      expect(back.data).toEqual({ left_on: null });
      const away = await untyped(owner)
        .from("teacher_leave_periods")
        .select("left_on, returned_on, created_by")
        .eq("teacher_id", teacherId);
      expect(away.data).toEqual([{ left_on: left, returned_on: today, created_by: owner.userId }]);
      const end = await untyped(owner)
        .from("teachers")
        .update({ active: false })
        .eq("id", teacherId);
      expect(end.error).toBeNull();
    }, 120_000);

    it("time away is written by the database only, and read by the owner, the accountant and the teacher", async () => {
      const { owner, accountant, teacher, assistant, front_desk } = A.people;
      for (const p of [owner, accountant, teacher]) {
        const { error } = await untyped(p).from("teacher_leave_periods").select("id").limit(1);
        expect(error).toBeNull();
      }
      for (const p of [assistant, front_desk, B.people.owner, B.people.teacher]) {
        const r = await untyped(p)
          .from("teacher_leave_periods")
          .select("id")
          .eq("center_id", A.centerId);
        expect(r.error !== null || (r.data ?? []).length === 0).toBe(true);
      }
      const written = await untyped(owner).from("teacher_leave_periods").insert({
        center_id: A.centerId,
        teacher_id: A.teacherId,
        left_on: today,
        returned_on: today,
      });
      expect(written.error).not.toBeNull();
      for (const fn of ["teacher_away", "class_month_teacher"]) {
        const args =
          fn === "teacher_away"
            ? { p_teacher: A.teacherId, p_month: today }
            : { p_class: A.classId, p_month: today };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { error } = await (owner.client as any).rpc(fn, args);
        expect(error, `${fn} is not callable by clients`).not.toBeNull();
      }
    }, 60_000);

    it("a teacher's week lists only their own sessions; other roles have no week", async () => {
      const from = new Date(Date.parse(`${today}T12:00:00Z`) - 6 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const week = await money.teacherWeek(A.people.teacher.client, A.centerId, from);
      expect((week["teacher"] as { id: string } | null)?.id).toBe(A.teacherId);
      const sessions = (week["sessions"] ?? []) as { class_id: string }[];
      expect(sessions.length).toBeGreaterThan(0);
      expect(sessions.every((x) => x.class_id === A.classId)).toBe(true);
      for (const p of [A.people.owner, A.people.assistant, A.people.front_desk, B.people.teacher]) {
        const other = await money.teacherWeek(p.client, A.centerId, from).catch(() => null);
        expect(other?.["teacher"] ?? null).toBeNull();
        expect((other?.["sessions"] as unknown[] | undefined) ?? []).toEqual([]);
      }
    }, 60_000);
  });

  it("an anonymous client reads no tenant data", async () => {
    const anon = newClient();
    for (const table of ["centers", "branches", "memberships", "students", "classes"] as const) {
      const { data, error } = await anon.from(table).select("*").limit(1);
      expect(error !== null || (data ?? []).length === 0).toBe(true);
    }
  });
});
