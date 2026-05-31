// idempotency.test.ts — RED-first spec for the per-submit-attempt idempotency key.
//
// The composite add-expense POST sends an `Idempotency-Key` header so a re-sent SAME attempt
// replays (server 200, created=False) instead of duplicating the expense; a same-key/different-
// payload resubmit is a 409 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH (surfaced as a conflict). The
// stability contract is the CALLER's: mint ONE key per submit attempt (held in form state/ref),
// reuse it across retries, mint a fresh one only after success/reset (Pitfall 3 — never per
// render). This helper just mints a fresh uuid; the test documents that two mints differ (so the
// caller must hold it stable).

import { describe, expect, it } from "vitest";

import { newIdempotencyKey } from "./idempotency";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

describe("newIdempotencyKey", () => {
  it("returns a uuid-shaped string", () => {
    expect(newIdempotencyKey()).toMatch(UUID_RE);
  });

  it("two calls are distinct (so the caller must hold ONE key stable per submit attempt)", () => {
    expect(newIdempotencyKey()).not.toBe(newIdempotencyKey());
  });
});
