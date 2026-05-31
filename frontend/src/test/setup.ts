// Vitest global setup. Referenced by vite.config.ts `test.setupFiles`.
//
// Minimal in plan 05-01 (only the parity build-assertion runs here). Plan 05-03
// expands this with the MSW request-mocking server (server.listen / resetHandlers
// / close) for the api-client and component tests.
import "@testing-library/jest-dom/vitest";
