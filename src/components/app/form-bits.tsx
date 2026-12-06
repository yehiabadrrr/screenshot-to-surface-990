import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** Optional fields: collapsed until the person asks for them ("Required fields only"). */
export function MoreDetails({
  children,
  defaultOpen = false,
  label = "More details",
}: {
  children: ReactNode;
  defaultOpen?: boolean;
  label?: string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-lg border">
      <CollapsibleTrigger className="flex min-h-11 w-full items-center justify-between gap-2 px-3 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span>
          {t(label)} <span className="font-normal text-muted-foreground">· {t("optional")}</span>
        </span>
        <ChevronDown
          className={cn("size-4 text-muted-foreground transition-transform", open && "rotate-180")}
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-3 border-t px-3 pt-3 pb-3">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * An Egyptian mobile number as people type it: Arabic digits, +20, spaces and dashes are fine. The value is what
 * they typed; `parsePhone` turns it into 01xxxxxxxxx (or null) when the form is submitted.
 */
export function PhoneField({
  id,
  label,
  value,
  onChange,
  error,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  error?: string | undefined;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        dir="ltr"
        inputMode="tel"
        autoComplete="tel"
        placeholder="01xxxxxxxxx"
        value={value}
        maxLength={20}
        aria-invalid={!!error}
        onChange={(e) => onChange(e.target.value)}
      />
      {error && (
        <p className="text-xs text-destructive" role="alert">
          {t(error)}
        </p>
      )}
    </div>
  );
}
