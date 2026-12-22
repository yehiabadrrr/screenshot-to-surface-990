import {
  createFileRoute,
  Navigate,
  Outlet,
  redirect,
  useRouterState,
} from "@tanstack/react-router";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { RotateCcw } from "lucide-react";
import { AppShell } from "@/components/app/shell";
import { Logo } from "@/components/app/logo";
import { Button } from "@/components/ui/button";
import { LedgerProvider } from "@/lib/ledger-store";
import { SaveQueueProvider } from "@/lib/money/save-queue";
import { useAuth, currentSession, displayName, hasGivenName } from "@/lib/auth";
import { DeviceGate } from "@/components/app/device-gate";
import { canOpen, canOpenInDemo, homeFor, routeOf } from "@/lib/access";
import { CenterProvider, useCenter, roleLabel } from "@/lib/center-context";
import { getMyCenters } from "@/lib/api/centers";
import { useAllStudents, errorMessage } from "@/lib/students/queries";
import { toStudent } from "@/lib/students/model";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import {
  DemoModeProvider,
  isDemoMode,
  LOCAL_DEMO_CENTER,
  LOCAL_DEMO_CENTER_ID,
  LOCAL_DEMO_USER,
} from "@/lib/demo-mode";
import { createLocalStudents, StudentSourceProvider } from "@/lib/students/source";
import { useCatalogActions, useCatalogRows } from "@/lib/catalog/queries";
import { buildCatalog } from "@/lib/catalog/model";
import { useI18n } from "@/lib/i18n";
import { useInstallmentCatchUp } from "@/lib/setup/queries";
import { clearDoorCaches } from "@/lib/door/cache";

/**
 * Protected console. Rendered only in the browser (ssr: false) so the guard can read the Supabase session
 * before anything is shown; data itself is protected separately by requireSupabaseAuth + RLS.
 */
export const Route = createFileRoute("/_console")({
  ssr: false,
  beforeLoad: async ({ location }) => {
    if (isDemoMode()) return; // the in-browser demo needs no session (see src/lib/demo-mode.tsx)
    if (!isSupabaseConfigured) throw redirect({ to: "/login" });
    const session = await currentSession();
    if (!session) throw redirect({ to: "/login", search: { redirect: location.href } });
  },
  pendingComponent: ConsoleSplash,
  component: ConsoleLayout,
});

function ConsoleSplash({ label }: { label?: string }) {
  return (
    <div aria-busy="true" className="grid min-h-screen place-items-center bg-background">
      <div className="flex flex-col items-center gap-3 text-sm text-muted-foreground">
        <Logo className="size-10 animate-pulse" />
        {label}
      </div>
    </div>
  );
}

function ConsoleError({ message, retry }: { message: string; retry: () => void }) {
  const { t } = useI18n();
  return (
    <div className="grid min-h-screen place-items-center bg-background px-4">
      <div className="surface max-w-sm p-6 text-center">
        <Logo className="mx-auto size-10" />
        <h1 className="mt-4 font-medium">{t("Markezly could not load your data")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t(message)}</p>
        <Button className="mt-4" onClick={retry}>
          <RotateCcw />
          {t("Try again")}
        </Button>
      </div>
    </div>
  );
}

function ConsoleLayout() {
  const [demo] = useState(isDemoMode);
  return demo ? <DemoConsole /> : <SignedInConsole />;
}

/** The public demo: a local sample center and student store, no Supabase at all. Resets on refresh. */
function DemoConsole() {
  const { t } = useI18n();
  const [source] = useState(() => createLocalStudents(LOCAL_DEMO_CENTER_ID));
  return (
    <DemoModeProvider value>
      <StudentSourceProvider value={source}>
        <CenterProvider
          centers={[LOCAL_DEMO_CENTER]}
          user={{ ...LOCAL_DEMO_USER, name: t(LOCAL_DEMO_USER.name) }}
        >
          <CenterWorkspace />
        </CenterProvider>
      </StudentSourceProvider>
    </DemoModeProvider>
  );
}

