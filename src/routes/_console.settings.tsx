import { createFileRoute } from "@tanstack/react-router";
import type { ReactNode } from "react";
import {
  Building2,
  MapPin,
  Languages,
  Palette,
  Database,
  Lock,
  Sun,
  Moon,
  Check,
} from "lucide-react";
import { PageHeader, Avatar, Pill } from "@/components/app/ui";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useI18n, type Lang } from "@/lib/i18n";
import { useTheme, type Theme } from "@/lib/theme";
import { pageHead } from "@/lib/head";
import { initials } from "@/lib/center-config";
import { useCenter, roleLabel } from "@/lib/center-context";
import { cn } from "@/lib/utils";
import { useDemoMode } from "@/lib/demo-mode";
import { useDevice } from "@/components/app/device-gate";
import { canInviteAssistant, canManageStaff, usesPin } from "@/lib/access";
import { AssistantInviteSection, PinSection, StaffSection } from "@/components/app/staff-settings";
import { KeyRound, Users } from "lucide-react";

export const Route = createFileRoute("/_console/settings")({
  head: pageHead(
    "Settings",
    "Read-only demo center profile, branches, language and appearance in Markazly.",
  ),
  component: Page,
});

function Page() {
  const { t, lang, setLang } = useI18n();
  const { theme, setTheme } = useTheme();
  const { center, branchNames, user, role } = useCenter();
  const publicDemo = useDemoMode();
  const device = useDevice();
  // Staff, invitations and PINs need a real signed-in account (not the public demo, not a shared device).
  const personal = !publicDemo && !device && !center.is_demo;
  const section = (icon: typeof Building2) => (title: string, hint: string, body: ReactNode) => (
    <Section icon={icon} title={title} hint={hint}>
      {body}
    </Section>
  );
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        subtitle={t(center.is_demo || publicDemo ? "Read-only · demo data" : "Read-only")}
      />
      <div className="space-y-5">
        <Section
          icon={Building2}
          title={t("Center profile")}
          hint={t("Shown across Markazly. Editing needs saved data, which isn't set up yet.")}
          locked
        >
          <div className="mb-5 flex items-center gap-4">
            <span className="grid size-14 place-items-center rounded-xl border bg-muted text-lg font-medium text-muted-foreground">
              {initials(center.name)}
            </span>
            <div>
              <bdi className="block text-lg font-medium">{center.name}</bdi>
              <div className="text-xs text-muted-foreground">
                {t("{n} branches", { n: branchNames.length })}
              </div>
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <ReadOnly id="center-name" label={t("Center name")} value={center.name} />
            <div className="space-y-1.5">
              <Label htmlFor="current-user">{t("Current user")}</Label>
              <div className="flex items-center gap-2.5 rounded-md border bg-muted/40 px-3 py-1.5">
                <Avatar name={user.name} size="sm" />
                <div className="min-w-0">
                  <bdi id="current-user" className="block truncate text-sm font-medium">
                    {user.name}
                  </bdi>
                  <div className="text-meta text-muted-foreground">{t(roleLabel[role])}</div>
                </div>
              </div>
            </div>
          </div>
        </Section>

        {personal && canManageStaff(role) && <StaffSection section={section(Users)} />}
        {personal && canInviteAssistant(role) && (
          <AssistantInviteSection section={section(Users)} />
        )}
        {personal && usesPin(role) && <PinSection section={section(KeyRound)} />}

        <Section
          icon={MapPin}
          title={t("Branches")}
          hint={t("Every financial figure can be filtered by branch.")}
          locked
        >
          <ul className="grid gap-3 sm:grid-cols-3">
            {branchNames.map((b) => (
              <li key={b} className="flex items-center gap-2.5 rounded-lg border px-3 py-2.5">
                <MapPin className="size-4 text-muted-foreground" />
                <bdi className="text-sm font-medium">{t(b)}</bdi>
              </li>
            ))}
          </ul>
        </Section>

        <Section
          icon={Languages}
          title={t("Language")}
          hint={t("Switches immediately. Arabic uses right-to-left layout; names stay as entered.")}
        >
          <div role="radiogroup" aria-label={t("Language")} className="grid gap-3 sm:grid-cols-2">
            {(
              [
                ["en", "English", "LTR · English interface"],
                ["ar", "العربية", "RTL · واجهة عربية"],
              ] as const
            ).map(([value, label, hint]) => (
              <Choice
                key={value}
                selected={lang === value}
                onSelect={() => setLang(value as Lang)}
                title={label}
                hint={hint}
              />
            ))}
          </div>
        </Section>

        <Section icon={Palette} title={t("Appearance")} hint={t("Saved in this browser.")}>
          <div role="radiogroup" aria-label={t("Appearance")} className="grid gap-3 sm:grid-cols-2">
            {(
              [
                ["light", "Light mode", Sun],
                ["dark", "Dark mode", Moon],
              ] as const
            ).map(([value, label, Icon]) => (
              <Choice
                key={value}
                selected={theme === value}
                onSelect={() => setTheme(value as Theme)}
                title={t(label)}
                icon={<Icon className="size-4" />}
              />
            ))}
          </div>
        </Section>

        <Section icon={Database} title={t("Data")}>
          {center.is_demo || publicDemo ? (
            <div className="flex items-start gap-3 rounded-lg bg-warning-soft px-4 py-3 text-sm">
              <span className="mt-1.5 size-2 shrink-0 rounded-full bg-warning" />
              <div>
                <div className="font-medium">{t("Demo data")}</div>
                <p className="mt-0.5 text-ui text-muted-foreground">
                  {t("Sample data resets on refresh. Nothing is saved.")}
                </p>
              </div>
            </div>
          ) : (
            <div className="flex items-start gap-3 rounded-lg bg-muted px-4 py-3 text-sm">
              <span className="mt-1.5 size-2 shrink-0 rounded-full bg-positive" />
              <div>
                <div className="font-medium">{t("Saved to your center's database")}</div>
                <p className="mt-0.5 text-ui text-muted-foreground">
                  {t(
                    "Students, classes, payments and attendance are saved as you work. Money is never edited: corrections are reversals with a reason.",
                  )}
                </p>
              </div>
            </div>
          )}
        </Section>
      </div>
    </div>
  );
}

