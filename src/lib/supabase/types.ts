/**
 * Database types for the tables created in supabase/migrations. Kept by hand until the schema grows;
 * regenerate with `supabase gen types typescript --linked > src/lib/supabase/types.ts` once the CLI is in use.
 */
export type MembershipRole = "owner" | "accountant" | "front_desk" | "assistant" | "teacher";
export type StudentStatus = "Active" | "Paused" | "Inactive";

type Table<Row, Insert, Update> = { Row: Row; Insert: Insert; Update: Update; Relationships: [] };

export type CenterRow = {
  id: string;
  name: string;
  is_demo: boolean;
  next_student_number: number;
  created_by: string | null;
  created_at: string;
};
export type BranchRow = { id: string; center_id: string; name: string; created_at: string };
export type MembershipRow = {
  id: string;
  center_id: string;
  user_id: string;
  role: MembershipRole;
  created_at: string;
};
export type StudentRow = {
  id: string;
  center_id: string;
  branch_id: string;
  student_code: string;
  name: string;
  phone: string;
  guardian_name: string | null;
  guardian_phone: string | null;
  grade: string;
  status: StudentStatus;
  joined_on: string;
  class_codes: string[];
  created_by: string | null;
  created_at: string;
  updated_at: string;
};
export type StudentInsertRow = {
  center_id: string;
  branch_id: string;
  name: string;
  phone: string;
  grade: string;
  guardian_name?: string | null;
  guardian_phone?: string | null;
  status?: StudentStatus;
  joined_on?: string;
  class_codes?: string[];
};
export type StudentUpdateRow = Partial<
  Pick<
    StudentRow,
    | "branch_id"
    | "name"
    | "phone"
    | "guardian_name"
    | "guardian_phone"
    | "grade"
    | "status"
    | "class_codes"
  >
>;

export type RuleKind = "monthly" | "per_session" | "package";
/** The app's pay models (CompensationModel in src/lib/finance.ts). */
export type PayModel = "monthly" | "per_session" | "per_student" | "percentage";
/** The same models as stored in teacher_pay_rules.kind. */
export type PayRuleKind = "fixed_monthly" | "per_session" | "per_present_student" | "percentage";
/** Billing-rule columns shared by classes (required) and enrollments (all null = use the class rule). Money in piastres. */
export type RuleColumns = {
  rule_kind: RuleKind | null;
  fee_piastres: number | null;
  session_rate_piastres: number | null;
  charge_no_show: boolean | null;
  package_sessions: number | null;
  package_price_piastres: number | null;
  count_no_show: boolean | null;
};
/** The teachers table. */
export type TeacherTableRow = {
  id: string;
  center_id: string;
  branch_id: string | null;
  user_id: string | null;
  name: string;
  subject: string;
  phone: string | null;
  active: boolean;
  created_at: string;
  updated_at: string;
};
export type TeacherPayRuleRow = {
  id: string;
  center_id: string;
  teacher_id: string;
  kind: PayRuleKind;
  amount_piastres: number | null;
  percent: number | null;
  effective_from: string;
  created_at: string;
};
/** A teacher with the pay rule in force today, as the catalog layer returns it (src/lib/api/catalog.ts). */
export type TeacherRow = TeacherTableRow & {
  pay_model: PayModel;
  /** Piastres. */
  pay_amount: number | null;
  pay_percent: number | null;
};
export type ClassRow = RuleColumns & {
  id: string;
  center_id: string;
  branch_id: string;
  teacher_id: string | null;
  class_code: string;
  name: string;
  subject: string;
  grade: string;
  kind: "Tutoring" | "Language course";
  capacity: number;
  rule_kind: RuleKind;
  active: boolean;
  created_at: string;
  updated_at: string;
};
export type ScheduleRow = {
  id: string;
  center_id: string;
  class_id: string;
  weekday: number;
  start_time: string;
  duration_minutes: number;
};
export type EnrollmentRow = RuleColumns & {
  id: string;
  center_id: string;
  student_id: string;
  class_id: string;
  status: "active" | "ended";
  started_on: string;
  ended_on: string | null;
  created_at: string;
  updated_at: string;
};

export type Database = {
  public: {
    Tables: {
      centers: Table<CenterRow, never, { name?: string }>;
      branches: Table<BranchRow, { center_id: string; name: string }, { name?: string }>;
      memberships: Table<
        MembershipRow,
        { center_id: string; user_id: string; role?: MembershipRole },
        { role?: MembershipRole }
      >;
      students: Table<StudentRow, StudentInsertRow, StudentUpdateRow>;
      teachers: Table<TeacherTableRow, Partial<TeacherTableRow>, Partial<TeacherTableRow>>;
      teacher_pay_rules: Table<
        TeacherPayRuleRow,
        Partial<TeacherPayRuleRow>,
        Partial<Pick<TeacherPayRuleRow, "kind" | "amount_piastres" | "percent">>
      >;
      classes: Table<ClassRow, Partial<ClassRow>, Partial<ClassRow>>;
      class_schedules: Table<ScheduleRow, Partial<ScheduleRow>, Partial<ScheduleRow>>;
      enrollments: Table<EnrollmentRow, Partial<EnrollmentRow>, Partial<EnrollmentRow>>;
    };
    Views: Record<never, never>;
    Functions: {
      create_center: { Args: { p_name: string; p_branches: string[] }; Returns: string };
      is_center_member: { Args: { p_center: string }; Returns: boolean };
      has_center_role: { Args: { p_center: string; p_roles: string[] }; Returns: boolean };
      cairo_today: { Args: Record<string, never>; Returns: string };
      replace_class_schedule: {
        Args: {
          p_class: string;
          p_slots: { weekday: number; start: string; durationMinutes?: number }[];
        };
        Returns: undefined;
      };
    };
    Enums: Record<never, never>;
    CompositeTypes: Record<never, never>;
  };
};
