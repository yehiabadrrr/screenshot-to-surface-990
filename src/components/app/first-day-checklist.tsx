import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Check, ChevronLeft, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { useCenter } from "@/lib/center-context";
import { useProgress, useLocalCenter } from "@/lib/setup/queries";
import { homeFor, type ConsoleRoute } from "@/lib/access";
import { fmtNum } from "@/lib/l10n";
import { CHECKLIST } from "@/lib/setup/checklist";
import { cn } from "@/lib/utils";

const storageKey = (center: string, user: string) => `markazly-checklist:${center}:${user}`;

/**
 * A first-day checklist on the role's home screen. Dismissing it is remembered for this person and center in this
 * browser; it disappears by itself once every step is done. Not shown in the Demo Center or /demo.
 */
export function FirstDayChecklist({ home }: { home: ConsoleRoute }) {
  const { t, lang } = useI18n();
  const { center, user, role } = useCenter();
  const local = useLocalCenter();
  const progress = useProgress();
  const key = storageKey(center.id, user.id);
  // Read after mount (SSR-safe); hidden until then so it never flashes after a dismissal.
  const [dismissed, setDismissed] = useState(true);
  useEffect(() => {
    try {
      setDismissed(localStorage.getItem(key) === "dismissed");
    } catch {
      setDismissed(false);
    }
  }, [key]);

  if (local || homeFor(role) !== home || dismissed || !progress.data) return null;
  const steps = CHECKLIST[role];
  const done = steps.filter((s) => progress.data![s.done]).length;
  if (done === steps.length) return null;
  const next = steps.find((s) => !progress.data![s.done]);
  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(key, "dismissed");
    } catch {
      /* hidden for this visit only */
    }
  };

  return (
    <section
      aria-labelledby="first-day-title"
      className="surface mb-5 overflow-hidden border-primary/30"
    >
      <div className="flex items-start gap-3 px-4 pt-4 sm:px-5">
        <div className="min-w-0 flex-1">
          <h2 id="first-day-title" className="text-section-title font-medium">
            {t("Your first day")}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t("{done} of {total} done", {
              done: fmtNum(done, lang),
              total: fmtNum(steps.length, lang),
            })}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="-me-2 -mt-1 size-9 text-muted-foreground"
          aria-label={t("Hide the first-day list")}
          onClick={dismiss}
        >
          <X />
        </Button>
      </div>
      <div className="mx-4 mt-3 h-1.5 overflow-hidden rounded-full bg-muted sm:mx-5" aria-hidden>
        <div
          className="h-full rounded-full bg-primary transition-all"
          style={{ width: `${(done / steps.length) * 100}%` }}
        />
      </div>
      <ol className="mt-2 divide-y">
        {steps.map((s) => {
          const ok = progress.data![s.done];
          const isNext = s === next;
          return (
            <li key={s.done}>
              <Link
                to={s.to as "/students"}
                className={cn(
                  "flex min-h-12 items-center gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-muted/50 sm:px-5",
                  ok && "text-muted-foreground",
                )}
              >
                <span
                  className={cn(
                    "grid size-6 shrink-0 place-items-center rounded-full border",
                    ok && "border-positive bg-positive text-white",
                    isNext && "border-primary",
                  )}
                >
                  {ok && <Check className="size-3.5" />}
                </span>
                <span
                  className={cn("min-w-0 flex-1", ok && "line-through", isNext && "font-medium")}
                >
                  {t(s.label)}
                </span>
                {!ok && <ChevronLeft className="size-4 text-muted-foreground ltr:rotate-180" />}
              </Link>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
