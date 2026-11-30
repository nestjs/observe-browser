// The hermetic e2e tier: the built SDK in real Chrome, Firefox and WebKit,
// against a fake collector and fake backends, no Observe API.
//
//   npm run e2e                               (every installed browser)
//   E2E_BROWSERS=webkit npm run e2e           (some of them)
//   npm run e2e -- specs/04-errors            (some scenarios)
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "e2e-hermetic",
    root: fileURLToPath(new URL("../..", import.meta.url)),
    include: ["e2e/hermetic/specs/**/*.e2e.ts"],
    environment: "node",
    globalSetup: ["e2e/hermetic/global-setup.ts"],
    // Browsers are slower than jsdom, and some scenarios wait out a pause.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    teardownTimeout: 30_000,
    // Files run side by side, each driving every browser; within a file,
    // one test at a time. Timings are only ever asserted as lower bounds.
    maxWorkers: 3,
  },
});