function SignedInConsole() {
  const { status, user, isDevice } = useAuth();
  const { t } = useI18n();
  // Where to return after signing in, fixed when the console mounts: while leaving the console the layout briefly
  // sees the new location (/login?redirect=…), and redirecting to that again would nest forever.
  const current = useRouterState({ select: (s) => s.location.href });
  const [here] = useState(current);
  const centers = useQuery({
    queryKey: ["centers", user?.id],
    queryFn: () => getMyCenters(),
    enabled: status === "signedIn",
  });
  if (status === "signedOut") return <Navigate to="/login" search={{ redirect: here }} />;
  if (status !== "signedIn" || !user || centers.isPending)
    return <ConsoleSplash label={t("Loading your center…")} />;
  if (!isDevice && !hasGivenName(user)) return <Navigate to="/login" search={{ redirect: here }} />;
  if (centers.isError)
    return (
      <ConsoleError
        message={errorMessage(centers.error, "Could not load your centers.")}
        retry={() => void centers.refetch()}
      />
    );
  if (!centers.data.length) return <NoCenter device={isDevice} />;
  const device = isDevice ? centers.data[0]! : undefined;
  if (device?.device)
    // A shared front-desk device: nothing opens until someone switches in with their PIN, and that person
    // is the "user" every screen and every entry shows.
    return (
      <DeviceGate centerId={device.center.id} label={device.device.label}>
        {(person) => (
          <CenterProvider
            centers={[device]}
            user={{ id: person.user_id, email: "", name: person.name }}
          >
            <CenterWorkspace />
          </CenterProvider>
        )}
      </DeviceGate>
    );
  return (
    <CenterProvider
      centers={centers.data.filter((c) => !c.device)}
      user={{ id: user.id, email: user.email ?? "", name: displayName(user) }}
    >
      <CenterWorkspace />
    </CenterProvider>
  );
}

/** The center's default language (until the person picks one) and the daily term-fee catch-up. */
function CenterEffects() {
  const { center } = useCenter();
  const { applyCenterLanguage } = useI18n();
  useEffect(() => {
    if (!center.is_demo) applyCenterLanguage(center.default_lang);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [center.id, center.default_lang]);
  useInstallmentCatchUp();
  return null;
}

/** No center (left, deactivated, or a device that was unpaired): drop Door Mode's cached roster, then move on. */
function NoCenter({ device }: { device: boolean }) {
  useEffect(() => clearDoorCaches(), []);
  return <Navigate to={device ? "/device" : "/onboarding"} />;
}

/** Screens follow the role (src/lib/access.ts, mirroring RLS): anything else goes to the role's home. */
function RoleGuard({ children }: { children: ReactNode }) {
  const { role, center } = useCenter();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const allowed = center.is_demo ? canOpenInDemo : canOpen;
  // Only console paths: while leaving the console (e.g. to /device) the old layout briefly sees the new path.
  if (routeOf(path) && !allowed(role, path)) return <Navigate to={homeFor(role)} replace />;
  return <>{children}</>;
}

/**
 * Loads the active center's persistent students and, for customer centers, its persisted catalog (classes,
 * teachers, enrollments), then mounts the ledger around them. The Demo Center uses the sample catalog.
 */
function CenterWorkspace() {
  const { center, branches, user, role } = useCenter();
  const { t } = useI18n();
  const q = useAllStudents(center.id);
  const cat = useCatalogRows(center.id, !center.is_demo && !isDemoMode());
  const catalogActions = useCatalogActions(center.id);
  const catalog = useMemo(
    () => (cat.data && q.data ? buildCatalog(cat.data, branches, q.data) : undefined),
    [cat.data, q.data, branches],
  );
  const students = useMemo(() => {
    const names = new Map(branches.map((b) => [b.id, b.name]));
    return (q.data ?? []).map((row) => {
      const st = toStudent(row, (id) => names.get(id) ?? "—");
      // Customer centers: classes come from active enrollments, never from class_codes.
      return catalog ? { ...st, classIds: catalog.classCodesByStudent.get(row.id) ?? [] } : st;
    });
  }, [q.data, branches, catalog]);
  if (q.isPending || cat.isLoading) return <ConsoleSplash label={t("Loading students…")} />;
  if (cat.isError)
    return (
      <ConsoleError
        message={errorMessage(cat.error, "Could not load classes and teachers.")}
        retry={() => void cat.refetch()}
      />
    );
  if (q.isError)
    return (
      <ConsoleError
        message={errorMessage(q.error, "Could not load students.")}
        retry={() => void q.refetch()}
      />
    );
  const workspace = (
    <LedgerProvider
      key={`${center.id}:${user.id}`}
      students={students}
      demo={center.is_demo}
      currentUser={{ name: user.name, role: roleLabel[role] }}
      catalog={catalog}
      catalogActions={catalogActions}
    >
      <CenterEffects />
      <AppShell>
        <RoleGuard>
          <Outlet />
        </RoleGuard>
      </AppShell>
    </LedgerProvider>
  );
  // Real centers save money and attendance to Supabase through the save queue; the Demo Center and /demo keep
  // them in this tab.
  return center.is_demo || isDemoMode() ? (
    workspace
  ) : (
    <SaveQueueProvider
      key={`${center.id}:${user.id}`}
      centerId={center.id}
      userId={user.id}
      by={user.name}
    >
      {workspace}
    </SaveQueueProvider>
  );
}
