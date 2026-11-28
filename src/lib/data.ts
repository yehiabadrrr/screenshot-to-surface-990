import type { CompensationModel } from "./finance";
import { teacherPayout } from "./finance";
import type { BillingRule } from "./billing";
import { centerProfile } from "./center-config";
import { pounds } from "./money";

let seed = 42;
const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)]!;

export const branches = centerProfile.branches;
export type Branch = (typeof branches)[number];

const first = [
  "Youssef",
  "Omar",
  "Mariam",
  "Malak",
  "Ahmed",
  "Nour",
  "Hana",
  "Ali",
  "Salma",
  "Karim",
  "Farida",
  "Mostafa",
  "Jana",
  "Hamza",
  "Laila",
  "Adham",
  "Rana",
  "Seif",
  "Habiba",
  "Ziad",
  "Judy",
  "Marwan",
  "Tasneem",
  "Yassin",
  "Retaj",
  "Khaled",
  "Logy",
  "Mohamed",
  "Aya",
  "Hussein",
];
const last = [
  "Mahmoud",
  "Hassan",
  "Ibrahim",
  "El-Sayed",
  "Abdelrahman",
  "Farouk",
  "Mansour",
  "Saleh",
  "Fathy",
  "Ragab",
  "Shawky",
  "Naguib",
  "Zaki",
  "Gamal",
  "Hegazy",
  "Soliman",
  "Tawfik",
  "Badawy",
];
const phone = () =>
  `01${pick(["0", "1", "2", "5"])}${String(Math.floor(rnd() * 1e8)).padStart(8, "0")}`;

export interface Teacher {
  id: string;
  name: string;
  subject: string;
  phone: string;
  branch: string;
  model: CompensationModel;
  sessions: number;
  attending: number;
  attendance: number;
}
const teacherSeed: [string, string, CompensationModel][] = [
  ["Dr. Hesham Abdelaziz", "Physics", { type: "percentage", percent: 40 }],
  ["Mona El-Sherif", "Chemistry", { type: "percentage", percent: 35 }],
  ["Tarek Fawzy", "Mathematics", { type: "per_student", amount: 45 }],
  ["Rasha Kamel", "Biology", { type: "per_session", amount: 650 }],
  ["Ahmed Galal", "Arabic", { type: "per_student", amount: 35 }],
  ["Sarah Mitchell", "IELTS", { type: "monthly", amount: 14000 }],
  ["Nermeen Adel", "English", { type: "per_session", amount: 500 }],
  ["Walid Samir", "French", { type: "monthly", amount: 11000 }],
  ["Amr Lotfy", "Mathematics", { type: "percentage", percent: 45 }],
  ["Dina Mourad", "German", { type: "per_session", amount: 550 }],
  ["Hossam Reda", "History", { type: "per_student", amount: 30 }],
  ["Ingy Wahba", "English", { type: "monthly", amount: 9500 }],
];
// Sample amounts are written in pounds and stored in piastres.
export const teachers: Teacher[] = teacherSeed.map(([name, subject, model], i) => ({
  id: `T-${101 + i}`,
  name,
  subject,
  model: model.type === "percentage" ? model : { ...model, amount: pounds(model.amount) },
  phone: phone(),
  branch: branches[i % 3]!,
  sessions: 10 + Math.floor(rnd() * 10),
  attending: 120 + Math.floor(rnd() * 160),
  attendance: 90 + Math.floor(rnd() * 10),
}));
/** Monthly payable. `collected` = gross collections for the teacher's classes in the period (from the ledger). */
export const payableOf = (t: Teacher, collected: number) =>
  teacherPayout(t.model, {
    sessions: t.sessions,
    attendingStudentSessions: t.attending,
    collectedTuition: collected,
  });

export interface ClassItem {
  id: string;
  name: string;
  kind: "Tutoring" | "Language course";
  teacherId: string;
  branch: string;
  days: string;
  time: string;
  capacity: number;
  enrolled: number;
  fee: number;
  revenue: number;
  attendance: number;
  /** Default billing rule for enrollments in this class. */ rule: BillingRule;
}
const classSeed: [string, number, ClassItem["kind"], number][] = [
  ["Physics · Thanaweya 3", 0, "Tutoring", 450],
  ["Physics · Thanaweya 2", 0, "Tutoring", 400],
  ["Chemistry · Thanaweya 3", 1, "Tutoring", 450],
  ["Math · Thanaweya 3 (Pure)", 2, "Tutoring", 420],
  ["Math · Prep 3", 8, "Tutoring", 300],
  ["Biology · Thanaweya 3", 3, "Tutoring", 420],
  ["Arabic · Thanaweya 3", 4, "Tutoring", 350],
  ["IELTS Academic · Band 7", 5, "Language course", 2800],
  ["General English B1", 6, "Language course", 1600],
  ["French A2", 7, "Language course", 1700],
  ["Math · Thanaweya 1", 8, "Tutoring", 320],
  ["German A1", 9, "Language course", 1800],
  ["History · Thanaweya 3", 10, "Tutoring", 300],
  ["English Conversation", 11, "Language course", 1400],
  ["Chemistry · Thanaweya 2", 1, "Tutoring", 380],
  ["Kids English · Level 2", 11, "Language course", 1200],
  ["Physics · Prep 3", 0, "Tutoring", 280],
  ["IELTS General", 5, "Language course", 2500],
];
/** Demo rule mix: most classes monthly, some per attended session, some prepaid packages. */
const PER_SESSION = new Set(["C-205", "C-213", "C-217"]);
const PACKAGE: Record<string, { sessions: number; price: number }> = {
  "C-214": { sessions: 8, price: 1200 },
  "C-218": { sessions: 12, price: 3000 },
};
/** `fee` in pounds; the rule is in piastres. */
function defaultRule(id: string, fee: number): BillingRule {
  if (PER_SESSION.has(id))
    return {
      kind: "per_session",
      rate: pounds(Math.round(((fee / 8) * 1.25) / 5) * 5),
      chargeNoShow: false,
    };
  const p = PACKAGE[id];
  if (p)
    return { kind: "package", sessions: p.sessions, price: pounds(p.price), countNoShow: true };
  return { kind: "monthly", fee: pounds(fee) };
}
const dayOpts = ["Sat · Tue", "Sun · Wed", "Mon · Thu", "Sat · Wed", "Fri"];
const timeOpts = ["3:00 PM", "4:30 PM", "6:00 PM", "7:30 PM", "9:00 PM"];
export const classes: ClassItem[] = classSeed.map(([name, ti, kind, fee], i) => {
  const capacity = kind === "Tutoring" ? 30 : 14;
  const enrolled = Math.max(6, capacity - Math.floor(rnd() * 10));
  return {
    id: `C-${201 + i}`,
    name,
    kind,
    rule: defaultRule(`C-${201 + i}`, fee),
    teacherId: teachers[ti]!.id,
    branch: teachers[ti]!.branch,
    days: dayOpts[i % 5]!,
    time: timeOpts[(i * 2) % 5]!,
    capacity,
    enrolled,
    fee: pounds(fee),
    revenue: pounds(enrolled * fee),
    attendance: 84 + Math.floor(rnd() * 15),
  };
});

