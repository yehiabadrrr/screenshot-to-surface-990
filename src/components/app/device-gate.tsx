import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, LockKeyhole } from "lucide-react";
import { Logo } from "./logo";
import { Avatar } from "./ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/lib/i18n";
import { getActivePerson, getDeviceStaff, lockDevice, switchStaff } from "@/lib/api/staff";
import { errorMessage } from "@/lib/students/queries";
import { normalizeCode } from "@/lib/phone";
import { roleLabel } from "@/lib/center-context";
import type { ActivePersonRow, DeviceStaffRow } from "@/lib/supabase/types";
import { cn } from "@/lib/utils";

type DeviceState = { label: string; person: ActivePersonRow; lock: () => Promise<void> };
const Ctx = createContext<DeviceState | null>(null);
/** Inside the console on a shared front-desk device: who is switched in, and how to lock. Null elsewhere. */
export const useDevice = () => useContext(Ctx);

/**
 * A shared front-desk device shows the PIN screen until someone switches in; the database records that person
 * on everything the device writes (acting_uid). Locks itself after 10 idle minutes.
 */
export function DeviceGate({
  centerId,
  label,
  children,
}: {
  centerId: string;
  label: string;
  children: (person: ActivePersonRow) => ReactNode;
}) {
  const qc = useQueryClient();
  const active = useQuery({
    queryKey: ["device-person", centerId],
    queryFn: () => getActivePerson(),
    refetchInterval: 60_000,
  });
  const lock = async () => {
    await lockDevice().catch(() => undefined);
    qc.setQueryData(["device-person", centerId], null);
  };
  const person = active.data;
  useIdleLock(Boolean(person), () => void lock());
  if (active.isPending) return null;
  if (!person)
    return (
      <PinScreen
        centerId={centerId}
        label={label}
        onSwitched={() => void qc.invalidateQueries({ queryKey: ["device-person", centerId] })}
      />
    );
  return <Ctx.Provider value={{ label, person, lock }}>{children(person)}</Ctx.Provider>;
}

const IDLE_MS = 10 * 60 * 1000;
function useIdleLock(enabled: boolean, onIdle: () => void) {
  const latest = useRef(onIdle);
  latest.current = onIdle;
  useEffect(() => {
    if (!enabled) return;
    const fire = () => latest.current();
    let timer = setTimeout(fire, IDLE_MS);
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(fire, IDLE_MS);
    };
    const events = ["pointerdown", "keydown"] as const;
    events.forEach((e) => window.addEventListener(e, reset));
    return () => {
      clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, reset));
    };
  }, [enabled]);
}

function PinScreen({
  centerId,
  label,
  onSwitched,
}: {
  centerId: string;
  label: string;
  onSwitched: () => void;
}) {
  const { t } = useI18n();
  const staff = useQuery({
    queryKey: ["device-staff", centerId],
    queryFn: () => getDeviceStaff({ data: { centerId } }),
  });
  const [picked, setPicked] = useState<DeviceStaffRow | null>(null);
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (value: string) => {
    if (!picked || value.length !== 4) return;
    setBusy(true);
    setError("");
    try {
      const res = await switchStaff({ data: { centerId, userId: picked.user_id, pin: value } });
      if (res.ok) {
        onSwitched();
        return;
      }
      setPin("");
      setError(
        res.reason === "locked"
          ? t("Too many wrong PINs. Try again in 15 minutes.")
          : res.reason === "no_pin"
            ? t("This person has no PIN yet. They set it in Settings on their own phone.")
            : t("Wrong PIN. {n} tries left.", { n: res.attempts_left ?? 0 }),
      );
    } catch (err) {
      setError(t(errorMessage(err, "Could not switch.")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-screen place-items-center bg-background px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="flex flex-col items-center text-center">
          <Logo className="size-10" />
          <h1 className="mt-4 text-xl font-medium">{t("Who's at the desk?")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            <bdi>{label}</bdi> · {t("Switch in with your PIN")}
          </p>
        </div>
        {staff.isError ? (
          <p role="alert" className="mt-6 text-center text-sm text-destructive">
            {t(errorMessage(staff.error, "Could not load staff."))}
          </p>
        ) : !picked ? (
          <ul className="mt-6 grid gap-2">
            {(staff.data ?? []).map((p) => (
              <li key={p.user_id}>
                <button
                  type="button"
                  onClick={() => {
                    setPicked(p);
                    setPin("");
                    setError("");
                  }}
                  className="surface flex w-full items-center gap-3 px-4 py-3 text-start transition-colors hover:bg-muted/60"
                >
                  <Avatar name={p.name} size="sm" />
                  <span className="min-w-0 flex-1">
                    <bdi className="block truncate font-medium">{p.name}</bdi>
                    <span className="text-xs text-muted-foreground">{t(roleLabel[p.role])}</span>
                  </span>
                </button>
              </li>
            ))}
            {staff.data?.length === 0 && (
              <li className="text-center text-sm text-muted-foreground">
                {t("Nobody has a PIN yet. Staff set one in Settings on their own phone.")}
              </li>
            )}
          </ul>
        ) : (
          <div className="mt-6 space-y-4">
            <div className="flex items-center justify-center gap-2">
              <Avatar name={picked.name} size="sm" />
              <bdi className="font-medium">{picked.name}</bdi>
            </div>
            <Input
              aria-label={t("PIN")}
              type="password"
              inputMode="numeric"
              autoComplete="off"
              autoFocus
              dir="ltr"
              disabled={busy}
              className="h-14 text-center text-2xl tracking-[0.6em]"
              value={pin}
              onChange={(e) => {
                const v = normalizeCode(e.target.value).slice(0, 4);
                setPin(v);
                if (v.length === 4) void submit(v);
              }}
            />
            {error && (
              <p role="alert" className="text-center text-sm text-destructive">
                {error}
              </p>
            )}
            <Button variant="ghost" className="w-full" onClick={() => setPicked(null)}>
              {t("Someone else")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Header control on a device: who is in, and a one-tap lock. */
export function DeviceBadge({ className }: { className?: string }) {
  const device = useDevice();
  const { t } = useI18n();
  if (!device) return null;
  return (
    <Button
      variant="outline"
      size="sm"
      className={cn("h-9 gap-1.5 bg-card", className)}
      onClick={() => void device.lock()}
      aria-label={`${t("Lock")} · ${device.person.name}`}
      title={`${t("Lock")} · ${device.person.name}`}
    >
      <LockKeyhole className="size-3.5 text-muted-foreground" />
      <bdi className="hidden max-w-28 truncate sm:inline">{device.person.name}</bdi>
      <Lock className="hidden size-3.5 sm:inline" />
    </Button>
  );
}
