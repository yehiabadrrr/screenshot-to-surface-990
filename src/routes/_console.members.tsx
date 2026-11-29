import { createFileRoute, Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Info, MonitorSmartphone, Users } from "lucide-react";
import { PageHeader } from "@/components/app/ui";
import { StaffSection } from "@/components/app/staff-settings";
import { useDevice } from "@/components/app/device-gate";
import { useCenter } from "@/lib/center-context";
import { useDemoMode } from "@/lib/demo-mode";
import { useI18n } from "@/lib/i18n";
import { pageHead } from "@/lib/head";

export const Route = createFileRoute("/_console/members")({
  head: pageHead("Members", "Staff, roles, invitations and front-desk devices in Markazly."),
  component: Page,
});

/** Owner: everyone in the center. People are deactivated, never deleted: what they recorded keeps their name. */
function Page() {
  const { t } = useI18n();
  const { center } = useCenter();
  const publicDemo = useDemoMode();
  const device = useDevice();
  const personal = !publicDemo && !device && !center.is_demo;
  const section = (title: string, hint: string, body: ReactNode) => (
    <section className="surface grid gap-5 p-5 md:grid-cols-[15rem_minmax(0,1fr)] md:p-6">
      <div>
        <div className="flex items-center gap-2">
          {title === t("Front-desk devices") ? (
            <MonitorSmartphone className="size-4 text-muted-foreground" />
          ) : (
            <Users className="size-4 text-muted-foreground" />
          )}
          <h2 className="text-section-title font-medium">{title}</h2>
        </div>
        <p className="mt-1.5 text-xs text-muted-foreground">{hint}</p>
      </div>
      <div className="min-w-0">{body}</div>
    </section>
  );
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader subtitle={t("Invite, change roles, deactivate. Nobody is deleted.")} />
      {personal ? (
        <div className="space-y-5">
          <StaffSection section={section} />
        </div>
      ) : (
        <div className="surface flex items-start gap-3 p-5 text-sm">
          <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div>
            <div className="font-medium">
              {t(device ? "Manage members from your own account" : "Members of the demo center")}
            </div>
            <p className="mt-1 text-muted-foreground">
              {t(
                device
                  ? "This is a shared front-desk device. Open Markazly on your own phone or computer to invite or change staff."
                  : "In your own center you invite staff by WhatsApp, change their roles and deactivate them here.",
              )}
            </p>
            {!device && (
              <Link to="/settings" className="mt-2 inline-block text-brand hover:underline">
                {t("Settings")}
              </Link>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
