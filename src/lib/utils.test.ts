import { describe, expect, it } from "vitest";
import { cn } from "./utils";

describe("cn", () => {
  it("keeps a text colour next to the project's own font sizes", () => {
    for (const size of ["meta", "ui", "section-title", "page-title", "metric", "metric-sm"])
      expect(cn("text-primary-foreground", `text-${size}`)).toBe(
        `text-primary-foreground text-${size}`,
      );
  });
  it("still lets a later font size or colour win over an earlier one", () => {
    expect(cn("text-sm", "text-section-title")).toBe("text-section-title");
    expect(cn("text-foreground", "text-brand")).toBe("text-brand");
  });
});
