import { useState, type FormEvent, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Check,
  Copy,
  KeyRound,
  MessageCircle,
  MonitorSmartphone,
  MoreHorizontal,
  RotateCcw,
  Unplug,
  UserCog,
  UserPlus,
  UserX,
  X,
} from "lucide-react";
import { Avatar, Pill } from "./ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useI18n } from "@/lib/i18n";
import { useCenter, roleLabel } from "@/lib/center-context";
import { useLedger } from "@/lib/ledger-store";
import {
  approveInvitation,
  createDevicePairing,
  createInvitation,
  hasMyPin,
  listInvitations,
  listStaff,
  rejectInvitation,
  revokeInvitation,
  setMyPin,
} from "@/lib/api/staff";
import { errorMessage } from "@/lib/students/queries";
import { normalizeCode, normalizeEgyptianMobile, waLink } from "@/lib/phone";
import type { InvitationListRow, StaffListRow, StaffRole } from "@/lib/supabase/types";
import { useMemberActions } from "@/lib/setup/queries";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const inviteUrl = (token: string) => `${window.location.origin}/invite/${token}`;

function useInviteMessage() {
  const { t } = useI18n();
  const { center } = useCenter();
  return (inv: Pick<InvitationListRow, "display_name" | "role" | "token">) =>
    t(
      "Hi {name}, {center} invites you to Markazly as {role}. Open the link and sign in with your mobile number: {url}",
      {
        name: inv.display_name ?? "",
        center: center.name,
        role: t(roleLabel[inv.role]),
        url: inviteUrl(inv.token),
      },
    );
}

