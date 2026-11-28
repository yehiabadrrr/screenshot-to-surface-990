import { defineConfig } from "vitest/config";
import path from "node:path";

/** `npm run test:rls-live`: only the live RLS suite, against the Supabase TEST project. */
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/test/rls-live.test.ts"],
    testTimeout: 60_000,
    fileParallelism: false,
  },
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
});
