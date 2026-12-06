import { createFileRoute, Link } from "@tanstack/react-router";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import {
  Building2,
  MapPin,
  Languages,
  Palette,
  Database,
  Lock,
  Sun,
  Moon,
  ImagePlus,
  Trash2,
  Pencil,
  Plus,
  SlidersHorizontal,
  UserCog,
  ChevronLeft,
  KeyRound,
  Users,
} from "lucide-react";
import { PageHeader, Avatar, Pill } from "@/components/app/ui";
import { CenterLogo, Choice } from "@/components/app/setup-bits";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useI18n, type Lang } from "@/lib/i18n";
import { useTheme, type Theme } from "@/lib/theme";
import { pageHead } from "@/lib/head";
import { useCenter, roleLabel } from "@/lib/center-context";
import { cn } from "@/lib/utils";
import { useDemoMode } from "@/lib/demo-mode";
import { useDevice } from "@/components/app/device-gate";
import { canInviteAssistant, usesPin } from "@/lib/access";
import { AssistantInviteSection, PinSection } from "@/components/app/staff-settings";
import { useCenterActions } from "@/lib/setup/queries";
import { resizeLogo } from "@/lib/setup/logo";
import { BILLING_PRESETS, PAY_PRESETS } from "@/lib/setup/presets";
import { errorMessage } from "@/lib/students/queries";
import type { BillingPreset, PayPreset } from "@/lib/supabase/types";

export const Route = createFileRoute("/_console/settings")({
  head: pageHead(
    "Settings",
    "Center profile, branches, setup defaults, language and appearance in Markazly.",
  ),
  component: Page,
});

