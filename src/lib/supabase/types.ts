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
  /** Small embedded image (data:image/…;base64), resized in the browser. */
  logo_data: string | null;
  /** Language for people who have not chosen one in their browser. */
  default_lang: "ar" | "en";
  /** Setup wizard answers: the defaults for new classes and teachers. */
  preset_billing: BillingPreset | null;
  preset_pay: PayPreset | null;
  setup_done_at: string | null;
  created_by: string | null;
  created_at: string;
};
export type BillingPreset = "per_session" | "monthly" | "package" | "term";
export type PayPreset = "percentage" | "per_present_student" | "per_session" | "room_rent";
export type CenterUpdateRow = Partial<
  Pick<
    CenterRow,
    "name" | "logo_data" | "default_lang" | "preset_billing" | "preset_pay" | "setup_done_at"
  >
>;
export type BranchRow = { id: string; center_id: string; name: string; created_at: string };
export type MembershipRow = {
  id: string;
  center_id: string;
  user_id: string;
  role: MembershipRole;
  /** A shared front-desk device (always role front_desk). */
  is_device: boolean;
  device_label: string | null;
  deactivated_at: string | null;
  created_at: string;
};
export type StaffRole = Exclude<MembershipRole, "owner">;
/** jsonb from invitation_preview. */
export type InvitationPreview = {
  state: "open" | "expired" | "used" | "revoked" | "pending_approval" | "joined" | "not_found";
  center_name?: string;
  role?: StaffRole;
  display_name?: string | null;
  teacher_name?: string | null;
  needs_approval?: boolean;
};
export type InvitationListRow = {
  id: string;
  role: StaffRole;
  phone: string | null;
  display_name: string | null;
  teacher_id: string | null;
  teacher_name: string | null;
  token: string;
  needs_approval: boolean;
  created_at: string;
  expires_at: string;
  accepted_at: string | null;
  accepted_by_name: string | null;
  approved_at: string | null;
  rejected_at: string | null;
  revoked_at: string | null;
};
export type StaffListRow = {
  user_id: string;
  role: MembershipRole;
  name: string;
  phone: string | null;
  is_device: boolean;
  device_label: string | null;
  has_pin: boolean;
  teacher_names: string[];
  teacher_ids: string[];
  joined_at: string;
  /** Set when the owner deactivated this person or device; their history stays. */
  deactivated_at: string | null;
};
export type DeviceStaffRow = { user_id: string; name: string; role: MembershipRole };
export type ActivePersonRow = DeviceStaffRow & { expires_at: string };
export type SwitchResult =
  | { ok: true; user_id: string; name: string }
  | {
      ok: false;
      reason: "no_pin" | "wrong_pin" | "locked";
      attempts_left?: number;
      locked_until?: string;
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
  /** Present when read from the student_list view (current balance, piastres). */
  balance_piastres?: number;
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

export type RuleKind = "monthly" | "per_session" | "package" | "term";
/** The app's pay models (CompensationModel in src/lib/money-engine.ts). */
export type PayModel = "monthly" | "per_session" | "per_student" | "percentage" | "room_rent";
/** The same models as stored in teacher_pay_rules.kind. */
export type PayRuleKind =
  "fixed_monthly" | "per_session" | "per_present_student" | "percentage" | "room_rent";
/** Billing-rule columns shared by classes (required) and enrollments (all null = use the class rule). Money in piastres. */
export type RuleColumns = {
  rule_kind: RuleKind | null;
  fee_piastres: number | null;
  session_rate_piastres: number | null;
  charge_no_show: boolean | null;
  package_sessions: number | null;
  package_price_piastres: number | null;
  count_no_show: boolean | null;
  term_price_piastres: number | null;
  term_installments: number | null;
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
  /** The teacher's last day (set when deactivated); fixed monthly pay stops after that month. */
  left_on: string | null;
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
  /** 1, 2, … per teacher (step 7): versions are never edited; the latest effective one is in force. */
  version: number;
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
export type ExtraKind = "booklet" | "exam_fee" | "registration_fee" | "other";
export type ExtraRow = {
  id: string;
  center_id: string;
  kind: ExtraKind;
  name: string;
  price_piastres: number;
  class_id: string | null;
  active: boolean;
  created_at: string;
  updated_at: string;
};
export type CenterProgress = {
  setup_done: boolean;
  has_teacher: boolean;
  has_class: boolean;
  has_student: boolean;
  has_staff: boolean;
  has_attendance: boolean;
  has_payment: boolean;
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
      centers: Table<CenterRow, never, CenterUpdateRow>;
      branches: Table<BranchRow, { center_id: string; name: string }, { name?: string }>;
      memberships: Table<MembershipRow, never, never>;
      students: Table<StudentRow, StudentInsertRow, StudentUpdateRow>;
      teachers: Table<TeacherTableRow, Partial<TeacherTableRow>, Partial<TeacherTableRow>>;
      teacher_pay_rules: Table<
        TeacherPayRuleRow,
        Omit<Partial<TeacherPayRuleRow>, "version">,
        never
      >;
      classes: Table<ClassRow, Partial<ClassRow>, Partial<ClassRow>>;
      class_schedules: Table<ScheduleRow, Partial<ScheduleRow>, Partial<ScheduleRow>>;
      enrollments: Table<EnrollmentRow, Partial<EnrollmentRow>, Partial<EnrollmentRow>>;
      extras: Table<
        ExtraRow,
        Pick<ExtraRow, "center_id" | "kind" | "name" | "price_piastres"> &
          Partial<Pick<ExtraRow, "id" | "class_id" | "active">>,
        Partial<Pick<ExtraRow, "kind" | "name" | "price_piastres" | "class_id" | "active">>
      >;
    };
    Views: Record<never, never>;
    Functions: {
      create_center: { Args: { p_name: string; p_branches: string[] }; Returns: string };
      is_center_member: { Args: { p_center: string }; Returns: boolean };
      has_center_role: { Args: { p_center: string; p_roles: string[] }; Returns: boolean };
      cairo_today: { Args: Record<string, never>; Returns: string };
      create_invitation: {
        Args: {
          p_center: string;
          p_role: StaffRole;
          p_phone: string | null;
          p_name: string | null;
          p_teacher: string | null;
        };
        Returns: { id: string; token: string }[];
      };
      invitation_preview: { Args: { p_token: string }; Returns: InvitationPreview };
      accept_invitation: {
        Args: { p_token: string };
        Returns: { status: "joined" | "pending_approval"; center_id: string };
      };
      approve_invitation: { Args: { p_invitation: string }; Returns: undefined };
      reject_invitation: { Args: { p_invitation: string }; Returns: undefined };
      revoke_invitation: { Args: { p_invitation: string }; Returns: undefined };
      list_invitations: { Args: { p_center: string }; Returns: InvitationListRow[] };
      center_staff: { Args: { p_center: string }; Returns: StaffListRow[] };
      set_member_role: {
        Args: { p_center: string; p_user: string; p_role: StaffRole; p_teacher?: string | null };
        Returns: undefined;
      };
      deactivate_member: { Args: { p_center: string; p_user: string }; Returns: undefined };
      reactivate_member: { Args: { p_center: string; p_user: string }; Returns: undefined };
      center_progress: { Args: { p_center: string }; Returns: CenterProgress[] };
      post_due_installments: { Args: { p_center: string }; Returns: number };
      set_my_pin: { Args: { p_center: string; p_pin: string }; Returns: undefined };
      has_my_pin: { Args: { p_center: string }; Returns: boolean };
      create_device_pairing: { Args: { p_center: string; p_label: string }; Returns: string };
      claim_device: { Args: { p_code: string }; Returns: string };
      device_staff: { Args: { p_center: string }; Returns: DeviceStaffRow[] };
      switch_staff: {
        Args: { p_center: string; p_user: string; p_pin: string };
        Returns: SwitchResult;
      };
      lock_device: { Args: Record<string, never>; Returns: undefined };
      device_active_person: { Args: Record<string, never>; Returns: ActivePersonRow[] };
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