function Section({
  icon: SIcon,
  title,
  hint,
  locked = false,
  children,
}: {
  icon: typeof Building2;
  title: string;
  hint?: string;
  locked?: boolean;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <section className="surface grid gap-5 p-5 md:grid-cols-[15rem_minmax(0,1fr)] md:p-6">
      <div>
        <div className="flex items-center gap-2">
          <SIcon className="size-4 text-muted-foreground" />
          <h2 className="text-section-title font-medium">{title}</h2>
        </div>
        {hint && <p className="mt-1.5 text-xs text-muted-foreground">{hint}</p>}
        {locked && (
          <Pill tone="neutral" className="mt-2">
            <Lock className="size-3" />
            {t("Read-only")}
          </Pill>
        )}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

function ReadOnly({ id, label, value }: { id: string; label: string; value: string }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} value={value} readOnly disabled className="bg-muted/40 disabled:opacity-100" />
    </div>
  );
}

function Choice({
  selected,
  onSelect,
  title,
  hint,
  icon,
}: {
  selected: boolean;
  onSelect: () => void;
  title: string;
  hint?: string;
  icon?: ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        "flex items-center gap-3 rounded-lg border px-4 py-3 text-start transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
        selected ? "border-primary bg-accent ring-1 ring-primary" : "hover:bg-muted/50",
      )}
    >
      {icon && <span className="grid size-8 place-items-center rounded-md bg-muted">{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{title}</span>
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
      <span
        className={cn(
          "grid size-5 place-items-center rounded-full border",
          selected && "border-primary bg-primary text-primary-foreground",
        )}
      >
        {selected && <Check className="size-3" />}
      </span>
    </button>
  );
}