function Page() {
  const { t, lang, setLang } = useI18n();
  const { theme, setTheme } = useTheme();
  const { center, user, role, canManageCenter } = useCenter();
  const publicDemo = useDemoMode();
  const device = useDevice();
  const demo = center.is_demo || publicDemo;
  // Staff, invitations and PINs need a real signed-in account (not the public demo, not a shared device).
  const personal = !publicDemo && !device && !center.is_demo;
  const editable = canManageCenter && personal;
  const section = (icon: typeof Building2) => (title: string, hint: string, body: ReactNode) => (
    <Section icon={icon} title={title} hint={hint}>
      {body}
    </Section>
  );
  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        subtitle={t(demo ? "Read-only · demo data" : editable ? "Your center" : "Read-only")}
      />
      <div className="space-y-5">
        <Section
          icon={Building2}
          title={t("Center profile")}
          hint={t("Shown across Markazly and on what you send to parents.")}
          locked={!editable}
        >
          {editable ? <ProfileForm /> : <ProfileView />}
          <div className="mt-5 space-y-1.5">
            <Label htmlFor="current-user">{t("Signed in as")}</Label>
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
        </Section>

        <Section
          icon={MapPin}
          title={t("Branches")}
          hint={t("Every figure can be filtered by branch. Branches are renamed, never deleted.")}
          locked={!editable}
        >
          <BranchesBlock editable={editable} />
        </Section>

        {editable && (
          <Section
            icon={SlidersHorizontal}
            title={t("Defaults for new classes and teachers")}
            hint={t(
              "From the setup questions. New forms start with these; each class and teacher can differ.",
            )}
          >
            <PresetsBlock />
          </Section>
        )}

        {editable && (
          <Section
            icon={UserCog}
            title={t("Members")}
            hint={t("Invite staff, change roles, deactivate people and set up front-desk devices.")}
          >
            <Button variant="outline" asChild>
              <Link to="/members">
                <Users />
                {t("Open members")}
                <ChevronLeft className="ltr:rotate-180" />
              </Link>
            </Button>
          </Section>
        )}

        {personal && canInviteAssistant(role) && (
          <AssistantInviteSection section={section(Users)} />
        )}
        {personal && usesPin(role) && <PinSection section={section(KeyRound)} />}

        <Section
          icon={Languages}
          title={t("Language")}
          hint={t(
            "Your own choice, saved in this browser. Arabic uses right-to-left layout; names stay as entered.",
          )}
        >
          <div role="radiogroup" aria-label={t("Language")} className="grid gap-3 sm:grid-cols-2">
            {(
              [
                ["ar", "العربية", "RTL · واجهة عربية"],
                ["en", "English", "LTR · English interface"],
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
          {demo ? (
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

function ProfileView() {
  const { t } = useI18n();
  const { center, branchNames } = useCenter();
  return (
    <div className="flex items-center gap-4">
      <CenterLogo />
      <div>
        <bdi className="block text-lg font-medium">{center.name}</bdi>
        <div className="text-xs text-muted-foreground">
          {t("{n} branches", { n: branchNames.length })} ·{" "}
          {center.default_lang === "en" ? "English" : "العربية"}
        </div>
      </div>
    </div>
  );
}

function ProfileForm() {
  const { t } = useI18n();
  const { center } = useCenter();
  const { update } = useCenterActions();
  const [name, setName] = useState(center.name);
  const [error, setError] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const save = (input: Parameters<typeof update.mutateAsync>[0], done: string) =>
    update.mutateAsync(input).then(
      () => toast.success(t(done)),
      (err) => {
        const m = t(errorMessage(err, "Could not save the center."));
        setError(m);
        toast.error(m);
      },
    );
  const submitName = (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (name.trim().length < 2) return setError(t("Enter the center name."));
    void save({ name: name.trim() }, "Center name saved");
  };
  const pickLogo = async (f: File | undefined) => {
    if (!f) return;
    setError("");
    try {
      const data = await resizeLogo(f);
      await save({ logoData: data }, "Logo saved");
    } catch (err) {
      setError(t(errorMessage(err, "Could not read this image.")));
    } finally {
      if (file.current) file.current.value = "";
    }
  };
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <CenterLogo />
        <input
          ref={file}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="sr-only"
          id="logo-file"
          onChange={(e) => void pickLogo(e.target.files?.[0])}
        />
        <Button
          variant="outline"
          size="sm"
          disabled={update.isPending}
          onClick={() => file.current?.click()}
        >
          <ImagePlus />
          {t(center.logo_data ? "Change logo" : "Add logo")}
        </Button>
        {center.logo_data && (
          <Button
            variant="ghost"
            size="sm"
            disabled={update.isPending}
            onClick={() => void save({ logoData: null }, "Logo removed")}
          >
            <Trash2 />
            {t("Remove")}
          </Button>
        )}
      </div>
      <form className="flex flex-wrap items-end gap-2" onSubmit={submitName} noValidate>
        <div className="min-w-0 flex-1 space-y-1.5 basis-56">
          <Label htmlFor="center-name">{t("Center name")}</Label>
          <Input
            id="center-name"
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <Button type="submit" disabled={update.isPending || name.trim() === center.name}>
          {t("Save")}
        </Button>
      </form>
      <div className="space-y-1.5">
        <div className="text-sm font-medium">{t("Default language for staff")}</div>
        <p className="text-xs text-muted-foreground">
          {t("Used until a person picks a language on their own device.")}
        </p>
        <div
          role="radiogroup"
          aria-label={t("Default language for staff")}
          className="grid gap-2 sm:grid-cols-2"
        >
          {(
            [
              ["ar", "العربية"],
              ["en", "English"],
            ] as const
          ).map(([v, label]) => (
            <Choice
              key={v}
              selected={center.default_lang === v}
              onSelect={() =>
                center.default_lang !== v && void save({ defaultLang: v }, "Default language saved")
              }
              title={label}
            />
          ))}
        </div>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <span className="sr-only" aria-live="polite">
        {update.isPending ? t("Saving…") : ""}
      </span>
    </div>
  );
}

function BranchesBlock({ editable }: { editable: boolean }) {
  const { t } = useI18n();
  const { branches } = useCenter();
  const { add, rename } = useCenterActions();
  const [newName, setNewName] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState("");
  const fail = (err: unknown) => setError(t(errorMessage(err, "Could not save the branch.")));
  const submitNew = (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (!newName.trim()) return setError(t("Enter the branch name."));
    add.mutateAsync(newName.trim()).then(() => {
      toast.success(t("Branch added"), { description: newName.trim() });
      setNewName("");
    }, fail);
  };
  const submitRename = (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setError("");
    if (!editing.name.trim()) return setError(t("Enter the branch name."));
    rename
      .mutateAsync({ branchId: editing.id, name: editing.name.trim() })
      .then(() => setEditing(null), fail);
  };
  return (
    <div className="space-y-4">
      <ul className="grid gap-2 sm:grid-cols-2">
        {branches.map((b) =>
          editing?.id === b.id ? (
            <li key={b.id} className="sm:col-span-2">
              <form className="flex items-center gap-2" onSubmit={submitRename}>
                <Input
                  aria-label={t("Branch name")}
                  value={editing.name}
                  maxLength={80}
                  autoFocus
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                />
                <Button type="submit" size="sm" disabled={rename.isPending}>
                  {t("Save")}
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>
                  {t("Cancel")}
                </Button>
              </form>
            </li>
          ) : (
            <li key={b.id} className="flex items-center gap-2.5 rounded-lg border px-3 py-2">
              <MapPin className="size-4 shrink-0 text-muted-foreground" />
              <bdi className="min-w-0 flex-1 truncate text-sm font-medium">{t(b.name)}</bdi>
              {editable && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-9"
                  aria-label={`${t("Rename")} · ${b.name}`}
                  onClick={() => {
                    setError("");
                    setEditing({ id: b.id, name: b.name });
                  }}
                >
                  <Pencil />
                </Button>
              )}
            </li>
          ),
        )}
      </ul>
      {editable && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={submitNew} noValidate>
          <div className="min-w-0 flex-1 basis-48 space-y-1.5">
            <Label htmlFor="branch-new">{t("New branch")}</Label>
            <Input
              id="branch-new"
              value={newName}
              maxLength={80}
              placeholder={t("For example: Nasr City")}
              onChange={(e) => setNewName(e.target.value)}
            />
          </div>
          <Button type="submit" variant="outline" disabled={add.isPending}>
            <Plus />
            {t("Add branch")}
          </Button>
        </form>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function PresetsBlock() {
  const { t } = useI18n();
  const { center } = useCenter();
  const { update } = useCenterActions();
  const save = (v: { presetBilling?: BillingPreset; presetPay?: PayPreset }) =>
    update.mutateAsync(v).then(
      () => toast.success(t("Default saved")),
      (err) => toast.error(t(errorMessage(err, "Could not save the center."))),
    );
  return (
    <div className="space-y-5">
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium">{t("How do students pay?")}</legend>
        <div role="radiogroup" className="grid gap-2 sm:grid-cols-2">
          {BILLING_PRESETS.map((p) => (
            <Choice
              key={p.v}
              selected={center.preset_billing === p.v}
              onSelect={() => center.preset_billing !== p.v && void save({ presetBilling: p.v })}
              title={t(p.label)}
              hint={t(p.hint)}
            />
          ))}
        </div>
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium">{t("How are teachers paid?")}</legend>
        <div role="radiogroup" className="grid gap-2 sm:grid-cols-2">
          {PAY_PRESETS.map((p) => (
            <Choice
              key={p.v}
              selected={center.preset_pay === p.v}
              onSelect={() => center.preset_pay !== p.v && void save({ presetPay: p.v })}
              title={t(p.label)}
              hint={t(p.hint)}
            />
          ))}
        </div>
      </fieldset>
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
