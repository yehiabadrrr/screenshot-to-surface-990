import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  Calculator,
  Camera,
  Check,
  CloudOff,
  Loader2,
  MessageCircle,
  RotateCcw,
  Search,
  TriangleAlert,
  UserPlus,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, LedgerCode } from "@/components/app/ui";
import { useCenter } from "@/lib/center-context";
import { useDemoMode } from "@/lib/demo-mode";
import { useDevice } from "@/components/app/device-gate";
import { useLedger } from "@/lib/ledger-store";
import { useI18n } from "@/lib/i18n";
import { formatMoney } from "@/lib/format";
import { parsePounds, poundsText } from "@/lib/money";
import { normalizeCode, waLink } from "@/lib/phone";
import { sessionsNow } from "@/lib/schedule";
import { searchStudents, type DoorStudent } from "@/lib/door/search";
import { cardFor, counterFor, type DoorCard, type DoorModel } from "@/lib/door/model";
import {
  cairoMinutesNow,
  useLocalDoor,
  useRemoteDoor,
  type CheckInOutcome,
  type DoorMethod,
  type DoorState,
} from "@/lib/door/hooks";
import { errorMessage } from "@/lib/students/queries";
import { cn } from "@/lib/utils";
import { QuickEnroll } from "./quick-enroll";
import { ShiftClose } from "./shift-close";
import { Scanner } from "./scanner";

/**
 * Door Mode: the front desk's home screen for the minutes before a session. One search box that keeps the focus
 * (typing, a USB scanner's code + Enter, the camera), one card per student colored by what they owe, one tap to
 * check in and collect. No confirmation dialogs: every action has a 10-second Undo that writes a reversal.
 */
export function DoorScreen() {
  const demo = useDemoMode();
  const { center } = useCenter();
  const device = useDevice();
  // The offline queue belongs to one center and person: a switch starts the screen again with theirs.
  return demo || center.is_demo ? (
    <LocalDoor />
  ) : (
    <RemoteDoor key={`${center.id}:${device?.person.user_id ?? ""}`} />
  );
}
function RemoteDoor() {
  return <DoorView door={useRemoteDoor()} />;
}
function LocalDoor() {
  return <DoorView door={useLocalDoor()} />;
}

function useCairoMinutes() {
  const [m, setM] = useState(() => cairoMinutesNow());
  useEffect(() => {
    const id = setInterval(() => setM(cairoMinutesNow()), 30_000);
    return () => clearInterval(id);
  }, []);
  return m;
}

const UNDO_MS = 10_000;
type Last = {
  outcome: CheckInOutcome;
  name: string;
  code: string;
  phone: string | null;
  at: number;
};
type Panel = null | "enroll" | "shift" | "scan";

/** A scanned or typed code that names exactly one student, or the only result. */
function directHit(results: DoorStudent[], query: string) {
  const code = normalizeCode(query);
  const exact = code ? results.find((r) => normalizeCode(r.code) === code) : undefined;
  return exact ?? (results.length === 1 ? results[0] : undefined);
}