/** Owner: staff, invitations (WhatsApp links), approvals and front-desk devices. */
export function StaffSection({
  section,
}: {
  section: (title: string, hint: string, body: ReactNode) => ReactNode;
}) {
  const { t, lang } = useI18n();
  const { center, user } = useCenter();
  const qc = useQueryClient();
  const staff = useQuery({
    queryKey: ["staff", center.id],
    queryFn: () => listStaff({ data: { centerId: center.id } }),
  });
  const invitations = useQuery({
    queryKey: ["invitations", center.id],
    queryFn: () => listInvitations({ data: { centerId: center.id } }),
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["staff", center.id] });
    void qc.invalidateQueries({ queryKey: ["invitations", center.id] });
  };
  const act = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSuccess: refresh,
    onError: (err) => toast.error(t(errorMessage(err, "Something went wrong. Try again."))),
  });
  const waiting = (invitations.data ?? []).filter(
    (i) => i.needs_approval && i.accepted_at && !i.approved_at && !i.rejected_at,
  );
  const open = (invitations.data ?? []).filter(
    (i) => !i.accepted_at && !i.revoked_at && !i.rejected_at && new Date(i.expires_at) > new Date(),
  );
  const people = (staff.data ?? []).filter((s) => !s.is_device && !s.deactivated_at);
  const former = (staff.data ?? []).filter((s) => !s.is_device && s.deactivated_at);
  // A deactivated device is unpaired: it is gone from the list (its history stays in the ledger).
  const devices = (staff.data ?? []).filter((s) => s.is_device && !s.deactivated_at);
  const members = useMemberActions();
  const [roleFor, setRoleFor] = useState<StaffListRow | null>(null);
  const memberAct = (p: Promise<unknown>, done: string, name = "") =>
    p.then(
      () => toast.success(t(done, { name })),
      (err) => toast.error(t(errorMessage(err, "Something went wrong. Try again."))),
    );

  return (
    <>
      {section(
        t("Staff"),
        t("Invite people by WhatsApp. Each person signs in with their own number; no passwords."),
        <div className="space-y-6">
          {waiting.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-sm font-medium">{t("Waiting for your approval")}</h3>
              {waiting.map((i) => (
                <div
                  key={i.id}
                  className="flex flex-wrap items-center gap-2 rounded-lg border bg-warning-soft px-3 py-2.5"
                >
                  <Avatar name={i.accepted_by_name ?? ""} size="sm" />
                  <div className="min-w-0 flex-1 text-sm">
                    <bdi className="font-medium">{i.accepted_by_name}</bdi>
                    <div className="text-xs text-muted-foreground">
                      {t("Assistant to {teacher}", { teacher: i.teacher_name ?? "" })}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    onClick={() =>
                      act.mutate(() => approveInvitation({ data: { invitationId: i.id } }))
                    }
                  >
                    <Check />
                    {t("Approve")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      act.mutate(() => rejectInvitation({ data: { invitationId: i.id } }))
                    }
                  >
                    <X />
                    {t("Decline")}
                  </Button>
                </div>
              ))}
            </div>
          )}

          <ul className="divide-y rounded-lg border">
            {people.map((p) => (
              <li key={p.user_id} className="flex items-center gap-3 px-3 py-2.5">
                <Avatar name={p.name} size="sm" />
                <div className="min-w-0 flex-1">
                  <bdi className="block truncate text-sm font-medium">{p.name}</bdi>
                  <div className="text-xs text-muted-foreground">
                    {t(roleLabel[p.role])}
                    {p.teacher_names.length > 0 && (
                      <>
                        {" "}
                        · <bdi>{p.teacher_names.join("، ")}</bdi>
                      </>
                    )}
                    {p.phone && (
                      <>
                        {" "}
                        · <bdi dir="ltr">{p.phone}</bdi>
                      </>
                    )}
                  </div>
                </div>
                {p.has_pin && (
                  <Pill tone="neutral">
                    <KeyRound className="size-3" />
                    {t("PIN")}
                  </Pill>
                )}
                {p.user_id !== user.id && p.role !== "owner" && (
                  <DropdownMenu dir={lang === "ar" ? "rtl" : "ltr"}>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-9 text-muted-foreground"
                        aria-label={`${t("Actions")} · ${p.name}`}
                      >
                        <MoreHorizontal className="size-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => setRoleFor(p)}>
                        <UserCog />
                        {t("Change role")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className="text-destructive focus:text-destructive"
                        onSelect={() =>
                          void memberAct(
                            members.deactivate.mutateAsync(p.user_id),
                            "{name} can no longer sign in to this center",
                            p.name,
                          )
                        }
                      >
                        <UserX />
                        {t("Deactivate")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </li>
            ))}
            {staff.isPending && (
              <li className="px-3 py-2.5 text-sm text-muted-foreground">{t("Loading…")}</li>
            )}
          </ul>

          {former.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-sm font-medium">{t("Deactivated")}</h3>
              <p className="text-xs text-muted-foreground">
                {t("They can't sign in. Everything they recorded stays in the ledger.")}
              </p>
              <ul className="divide-y rounded-lg border">
                {former.map((p) => (
                  <li key={p.user_id} className="flex items-center gap-3 px-3 py-2.5">
                    <Avatar name={p.name} size="sm" />
                    <div className="min-w-0 flex-1 opacity-70">
                      <bdi className="block truncate text-sm font-medium">{p.name}</bdi>
                      <div className="text-xs text-muted-foreground">{t(roleLabel[p.role])}</div>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={members.reactivate.isPending}
                      onClick={() =>
                        void memberAct(
                          members.reactivate.mutateAsync(p.user_id),
                          "{name} is active again",
                          p.name,
                        )
                      }
                    >
                      <RotateCcw />
                      {t("Reactivate")}
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <InviteForm onCreated={refresh} />

          {open.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-sm font-medium">{t("Open invitations")}</h3>
              {open.map((i) => (
                <InvitationRow
                  key={i.id}
                  inv={i}
                  onRevoke={() =>
                    act.mutate(() => revokeInvitation({ data: { invitationId: i.id } }))
                  }
                />
              ))}
            </div>
          )}
        </div>,
      )}
      {section(
        t("Front-desk devices"),
        t(
          "A shared computer stays signed in to the center. Staff switch in with their 4-digit PIN, and every entry records who did it.",
        ),
        <DevicesBlock
          devices={devices.map((d) => ({ id: d.user_id, label: d.device_label ?? "" }))}
          onRemove={(id) =>
            void memberAct(members.deactivate.mutateAsync(id), "The device is unpaired")
          }
        />,
      )}
      {roleFor && (
        <RoleDialog key={roleFor.user_id} member={roleFor} onClose={() => setRoleFor(null)} />
      )}
    </>
  );
}

function InvitationRow({ inv, onRevoke }: { inv: InvitationListRow; onRevoke: () => void }) {
  const { t } = useI18n();
  const message = useInviteMessage()(inv);
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2.5">
      <div className="min-w-0 flex-1 text-sm">
        <bdi className="font-medium">{inv.display_name}</bdi>
        <div className="text-xs text-muted-foreground">
          {t(roleLabel[inv.role])}
          {inv.teacher_name && (
            <>
              {" "}
              · <bdi>{inv.teacher_name}</bdi>
            </>
          )}
          {inv.phone && (
            <>
              {" "}
              · <bdi dir="ltr">{inv.phone}</bdi>
            </>
          )}
        </div>
      </div>
      <Button size="sm" asChild>
        <a href={waLink(inv.phone, message)} target="_blank" rel="noreferrer">
          <MessageCircle />
          {t("Send on WhatsApp")}
        </a>
      </Button>
      <Button
        size="sm"
        variant="outline"
        onClick={() =>
          void navigator.clipboard
            .writeText(inviteUrl(inv.token))
            .then(() => toast.success(t("Link copied")))
        }
      >
        <Copy />
        {t("Copy link")}
      </Button>
      <Button size="sm" variant="ghost" onClick={onRevoke}>
        <X />
        {t("Cancel")}
      </Button>
    </div>
  );
}

const ROLES: StaffRole[] = ["front_desk", "accountant", "teacher", "assistant"];

/** Owner: any staff role. Teacher (`assistantFor` set): an assistant for themself, approved by the owner. */
export function InviteForm({
  onCreated,
  assistantFor,
}: {
  onCreated: () => void;
  assistantFor?: string;
}) {
  const { t, lang } = useI18n();
  const { center } = useCenter();
  const { teachers } = useLedger();
  const [role, setRole] = useState<StaffRole>(assistantFor ? "assistant" : "front_desk");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [teacherId, setTeacherId] = useState(assistantFor ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<InvitationListRow | null>(null);
  const needsTeacher = role === "teacher" || role === "assistant";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    const normalized = phone.trim() ? normalizeEgyptianMobile(phone) : null;
    if (name.trim().length < 2) return setError(t("Write the person's name."));
    if (phone.trim() && !normalized)
      return setError(t("Enter an Egyptian mobile number, e.g. 01012345678."));
    if (needsTeacher && !teacherId) return setError(t("Choose the teacher."));
    setBusy(true);
    try {
      const row = await createInvitation({
        data: {
          centerId: center.id,
          role,
          phone: normalized,
          name: name.trim(),
          teacherId: needsTeacher ? teacherId : null,
        },
      });
      setCreated({
        id: row.id,
        token: row.token,
        role,
        phone: normalized,
        display_name: name.trim(),
        teacher_id: needsTeacher ? teacherId : null,
        teacher_name: teachers.find((x) => x.id === teacherId)?.name ?? null,
        needs_approval: Boolean(assistantFor),
        created_at: "",
        expires_at: "",
        accepted_at: null,
        accepted_by_name: null,
        approved_at: null,
        rejected_at: null,
        revoked_at: null,
      });
      setName("");
      setPhone("");
      onCreated();
    } catch (err) {
      setError(t(errorMessage(err, "Could not create the invitation.")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate className="space-y-3 rounded-lg border bg-muted/30 p-4">
      <h3 className="flex items-center gap-2 text-sm font-medium">
        <UserPlus className="size-4 text-muted-foreground" />
        {t(assistantFor ? "Invite my assistant" : "Invite someone")}
      </h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="inv-name">{t("Name")}</Label>
          <Input id="inv-name" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="inv-phone">{t("Mobile number")}</Label>
          <Input
            id="inv-phone"
            type="tel"
            inputMode="tel"
            dir="ltr"
            placeholder="01xxxxxxxxx"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
        </div>
        {!assistantFor && (
          <div className="space-y-1.5">
            <Label>{t("Role")}</Label>
            <Select
              value={role}
              onValueChange={(v) => setRole(v as StaffRole)}
              dir={lang === "ar" ? "rtl" : "ltr"}
            >
              <SelectTrigger aria-label={t("Role")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ROLES.map((r) => (
                  <SelectItem key={r} value={r}>
                    {t(roleLabel[r])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        {!assistantFor && needsTeacher && (
          <div className="space-y-1.5">
            <Label>{t(role === "teacher" ? "Teacher record" : "Works for")}</Label>
            <Select
              value={teacherId}
              onValueChange={setTeacherId}
              dir={lang === "ar" ? "rtl" : "ltr"}
            >
              <SelectTrigger aria-label={t("Teacher")}>
                <SelectValue placeholder={t("Choose the teacher")} />
              </SelectTrigger>
              <SelectContent>
                {teachers.map((x) => (
                  <SelectItem key={x.id} value={x.id}>
                    {x.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {teachers.length === 0 && (
              <p className="text-xs text-muted-foreground">
                {t("Add the teacher on the Teachers page first.")}
              </p>
            )}
          </div>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy}>
        <UserPlus />
        {busy ? t("Creating…") : t("Create invitation link")}
      </Button>
      {created && (
        <div className="space-y-2 border-t pt-3">
          <p className="text-sm">
            {t(
              created.needs_approval
                ? "Link ready. Send it on WhatsApp; the owner approves your assistant after they accept."
                : "Link ready. Send it on WhatsApp:",
            )}
          </p>
          <InvitationRow inv={created} onRevoke={() => setCreated(null)} />
        </div>
      )}
    </form>
  );
}

function DevicesBlock({
  devices,
  onRemove,
}: {
  devices: { id: string; label: string }[];
  onRemove: (id: string) => void;
}) {
  const { t } = useI18n();
  const { center } = useCenter();
  const navigate = useNavigate();
  const [label, setLabel] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    try {
      setCode(
        await createDevicePairing({
          data: { centerId: center.id, label: label.trim() || t("Front desk") },
        }),
      );
    } catch (err) {
      toast.error(t(errorMessage(err, "Could not set up the device.")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4">
      {devices.length > 0 && (
        <ul className="divide-y rounded-lg border">
          {devices.map((d) => (
            <li key={d.id} className="flex items-center gap-3 px-3 py-2.5">
              <MonitorSmartphone className="size-4 text-muted-foreground" />
              <bdi className="min-w-0 flex-1 truncate text-sm font-medium">{d.label}</bdi>
              <Button
                variant="ghost"
                size="sm"
                className="text-muted-foreground"
                onClick={() => onRemove(d.id)}
              >
                <Unplug className="size-4" />
                {t("Unpair")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {!code ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-48 flex-1 space-y-1.5">
            <Label htmlFor="device-label">{t("Device name")}</Label>
            <Input
              id="device-label"
              placeholder={t("Front desk")}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </div>
          <Button onClick={() => void create()} disabled={busy}>
            <MonitorSmartphone />
            {t("Set up a front-desk device")}
          </Button>
        </div>
      ) : (
        <div className="space-y-3 rounded-lg border bg-muted/30 p-4">
          <p className="text-sm">
            {t("On the front-desk computer, open {url} and enter this code within 10 minutes:", {
              url: `${window.location.origin}/device`,
            })}
          </p>
          <div className="text-center font-mono text-2xl tracking-[0.3em]" dir="ltr">
            {code}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              onClick={() => void navigate({ to: "/device", search: { code } })}
            >
              <MonitorSmartphone />
              {t("Use this computer instead (signs you out here)")}
            </Button>
            <Button variant="ghost" onClick={() => setCode(null)}>
              {t("Done")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Anyone who can work the front desk sets their own 4-digit PIN here (on their own phone or computer). */
export function PinSection({
  section,
}: {
  section: (title: string, hint: string, body: ReactNode) => ReactNode;
}) {
  const { t } = useI18n();
  const { center } = useCenter();
  const qc = useQueryClient();
  const has = useQuery({
    queryKey: ["my-pin", center.id],
    queryFn: () => hasMyPin({ data: { centerId: center.id } }),
  });
  const [pin, setPin] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (pin.length !== 4) return setError(t("The PIN must be 4 digits"));
    if (pin !== again) return setError(t("The two PINs don't match."));
    setBusy(true);
    try {
      await setMyPin({ data: { centerId: center.id, pin } });
      setPin("");
      setAgain("");
      toast.success(t("PIN saved"));
      void qc.invalidateQueries({ queryKey: ["my-pin", center.id] });
    } catch (err) {
      setError(t(errorMessage(err, "Could not save the PIN.")));
    } finally {
      setBusy(false);
    }
  };
  const digits = (set: (v: string) => void) => (e: { target: { value: string } }) =>
    set(normalizeCode(e.target.value).slice(0, 4));
  return section(
    t("My PIN"),
    t("You use it to switch in on the shared front-desk device. Keep it to yourself."),
    <form onSubmit={submit} noValidate className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {has.data
          ? t("You have a PIN. Enter a new one to change it.")
          : t("You don't have a PIN yet.")}
      </p>
      <div className="grid max-w-sm gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="pin-1">{t("New PIN")}</Label>
          <Input
            id="pin-1"
            type="password"
            inputMode="numeric"
            dir="ltr"
            autoComplete="off"
            value={pin}
            onChange={digits(setPin)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pin-2">{t("Repeat PIN")}</Label>
          <Input
            id="pin-2"
            type="password"
            inputMode="numeric"
            dir="ltr"
            autoComplete="off"
            value={again}
            onChange={digits(setAgain)}
          />
        </div>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy}>
        <KeyRound />
        {t("Save PIN")}
      </Button>
    </form>,
  );
}

/** A teacher invites their own assistant; the owner approves before the assistant gets access. */
export function AssistantInviteSection({
  section,
}: {
  section: (title: string, hint: string, body: ReactNode) => ReactNode;
}) {
  const { t } = useI18n();
  const { teachers } = useLedger();
  const own = teachers[0]; // RLS returns only the teacher's own record
  if (!own) return null;
  return section(
    t("My assistant"),
    t("Invite your assistant by WhatsApp. The owner approves them before they get access."),
    <InviteForm onCreated={() => undefined} assistantFor={own.id} />,
  );
}

/** Owner: moves a person between accountant, front desk, teacher and assistant (set_member_role). */
function RoleDialog({ member, onClose }: { member: StaffListRow; onClose: () => void }) {
  const { t, lang } = useI18n();
  const { catalogData, teachers } = useLedger();
  const members = useMemberActions();
  const [role, setRole] = useState<StaffRole>(member.role === "owner" ? "accountant" : member.role);
  const [teacherId, setTeacherId] = useState(member.teacher_ids[0] ?? "");
  const [error, setError] = useState("");
  const dir = lang === "ar" ? "rtl" : "ltr";
  // A teacher account links to a teacher record that has no account yet (or already is theirs).
  const rows = catalogData?.rows.teachers ?? [];
  const choices =
    role === "teacher"
      ? rows.filter((r) => r.active && (!r.user_id || r.user_id === member.user_id))
      : rows.length
        ? rows.filter((r) => r.active)
        : teachers.map((x) => ({ id: x.id, name: x.name }));
  const needsTeacher = role === "teacher" || role === "assistant";
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (needsTeacher && !choices.some((c) => c.id === teacherId))
      return setError(t("Choose the teacher."));
    try {
      await members.setRole.mutateAsync({
        userId: member.user_id,
        role,
        teacherId: needsTeacher ? teacherId : null,
      });
      toast.success(t("Role changed"), { description: member.name });
      onClose();
    } catch (err) {
      setError(t(errorMessage(err, "Could not change the role.")));
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent dir={dir} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t("Change role")} · <bdi>{member.name}</bdi>
          </DialogTitle>
          <DialogDescription>
            {t("Takes effect at once. What they recorded before keeps their name.")}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={submit}>
          <div className="space-y-1.5">
            <Label htmlFor="role-new">{t("Role")}</Label>
            <Select value={role} onValueChange={(v) => setRole(v as StaffRole)} dir={dir}>
              <SelectTrigger id="role-new" aria-label={t("Role")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ROLES.map((r) => (
                  <SelectItem key={r} value={r}>
                    {t(roleLabel[r])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {needsTeacher && (
            <div className="space-y-1.5">
              <Label htmlFor="role-teacher">
                {t(role === "teacher" ? "Teacher record" : "Assistant to")}
              </Label>
              <Select value={teacherId} onValueChange={setTeacherId} dir={dir}>
                <SelectTrigger id="role-teacher" aria-label={t("Teacher")}>
                  <SelectValue placeholder={t("Choose the teacher.")} />
                </SelectTrigger>
                <SelectContent>
                  {choices.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      <bdi>{c.name}</bdi>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {role === "teacher" && !choices.length && (
                <p className="text-xs text-muted-foreground">
                  {t("Add the teacher on the Teachers page first.")}
                </p>
              )}
            </div>
          )}
          {(role === "teacher" || role === "assistant") && member.has_pin && (
            <p className="text-xs text-muted-foreground">
              {t(
                "Teachers and assistants don't use the front-desk device, so their PIN is removed.",
              )}
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button type="submit" disabled={members.setRole.isPending}>
              {members.setRole.isPending ? t("Saving…") : t("Change role")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
