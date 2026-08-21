// Vitest global setup. Referenced by vite.config.ts `test.setupFiles`; runs for EVERY test file.
//
// Wires two things for the whole suite:
//   1. @testing-library/jest-dom matchers (toBeInTheDocument, etc.) — added in 05-01.
//   2. The shared MSW request-mocking server (05-03): handlers returning the REAL DTO shapes
//      (the reconciled Greek-trip fixtures) for every consumed route. Component/data tests run
//      against this without a live backend (live integration is deferred HUMAN-UAT).
//   3. A clean `localStorage` per test (Ф2). `features/add-expense/formDraft.ts` is the first
//      persistence this app has ever had, and it does its job: a bill typed in one test is a
//      DRAFT, and jsdom hands the next test in the same file the same store — so without this,
//      the expense form comes up pre-filled with the previous test's total and the failure looks
//      like a bug in whatever that next test was about. Cleared here rather than in one suite
//      because every future screen that persists anything inherits the same trap.
//
// Lifecycle: listen before all tests, RESET handlers after each test (so a test's `server.use(...)`
// override never leaks into the next), close after all. `onUnhandledRequest: "bypass"` keeps the
// shared server from erroring on requests a test file's OWN local MSW server intends to handle
// (e.g. src/api/client.test.ts runs a file-local server with its own per-test handlers).

import { afterAll, afterEach, beforeAll } from "vitest";

import "@testing-library/jest-dom/vitest";

import { server } from "./handlers";

beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterEach(() => {
  server.resetHandlers();
  try {
    globalThis.localStorage?.clear();
  } catch {
    // No store in this environment (or one that refuses access) — nothing to leak either.
  }
});
afterAll(() => server.close());