export interface Student {
  id: string;
  name: string;
  phone: string;
  guardian: string;
  guardianPhone: string;
  classIds: string[];
  /** Recorded attendance rate (%), or null when none is recorded. */ attendance: number | null;
  status: "Active" | "Paused" | "Inactive";
  branch: string;
  grade: string;
  joined: string;
}
export const students: Student[] = Array.from({ length: 300 }, (_, i) => {
  const ln = pick(last);
  const cls = [pick(classes)];
  if (rnd() > 0.55) cls.push(pick(classes));
  const ids = [...new Set(cls.map((c) => c.id))];
  const status: Student["status"] = i < 284 ? "Active" : i < 292 ? "Paused" : "Inactive";
  return {
    id: `S-${String(1001 + i)}`,
    name: `${pick(first)} ${ln}`,
    phone: phone(),
    guardian: `${pick(["Mohamed", "Ahmed", "Hany", "Sherif", "Amal", "Rania", "Ashraf", "Ehab"])} ${ln}`,
    guardianPhone: phone(),
    classIds: ids,
    attendance: 70 + Math.floor(rnd() * 30),
    status,
    branch: classes.find((c) => c.id === ids[0])!.branch,
    grade: pick(["Thanaweya 3", "Thanaweya 2", "Thanaweya 1", "Prep 3", "Adult"]),
    joined: `2026-${String(1 + Math.floor(rnd() * 10)).padStart(2, "0")}-${String(1 + Math.floor(rnd() * 27)).padStart(2, "0")}`,
  };
});

/** Demo students renamed by the uniqueness pass below (original seed name → current name). The Demo Center seed keeps `from`; a later migration applies `to`. */
export const demoRenames: { id: string; from: string; to: string }[] = [];
// Keep demo names unique: a duplicate takes the next unused first name with the same surname (no extra rnd() calls, so all other seed data is unchanged).
{
  const used = new Set<string>();
  for (const s of students) {
    const [fn, ...rest] = s.name.split(" ");
    const ln = rest.join(" ");
    let i = first.indexOf(fn!);
    for (let n = 0; used.has(s.name) && n < first.length; n++) {
      i = (i + 1) % first.length;
      s.name = `${first[i]} ${ln}`;
    }
    if (s.name !== `${fn} ${ln}`) demoRenames.push({ id: s.id, from: `${fn} ${ln}`, to: s.name });
    used.add(s.name);
  }
}

export const studentById = (id: string) => students.find((s) => s.id === id);
export const teacherById = (id: string) => teachers.find((t) => t.id === id)!;
export const classById = (id: string) => classes.find((c) => c.id === id)!;

/** Operational attendance history (not financial; not branch-filtered in the demo). */
export const attendanceHistory = [
  { m: "2026-06", attendance: 89.2 },
  { m: "2026-07", attendance: 90.1 },
  { m: "2026-08", attendance: 88.4 },
  { m: "2026-09", attendance: 91.3 },
  { m: "2026-10", attendance: 92.0 },
  { m: "2026-11", attendance: 92.6 },
];

export const staff = {
  owner: centerProfile.currentUser.name,
  frontDesk: "Reem Adel",
  accountant: "Karim Samy",
};

/** Per-enrollment overrides (`studentId|classId`). A few Physics T3 students pay per session. */
export const seedEnrollmentRules: Record<string, BillingRule> = Object.fromEntries(
  students
    .filter((s) => s.classIds.includes("C-201") && s.status === "Active")
    .filter((_, i) => i % 6 === 0)
    .map((s) => [
      `${s.id}|C-201`,
      { kind: "per_session", rate: pounds(70), chargeNoShow: true } satisfies BillingRule,
    ]),
);
export const enrollmentKey = (studentId: string, classId: string) => `${studentId}|${classId}`;
/** Billing switched from monthly to session-based rules on this date (demo history). */
export const SESSION_BILLING_SINCE = "2026-10-01";
