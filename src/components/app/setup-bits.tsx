import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { useCenter } from "@/lib/center-context";
import { initials } from "@/lib/center-config";
import { cn } from "@/lib/utils";

/** The center's logo (centers.logo_data), or its initials. */
export function CenterLogo({ className }: { className?: string }) {
  const { center } = useCenter();
  return center.logo_data ? (
    <img
      src={center.logo_data}
      alt=""
      className={cn("size-14 rounded-xl border bg-card object-contain", className)}
    />
  ) : (
    <span
      className={cn(
        "grid size-14 place-items-center rounded-xl border bg-muted text-lg font-medium text-muted-foreground",
        className,
      )}
    >
      {initials(center.name)}
    </span>
  );
}

/** One answer of a radio group, as a large tappable card. */
export function Choice({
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
        "flex min-h-11 items-center gap-3 rounded-lg border px-4 py-3 text-start transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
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
          "grid size-5 shrink-0 place-items-center rounded-full border",
          selected && "border-primary bg-primary text-primary-foreground",
        )}
      >
        {selected && <Check className="size-3" />}
      </span>
    </button>
  );
}
