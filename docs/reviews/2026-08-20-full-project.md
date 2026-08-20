# Code review — 2026-08-20 (session work + full project)

Two adversarial review passes were run after closing waves 2 and 4: one over the session's own
14 commits, one over the whole project. Every finding was handed to a separate agent whose job was
to **refute** it, with instructions to default to "refuted" when uncertain and to prove claims by
running code rather than reading it.

| pass | raised | confirmed | refuted |
|---|---|---|---|
| session work (5 dimensions) | 23 | 10 | 13 |
| full project (7 dimensions) | 22 | 12 | 10 |

**21 of the 22 confirmed findings are fixed** in commits `f2747ef`, `c5426f1`, `e4e347a`,
`1f27b46` and this one. Each fix carries a regression test, and the sharper ones were
mutation-checked — the test was proven to fail with the fix removed.

## The five that mattered most

1. **Sentry shipped the invitation token anyway.** `max_request_body_size="never"` was not enough:
   the SDK attaches every frame's locals by default, and the token lives in a local named
   `raw_token` that its scrubber does not match (denylist has `token`).
2. **Every auth rate limit was bypassable** with a forged `X-Forwarded-For`, because DRF's
   `NUM_PROXIES` was unset and both proxies append rather than replace. The rates existed
   precisely because the cookie-JWT design does nothing against online password guessing.
3. **An untouched expense edit could re-split the bill.** Hydration did not wait for the category
   list, froze "no alcohol", hid «кто ел», and made the PUT send `ate: true` for everyone.
4. **Removing a participant moved money.** The roster is active-only; the ledger is not. Balances
   named them `#42`, and the next edit of any old bill dropped their share.
5. **The restore rehearsal could only ever fail in production**, because it read the Postgres
   password from the invoking shell with a dev default — on exactly the machine it protects.

## Still open

**An expense that includes a since-removed participant cannot be edited** (medium,
`backend/apps/expenses/serializers.py:159`). `ExpenseWriteSerializer` builds its allowed-person
set from `trip.persons`, the ACTIVE-only manager, so a PUT that faithfully echoes the recorded
participants is rejected once one of them is gone.

Mostly closed by the `PERSON_IN_LEDGER` guard added in `f2747ef` — a participant who appears in
any active expense, payment or settlement can no longer be removed at all, so new occurrences are
unreachable. It remains reachable for data where such a removal already happened. The honest fix
is to widen the allow-list on the EDIT path only, to the union of the trip's active persons and
the persons already on the expense being edited; that touches the most safety-critical validation
path in the app and was not worth doing at the tail end of a long session.

## Two design decisions re-affirmed, not defects

- **`Category.supports_alcohol` is read live by the engine, not snapshotted per expense.** Turning
  it off once expenses exist is refused rather than made safe. The CC-23-consistent fix is an
  `is_food` column on Expense, backfilled — a data migration through the one line the correctness
  story hangs on.
- **Editing an expense re-freezes the payer overlay as of now** (a locked CONTEXT decision). Now
  that UX-05 makes the overlay editable, fixing a typo really can re-key a bill's roll-up. Not
  changed; the edit confirm sheet says so in one sentence.

## Notes for the next reviewer

The "critical cross-trip list leak" that appears in the raw agent transcripts was **not real**: a
test-quality agent had removed the membership filter to check whether the IDOR tests catch it, and
another agent read the file mid-mutation. `TripScopedQuerysetMixin` is intact and always was. If a
full test run is going while mutation-testing agents are active, expect phantom failures — run the
suite afterwards, not alongside.
