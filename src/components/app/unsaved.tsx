import { RotateCcw } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { useSaveQueue } from "@/lib/money/save-queue";
import type { SaveState } from "@/lib/money/hooks";
import { Pill } from "@/components/app/ui";
import { fmtNum } from "@/lib/l10n";

/**
 * Header strip for real centers: what is still saving and what is "not saved yet", with Retry. Nothing shows when
 * every change is saved. Money is never left silently unsaved.
 */
export function UnsavedBar() {
  const { t, lang } = useI18n();
  const { jobs, retry } = useSaveQueue();
  const failed = jobs.filter((j) => j.state === "failed");
  if (!jobs.length) return null;
  if (!failed.length)
    return (
      <div
        role="status"
        className="flex items-center justify-center gap-1.5 border-t bg-muted px-4 py-1 text-meta text-muted-foreground"
      >
        <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-muted-foreground" />
        {t("Saving {n} changes…", { n: fmtNum(jobs.length, lang) })}
      </div>
    );
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-t bg-warning-soft px-4 py-1 text-meta text-foreground"
    >
      <span className="flex items-center gap-1.5">
        <span className="size-1.5 shrink-0 rounded-full bg-warning" />
        <span className="font-medium">
          {t("{n} changes not saved yet", { n: fmtNum(failed.length, lang) })}
        </span>
        <span className="hidden text-muted-foreground sm:inline">
          · {t(failed[0]!.error ?? "Could not save. Check the connection.")}
        </span>
      </span>
      <button
        type="button"
        onClick={() => retry()}
        className="inline-flex items-center gap-1 font-medium text-brand hover:underline"
      >
        <RotateCcw className="size-3.5" />
        {t("Retry")}
      </button>
    </div>
  );
}

/** Shown above figures that could not be loaded, so zeros are never mistaken for real totals. */
export function LoadError({ error, retry }: { error: unknown; retry: () => void }) {
  const { t } = useI18n();
  if (!error) return null;
  return (
    <p
      role="alert"
      className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive"
    >
      {t(error instanceof Error && error.message ? error.message : "Could not load the figures.")}
      <button
        type="button"
        onClick={retry}
        className="inline-flex items-center gap-1 font-medium text-brand hover:underline"
      >
        <RotateCcw className="size-3.5" />
        {t("Retry")}
      </button>
    </p>
  );
}

/** Beside a row that is still in the save queue: "Saving…" or "Not saved yet" with Retry. */
export function SaveBadge({
  state,
  saveKey,
  error,
}: {
  state: SaveState | undefined;
  saveKey?: string | undefined;
  error?: string | undefined;
}) {
  const { t } = useI18n();
  const { retry } = useSaveQueue();
  if (!state) return null;
  if (state === "saving") return <Pill tone="neutral">{t("Saving…")}</Pill>;
  return (
    <span className="inline-flex items-center gap-1" title={error ? t(error) : undefined}>
      <Pill tone="warning" dot>
        {t("Not saved yet")}
      </Pill>
      <button
        type="button"
        onClick={() => retry(saveKey)}
        className="text-meta font-medium text-brand hover:underline"
      >
        {t("Retry")}
      </button>
    </span>
  );
}
