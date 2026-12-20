import type { MembershipRole } from "@/lib/supabase/types";

/**
 * Which console screens each role may open. Mirrors the RLS rules (supabase/migrations): the database is the
 * real boundary; this keeps people away from screens whose data they cannot read.
 *
 *  owner               everything, and the only role that manages members (RLS: center_staff, set_member_role)
 *  accountant          everything but members
 *  front_desk          Door Mode (home), students, classes, attendance, guardian messages; no overview or finance totals
 *                      (reports), no teachers or payouts. A shared front-desk device is always front_desk.
 *  teacher             their own week and statements (/me, home), attendance and their own classes (RLS returns only
 *                      those); never another teacher's pay
 *  assistant           attendance for their teacher's classes; class prices are hidden from them, so no
 *                      Classes screen (they read the price-free class_directory / class_roster views)
 *
 * Door Mode (/door) needs the roster with prices and balances and collects money: door_snapshot returns data only
 * to owner, accountant and front_desk, and door_check_in records payments only for them (ledger_insert policy).
 */
export const CONSOLE_ROUTES = [
  "/me",
  "/door",
  "/overview",
  "/students",
  "/classes",
  "/attendance",
  "/finance",
  "/teachers",
  "/reports",
  "/communications",
  "/members",
  "/settings",
] as const;
export type ConsoleRoute = (typeof CONSOLE_ROUTES)[number];

const ACCESS: Record<MembershipRole, readonly ConsoleRoute[]> = {
  owner: CONSOLE_ROUTES.filter((r) => r !== "/me"),
  accountant: CONSOLE_ROUTES.filter((r) => r !== "/members" && r !== "/me"),
  front_desk: ["/door", "/students", "/classes", "/attendance", "/communications", "/settings"],
  assistant: ["/attendance", "/settings"],
  teacher: ["/me", "/attendance", "/classes", "/settings"],
};

/** The console section a path belongs to ("/students/S-1001" → "/students"), or null outside the console. */
export function routeOf(path: string): ConsoleRoute | null {
  return CONSOLE_ROUTES.find((r) => path === r || path.startsWith(`${r}/`)) ?? null;
}

export const canOpen = (role: MembershipRole, path: string) => {
  const route = routeOf(path);
  return route !== null && ACCESS[role].includes(route);
};

/** The demo shows a teacher's own page to anyone ("Viewing as" a sample teacher); nowhere else. */
export const canOpenInDemo = (role: MembershipRole, path: string) =>
  canOpen(role, path) || routeOf(path) === "/me";

/** Where a role lands after sign-in, and when it opens a screen it may not see. */
export const homeFor = (role: MembershipRole): ConsoleRoute =>
  role === "owner" || role === "accountant"
    ? "/overview"
    : role === "front_desk"
      ? "/door"
      : role === "teacher"
        ? "/me"
        : "/attendance";

/** Owners manage staff, invitations and devices. Teachers may invite their own assistant. */
export const canManageStaff = (role: MembershipRole) => role === "owner";
export const canInviteAssistant = (role: MembershipRole) => role === "teacher";
/** People who can switch in on a shared front-desk device, and therefore have a PIN. */
export const usesPin = (role: MembershipRole) =>
  role === "owner" || role === "accountant" || role === "front_desk";
