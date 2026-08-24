/// <reference types="vitest/config" />
// vitest.config.ts — the TEST-only overlay on top of vite.config.ts.
//
// It exists for one reason: the suite's per-test budget. Vitest's default `testTimeout` is 5000ms,
// and this suite spends most of a run's wall clock in `environment` (jsdom setup — 280-470s across
// a full run against 100-235s of actual test time). Under that load individual tests in the heavy
// screen files (CreateTripPage, ExpenseDetailPage) crossed 5000ms and failed with
// "Test timed out in 5000ms" while passing in isolation — a flake that says nothing about the code
// under test. Raising the ceiling globally is the fix; a per-file timeout would only move the flake
// to whichever file grows next.
//
// Vitest prefers this file over vite.config.ts, so it MERGES the app config in rather than
// replacing it — without the merge the React plugin and the MSW/jest-dom setup file would be gone.
import { defineConfig, mergeConfig } from "vitest/config";

import viteConfig from "./vite.config";

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      // The per-test ceiling. Not a licence for slow tests: nothing here should need seconds — it
      // is headroom for a cold jsdom under a fully parallel run.
      testTimeout: 15_000,
      // beforeEach/afterEach pay the same tax (MSW listen + jsdom teardown), so they get the same
      // headroom; a hook that times out fails the whole file, not one test.
      hookTimeout: 15_000,
    },
  }),
);
