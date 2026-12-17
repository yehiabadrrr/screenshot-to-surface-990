import type { CenterProgress, MembershipRole } from "@/lib/supabase/types";

type Step = { done: keyof CenterProgress; label: string; to: string };

/** What each role does on its first day, in order. Done when center_progress says so. */
export const CHECKLIST: Record<MembershipRole, Step[]> = {
  owner: [
    { done: "setup_done", label: "Tell us how your center works", to: "/setup" },
    { done: "has_teacher", label: "Add your first teacher", to: "/teachers" },
    { done: "has_class", label: "Add your first class", to: "/classes" },
    { done: "has_student", label: "Add your first student", to: "/students" },
    { done: "has_staff", label: "Invite someone from your team", to: "/members" },
    { done: "has_attendance", label: "Check in your first student", to: "/attendance" },
    { done: "has_payment", label: "Take your first payment", to: "/students" },
  ],
  accountant: [
    { done: "has_class", label: "Add your first class", to: "/classes" },
    { done: "has_payment", label: "Take your first payment", to: "/students" },
  ],
  front_desk: [
    { done: "has_student", label: "Add your first student", to: "/students" },
    { done: "has_attendance", label: "Check in your first student", to: "/attendance" },
    { done: "has_payment", label: "Take your first payment", to: "/students" },
  ],
  teacher: [{ done: "has_attendance", label: "Check in your first student", to: "/attendance" }],
  assistant: [{ done: "has_attendance", label: "Check in your first student", to: "/attendance" }],
};
