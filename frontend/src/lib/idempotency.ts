// idempotency.ts — mint a per-submit-attempt idempotency key for the composite expense POST.
//
// The backend dedupes a composite create on a unique (trip, Idempotency-Key): an identical replay
// returns 200 (created=False) instead of a duplicate expense, and a same-key/different-payload
// resubmit is a 409 IDEMPOTENCY_KEY_PAYLOAD_MISMATCH (surfaced as a conflict, not a field error —
// see errors.ts). The STABILITY CONTRACT is the CALLER's responsibility, NOT this helper's:
//
//   * Mint ONE key per submit ATTEMPT (e.g. on form mount or first submit) and hold it in form
//     state / a ref.
//   * REUSE that same key across retries of the same attempt (network blip, transient 5xx) so the
//     server replays rather than duplicates.
//   * Mint a FRESH key ONLY after a successful create or an explicit form reset.
//
// Do NOT call newIdempotencyKey() in a render body — React re-renders would mint a new key every
// time, so a retry of the same submit would create a duplicate (Pitfall 3). This module only mints;
// two calls intentionally differ (idempotency.test.ts asserts this), which is exactly why the
// caller must hold the value stable.

/** Mint a fresh RFC-4122 v4 idempotency key. The caller MUST hold it stable per submit attempt. */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}
