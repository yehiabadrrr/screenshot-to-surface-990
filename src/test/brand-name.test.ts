// @vitest-environment node
/**
 * The brand is "Markezly" (Arabic "مركزلي"). The old Latin spelling must not reach anything people see: UI text and
 * translations, page titles and meta tags, the landing page, WhatsApp texts, email templates and public assets.
 *
 * Code comments are ignored. Lowercase identifiers stay on purpose and are not user-facing: browser-storage keys
 * ("markazly-center", "markazly-auth"…), database settings ("markazly.amending"), and the domain "markazly.dev",
 * which changes in its own step. The check is case-sensitive, so only the capitalized brand name fails.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");
const OLD = ["Mark", "azly"].join(""); // split so this file never matches itself

function files(dir: string, exts: RegExp): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return files(full, exts);
    return exts.test(name) ? [full] : [];
  });
}

/** Removes block and line comments from TypeScript, CSS and HTML; string contents are kept. */
function withoutComments(src: string) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

const sources = [
  ...files(path.join(ROOT, "src"), /\.(tsx?|css)$/).filter((f) => !/\.test\.tsx?$/.test(f)),
  ...files(path.join(ROOT, "supabase/remote"), /\.(html|toml)$/),
  ...files(path.join(ROOT, "public"), /\.(html|json|webmanifest|svg|txt)$/),
];

describe("brand name", () => {
  it("scans the app, the email templates and public assets", () => {
    expect(sources.length).toBeGreaterThan(50);
  });

  it(`no user-facing string says "${OLD}"`, () => {
    const hits = sources.flatMap((file) =>
      withoutComments(readFileSync(file, "utf8"))
        .split("\n")
        .map((line, i) => ({ line, i }))
        .filter(({ line }) => line.includes(OLD))
        .map(({ line, i }) => `${path.relative(ROOT, file)}:${i + 1}: ${line.trim()}`),
    );
    expect(hits).toEqual([]);
  });

  it("the new name is what people see", () => {
    const read = (f: string) => readFileSync(path.join(ROOT, f), "utf8");
    expect(read("src/lib/head.ts")).toContain("— Markezly");
    expect(read("src/components/app/shell.tsx")).toContain("Markezly");
    expect(read("src/components/landing/copy.ts")).toContain('brand: "Markezly"');
    // The Arabic name stays as it is.
    expect(read("src/components/landing/copy.ts")).toContain('brand: "مركزلي"');
  });
});
