import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * The project's own font sizes (`--text-*` in src/styles.css). Without them tailwind-merge reads `text-ui` or
 * `text-section-title` as a text colour and drops the real colour class beside it (a Finalize button lost its
 * `text-primary-foreground` and showed an unreadable label).
 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: { text: ["meta", "ui", "section-title", "page-title", "metric", "metric-sm"] },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
