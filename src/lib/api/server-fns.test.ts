import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * TanStack Start turns only `export const name = createServerFn(...)` into a server endpoint. A server function
 * built inside a helper (`const make = () => createServerFn()...`) is left as plain code and runs in the browser,
 * where the signed-in Supabase client does not exist ("Cannot read properties of undefined (reading 'rpc')").
 */
describe("server functions", () => {
  const dir = path.resolve(__dirname);
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  it.each(files)("%s declares every server function as a top-level export", (file) => {
    const src = readFileSync(path.join(dir, file), "utf8");
    const calls = [...src.matchAll(/^(.*)createServerFn\(/gm)]
      .map((m) => m[1]!)
      .filter((prefix) => !prefix.trimStart().startsWith("*") && !prefix.includes("`"));
    for (const prefix of calls) expect(prefix).toMatch(/^export const \w+ = $/);
  });
});