function DoorView({ door }: { door: DoorState }) {
  const { t, lang } = useI18n();
  const { branch } = useLedger();
  const { center } = useCenter();
  const model = door.model;
  const now = useCairoMinutes();
  const [picked, setPicked] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [last, setLast] = useState<Last | null>(null);
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusSearch = () => requestAnimationFrame(() => searchRef.current?.focus());

  const { current, next } = useMemo(
    () => (model ? sessionsNow(model.sessions, now, branch) : { current: [], next: undefined }),
    [model, now, branch],
  );
  const todays = model?.sessions ?? [];
  const sessionId =
    (picked && todays.some((s) => s.id === picked) ? picked : null) ??
    current[0]?.id ??
    next?.id ??
    null;
  const session = todays.find((s) => s.id === sessionId);
  const results = useMemo(
    () => (model && query.trim() ? searchStudents(model.index, query) : []),
    [model, query],
  );
  // A student just enrolled appears once the refreshed snapshot arrives.
  const card =
    model && sessionId && selected && model.studentById.has(selected)
      ? cardFor(model, sessionId, selected)
      : null;
  const counter = model && sessionId ? counterFor(model, sessionId) : null;

  // The search box keeps the focus: a key pressed anywhere else (a USB scanner typing a code) lands in it.
  useEffect(() => {
    if (panel) return;
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable))
        return;
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panel]);
  useEffect(() => {
    if (!panel) focusSearch();
  }, [panel]);

  const choose = (id: string) => {
    setSelected(id);
    setQuery("");
    focusSearch();
  };
  const onScanned = (text: string) => {
    setPanel(null);
    if (!model) return;
    const hit = directHit(searchStudents(model.index, text), text);
    if (hit) choose(hit.id);
    else setQuery(text);
  };

  const act = async (a: {
    amount: number;
    method: DoorMethod;
    reference: string | null;
    additional: boolean;
  }) => {
    if (!model || !session || !card || busy) return;
    const st = model.studentById.get(card.studentId);
    if (!st) return;
    setBusy(true);
    try {
      const outcome = await door.checkIn({
        classId: session.id,
        studentId: card.studentId,
        makeupEnrollmentId: card.makeupEnrollmentId,
        makeupClassId: card.makeupClassId,
        ...a,
      });
      setLast({
        outcome,
        name: st.name,
        code: st.code,
        phone: st.parentPhone || st.phone || null,
        at: Date.now(),
      });
      setSelected(null);
      setQuery("");
    } catch (e) {
      toast.error(t(errorMessage(e, "Could not check in.")));
    } finally {
      setBusy(false);
      focusSearch();
    }
  };
  const undo = async () => {
    if (!last) return;
    const o = last.outcome;
    setLast(null);
    try {
      await door.undo(o);
      toast.success(t("Undone: {name}", { name: last.name }));
    } catch (e) {
      toast.error(t(errorMessage(e, "Could not undo.")));
    }
    focusSearch();
  };

  if (door.loading)
    return (
      <div className="flex min-h-[50vh] items-center justify-center text-muted-foreground">
        <Loader2 className="size-6 animate-spin" aria-label={t("Loading")} />
      </div>
    );
  if (!model)
    return (
      <EmptyState
        title={t("Could not load today's sessions.")}
        hint={door.error ? t(errorMessage(door.error, "Check the connection and try again.")) : ""}
      />
    );

  const money = (p: number) => formatMoney(p, lang);
  const hit = query.trim() ? directHit(results, query) : undefined;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-3 md:gap-4">
      {/* Session and live counter: one compact block, no stats tiles above the search. */}
      <div className="flex flex-col gap-2">
        {current.length > 1 && (
          <div role="tablist" aria-label={t("Sessions now")} className="flex gap-2 overflow-x-auto">
            {current.map((s) => (
              <button
                key={s.id}
                role="tab"
                aria-selected={s.id === sessionId}
                onClick={() => {
                  setPicked(s.id);
                  focusSearch();
                }}
                className={cn(
                  "min-h-11 shrink-0 rounded-lg border px-3 text-ui font-medium",
                  s.id === sessionId
                    ? "border-brand bg-brand text-primary-foreground"
                    : "bg-card text-foreground",
                )}
              >
                <bdi dir="ltr">{s.classCode}</bdi> · <bdi dir="ltr">{s.start}</bdi>
              </button>
            ))}
          </div>
        )}
        <div className="flex items-center gap-2">
          <label className="sr-only" htmlFor="door-session">
            {t("Session")}
          </label>
          <select
            id="door-session"
            value={sessionId ?? ""}
            onChange={(e) => {
              setPicked(e.target.value || null);
              focusSearch();
            }}
            className="h-11 min-w-0 flex-1 truncate rounded-lg border bg-card px-2 text-ui"
          >
            {!sessionId && <option value="">{t("No session today")}</option>}
            {todays.map((s) => {
              const cls = model.classes.get(s.classId);
              return (
                <option key={s.id} value={s.id}>
                  {s.start} · {s.classCode} · {cls?.name ?? ""}
                  {s.branch ? ` · ${s.branch}` : ""}
                </option>
              );
            })}
          </select>
          <IconButton label={t("Scan a card")} onClick={() => setPanel("scan")}>
            <Camera />
          </IconButton>
          <IconButton label={t("Quick enroll")} onClick={() => setPanel("enroll")}>
            <UserPlus />
          </IconButton>
          <IconButton label={t("Close shift")} onClick={() => setPanel("shift")}>
            <Calculator />
          </IconButton>
        </div>
        {counter && (
          <p className="num text-ui text-muted-foreground" aria-live="polite">
            <span className="font-semibold text-foreground">
              {counter.present} / {counter.expected}
            </span>{" "}
            {t("present")} · {t("collected")}{" "}
            <span className="font-semibold text-foreground">{money(counter.collected)}</span>
            {!current.some((s) => s.id === sessionId) && session && (
              <span> · {t("starts at {time}", { time: session.start })}</span>
            )}
          </p>
        )}
        <SyncBadges door={door} />
      </div>

      {/* Search: focused at all times. */}
      <div className="relative">
        <Search className="pointer-events-none absolute start-3 top-1/2 size-5 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={searchRef}
          autoFocus
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            if (selected) setSelected(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && hit) {
              e.preventDefault();
              choose(hit.id);
            }
            if (e.key === "Escape") {
              setQuery("");
              setSelected(null);
            }
          }}
          placeholder={t("Code, last digits of a phone, or name")}
          aria-label={t("Find a student")}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="search"
          className="h-14 rounded-xl ps-11 text-lg md:h-14 md:text-lg"
        />
      </div>

      {last && (
        <LastAction last={last} model={model} onUndo={() => void undo()} centerName={center.name} />
      )}

      {query.trim() && !card && (
        <Results
          results={results}
          model={model}
          sessionClassId={sessionId}
          onPick={choose}
          onEnroll={() => setPanel("enroll")}
        />
      )}

      {card && session && (
        <StudentCard
          key={card.studentId}
          model={model}
          card={card}
          busy={busy}
          onAct={(a) => void act(a)}
          onClose={() => {
            setSelected(null);
            focusSearch();
          }}
        />
      )}

      {!session && !query.trim() && (
        <EmptyState
          title={t("No session today")}
          hint={t("Sessions come from each class's weekly schedule.")}
        />
      )}

      {panel === "scan" && <Scanner onClose={() => setPanel(null)} onCode={onScanned} />}
      {panel === "enroll" && (
        <QuickEnroll
          door={door}
          model={model}
          defaultClassId={session?.classId ?? null}
          prefill={query}
          onClose={() => setPanel(null)}
          onEnrolled={(id) => {
            setPanel(null);
            setQuery("");
            setSelected(id);
          }}
        />
      )}
      {panel === "shift" && <ShiftClose door={door} onClose={() => setPanel(null)} />}
    </div>
  );
}

function IconButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="icon"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="size-11 shrink-0 [&_svg]:size-5"
    >
      {children}
    </Button>
  );
}

function SyncBadges({ door }: { door: DoorState }) {
  const { t, lang } = useI18n();
  const pending = door.outbox.filter((x) => !x.failed).length;
  const refused = door.outbox.filter((x) => x.failed);
  if (door.online && !pending && !refused.length && !door.stale) return null;
  return (
    <div className="flex flex-wrap gap-2 text-meta" role="status">
      {refused.map((x) => {
        const st = door.model?.studentById.get(x.studentId);
        const amount = x.kind === "checkin" ? x.input.amountPiastres : 0;
        return (
          <div
            key={x.key}
            className="flex w-full flex-wrap items-center gap-2 rounded-lg bg-negative-soft px-2.5 py-2"
          >
            <TriangleAlert className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 font-medium">
              {t(x.kind === "checkin" ? "Not saved: {name}" : "Undo not saved: {name}", {
                name: st?.name ?? "—",
              })}
              {amount > 0 && (
                <>
                  {" "}
                  · <span className="num">{formatMoney(amount, lang)}</span>
                </>
              )}
              {x.error && <span className="block font-normal">{t(x.error)}</span>}
            </span>
            <Button size="sm" variant="outline" className="h-9" onClick={() => door.retry(x.key)}>
              {t("Try again")}
            </Button>
            <Button size="sm" variant="ghost" className="h-9" onClick={() => door.discard(x.key)}>
              {t("Remove")}
            </Button>
          </div>
        );
      })}
      {!door.online && (
        <span className="inline-flex items-center gap-1.5 rounded-md bg-warning-soft px-2 py-1 font-medium">
          <CloudOff className="size-3.5" />
          {t("No connection. Check-ins are kept on this device.")}
        </span>
      )}
      {pending > 0 && (
        <span className="inline-flex items-center gap-1.5 rounded-md bg-warning-soft px-2 py-1 font-medium">
          <span className="size-1.5 rounded-full bg-warning" />
          {t("{n} not synced yet", { n: pending })}
        </span>
      )}
      {door.stale && (
        <span className="inline-flex items-center gap-1.5 rounded-md bg-negative-soft px-2 py-1 font-medium">
          <TriangleAlert className="size-3.5" />
          {t("Balances may be out of date")}
        </span>
      )}
    </div>
  );
}

function Results({
  results,
  model,
  sessionClassId,
  onPick,
  onEnroll,
}: {
  results: DoorStudent[];
  model: DoorModel;
  sessionClassId: string | null;
  onPick: (id: string) => void;
  onEnroll: () => void;
}) {
  const { t } = useI18n();
  if (!results.length)
    return (
      <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-5 text-center">
        <p className="text-ui text-muted-foreground">{t("No student found")}</p>
        <Button size="lg" className="h-12 w-full text-base" onClick={onEnroll}>
          <UserPlus /> {t("Quick enroll")}
        </Button>
      </div>
    );
  return (
    <ul className="flex flex-col gap-1.5" aria-label={t("Results")}>
      {results.map((r) => {
        const here = sessionClassId ? model.roster.get(sessionClassId)?.has(r.id) : false;
        return (
          <li key={r.id}>
            <button
              type="button"
              onClick={() => onPick(r.id)}
              className="flex min-h-14 w-full items-center gap-3 rounded-xl border bg-card px-3 py-2 text-start hover:bg-muted"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-base font-medium">{r.name}</span>
                <span className="block text-meta text-muted-foreground">
                  <LedgerCode code={r.code} /> · <bdi dir="ltr">{r.phone}</bdi>
                </span>
              </span>
              {!here && (
                <span className="shrink-0 text-meta text-muted-foreground">
                  {t("Not in this group")}
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

const TONES = {
  positive: "border-positive bg-positive-soft",
  warning: "border-warning bg-warning-soft",
  negative: "border-destructive bg-negative-soft",
  info: "border-brand bg-card",
  neutral: "border-border bg-card",
} as const;

function StudentCard({
  model,
  card,
  busy,
  onAct,
  onClose,
}: {
  model: DoorModel;
  card: DoorCard;
  busy: boolean;
  onAct: (a: {
    amount: number;
    method: DoorMethod;
    reference: string | null;
    additional: boolean;
  }) => void;
  onClose: () => void;
}) {
  const { t, lang } = useI18n();
  const st = model.studentById.get(card.studentId)!;
  const money = (p: number) => formatMoney(p, lang);
  const s = card.status;
  const collectedToday = card.collected.reduce((sum, p) => sum + Number(p.amount_piastres), 0);
  const done = collectedToday > 0;
  const suggested = done ? card.collectMore : s.suggested;
  const [collecting, setCollecting] = useState(
    !done && s.kind !== "paid" && s.kind !== "not_enrolled",
  );
  const [amountText, setAmountText] = useState(suggested ? poundsText(suggested) : "");
  const [editing, setEditing] = useState(!suggested);
  const [method, setMethod] = useState<DoorMethod>("cash");
  const [reference, setReference] = useState("");
  const amount = parsePounds(amountText);
  const own = card.makeupClassId ? model.classes.get(card.makeupClassId) : undefined;
  const periodWord =
    card.ruleKind === "per_session"
      ? "sessions"
      : card.ruleKind === "monthly"
        ? "months"
        : "payments";

  const tone: keyof typeof TONES = done
    ? "positive"
    : s.kind === "paid"
      ? "positive"
      : s.kind === "due"
        ? "warning"
        : s.kind === "overdue"
          ? "negative"
          : s.kind === "makeup"
            ? "info"
            : "neutral";

  const headline = done
    ? t("Collected today: {amount}", { amount: money(collectedToday) })
    : s.kind === "paid"
      ? t("Paid · can go in")
      : s.kind === "due"
        ? t("Due today: {amount}", { amount: money(s.suggested) })
        : s.kind === "overdue"
          ? t(`Overdue: {n} ${periodWord} · {amount}`, {
              n: s.periods ?? 1,
              amount: money(s.owedBefore),
            })
          : s.kind === "makeup"
            ? t("Not in this group · make-up from {class}", { class: own?.code ?? "" })
            : t("Not enrolled in any class");

  const collect = () =>
    onAct({
      amount,
      method,
      reference: method === "cash" ? null : reference.trim() || null,
      additional: done,
    });
  const checkInOnly = () =>
    onAct({ amount: 0, method: "cash", reference: null, additional: false });

  return (
    <section
      aria-label={st.name}
      className={cn("flex flex-col gap-4 rounded-2xl border-2 p-4 shadow-sm md:p-5", TONES[tone])}
    >
      <header className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-xl font-semibold leading-tight">{st.name}</h2>
          <p className="mt-0.5 text-meta text-muted-foreground">
            <LedgerCode code={st.code} /> · {t(st.grade)} · <bdi dir="ltr">{st.phone}</bdi>
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="h-9 shrink-0 text-muted-foreground"
          onClick={onClose}
        >
          {t("Clear")}
        </Button>
      </header>

      <div>
        <p className="text-lg font-semibold leading-snug">{headline}</p>
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-meta text-muted-foreground">
          {card.present && (
            <span className="inline-flex items-center gap-1 font-medium text-positive">
              <Check className="size-3.5" /> {t("Already checked in")}
            </span>
          )}
          {s.kind === "makeup" && s.suggested > 0 && (
            <span>{t("Due: {amount}", { amount: money(s.suggested) })}</span>
          )}
          {s.credit > 0 && !done && (
            <span>{t("Credit: {amount}", { amount: money(s.credit) })}</span>
          )}
          {card.collected.map((p) => (
            <span key={p.id}>
              {p.receipt_no
                ? t("Receipt #{n}", { n: p.receipt_no })
                : t("Receipt number after syncing")}{" "}
              · {money(Number(p.amount_piastres))} · {p.by}
              {p.possible_duplicate_of ? ` · ${t("possible duplicate")}` : ""}
            </span>
          ))}
        </div>
      </div>

      {s.kind === "not_enrolled" ? (
        <Button asChild size="lg" variant="outline" className="h-12 text-base">
          <Link to="/students/$id" params={{ id: st.code }}>
            {t("Open the student's page to enroll")}
          </Link>
        </Button>
      ) : collecting ? (
        <div className="flex flex-col gap-3">
          {editing ? (
            <div className="flex items-center gap-2">
              <label htmlFor="door-amount" className="shrink-0 text-ui font-medium">
                {t("Amount (EGP)")}
              </label>
              <Input
                id="door-amount"
                inputMode="decimal"
                autoFocus
                value={amountText}
                onChange={(e) => setAmountText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && amount > 0) collect();
                }}
                className="num h-12 text-lg"
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="flex min-h-11 items-center justify-between rounded-lg border bg-card px-3 text-start"
            >
              <span className="num text-lg font-semibold">{money(amount)}</span>
              <span className="text-ui text-brand">{t("Different amount")}</span>
            </button>
          )}
          <div role="radiogroup" aria-label={t("Method")} className="grid grid-cols-3 gap-2">
            {(["cash", "instapay", "wallet"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={method === m}
                onClick={() => setMethod(m)}
                className={cn(
                  "min-h-11 rounded-lg border text-ui font-medium",
                  method === m ? "border-brand bg-brand text-primary-foreground" : "bg-card",
                )}
              >
                {t(m === "cash" ? "Cash" : m === "instapay" ? "InstaPay" : "Wallet")}
              </button>
            ))}
          </div>
          {method !== "cash" && (
            <Input
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder={t("Reference (optional)")}
              aria-label={t("Reference (optional)")}
              className="h-11"
              maxLength={60}
            />
          )}
          <Button
            size="lg"
            disabled={busy || amount <= 0}
            onClick={collect}
            className="h-14 text-lg"
          >
            {busy ? <Loader2 className="animate-spin" /> : <Check />}
            {done
              ? t("Collect {amount}", { amount: money(amount) })
              : t("Collect {amount} · check in", { amount: money(amount) })}
          </Button>
          {!card.present && (
            <Button
              variant="outline"
              size="lg"
              disabled={busy}
              onClick={checkInOnly}
              className="h-12 text-base"
            >
              {s.kind === "makeup" ? t("Make-up without paying") : t("Check in without paying")}
            </Button>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {!card.present && (
            <Button size="lg" disabled={busy} onClick={checkInOnly} className="h-14 text-lg">
              {busy ? <Loader2 className="animate-spin" /> : <Check />}
              {s.kind === "makeup" ? t("Check in as make-up") : t("Check in")}
            </Button>
          )}
          <Button
            variant="outline"
            size="lg"
            onClick={() => {
              setCollecting(true);
              setEditing(!suggested);
            }}
            className="h-12 text-base"
          >
            {done ? t("Collect more") : t("Collect a payment")}
          </Button>
        </div>
      )}
    </section>
  );
}

function LastAction({
  last,
  model,
  onUndo,
  centerName,
}: {
  last: Last;
  model: DoorModel;
  onUndo: () => void;
  centerName: string;
}) {
  const { t, lang } = useI18n();
  const [left, setLeft] = useState(() => Math.max(0, UNDO_MS - (Date.now() - last.at)));
  useEffect(() => {
    const id = setInterval(() => setLeft(Math.max(0, UNDO_MS - (Date.now() - last.at))), 250);
    return () => clearInterval(id);
  }, [last.at]);
  const o = last.outcome;
  // A payment queued offline gets its receipt number when it syncs: read it back from the refreshed model.
  const p = o.payment
    ? (model.paid
        .get(`${o.classId}|${o.studentId}`)
        ?.find((x) => x.id === o.payment!.id && x.receipt_no) ?? o.payment)
    : null;
  const money = (n: number) => formatMoney(n, lang);
  const receipt =
    p && p.receipt_no
      ? [
          t("Receipt #{n} — {center}", { n: p.receipt_no, center: centerName }),
          `${last.name} (${last.code})`,
          t("Amount: {amount} · {method}", {
            amount: money(Number(p.amount_piastres)),
            method: t(
              p.method === "cash" ? "Cash" : p.method === "instapay" ? "InstaPay" : "Wallet",
            ),
          }),
          new Date(p.at || Date.now()).toLocaleString(lang === "ar" ? "ar-EG" : "en-GB", {
            timeZone: "Africa/Cairo",
            dateStyle: "medium",
            timeStyle: "short",
          }),
        ].join("\n")
      : null;
  return (
    <div role="status" className="flex flex-col gap-2 rounded-xl border bg-card p-2.5">
      <p className="text-ui">
        <Check className="me-1 inline size-4 text-positive" />
        <span className="font-semibold">{last.name}</span> · {t("checked in")}
        {p && (
          <>
            {" "}
            · <span className="num font-semibold">{money(Number(p.amount_piastres))}</span>
            {" · "}
            {p.receipt_no ? t("Receipt #{n}", { n: p.receipt_no }) : t("not synced yet")}
          </>
        )}
      </p>
      {o.already && (
        <p className="rounded-md bg-warning-soft px-2 py-1 text-meta">
          {t(
            "Already collected on another device: receipt #{n} by {by}. Nothing new was recorded.",
            { n: o.already.receipt_no ?? "—", by: o.already.by },
          )}
        </p>
      )}
      {p?.possible_duplicate_of && (
        <p className="rounded-md bg-warning-soft px-2 py-1 text-meta">
          {t("Another device collected too. Both payments are kept for the owner to review.")}
        </p>
      )}
      <div className="flex gap-2">
        {receipt && last.phone && (
          <Button asChild variant="outline" className="h-11 flex-1">
            <a href={waLink(last.phone, receipt)} target="_blank" rel="noreferrer">
              <MessageCircle /> {t("WhatsApp receipt")}
            </a>
          </Button>
        )}
        {left > 0 && (
          <Button variant="outline" className="h-11 flex-1" onClick={onUndo}>
            <RotateCcw /> {t("Undo")} <span className="num">({Math.ceil(left / 1000)})</span>
          </Button>
        )}
      </div>
    </div>
  );
}
