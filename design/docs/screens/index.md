# Screen implementation specs — index

One spec per screen. Each gives the route, layout (mobile + desktop), React component tree, local vs
server state, interactions, API calls, the distinct states to render, validation, the design-system
classes it relies on, accessibility/motion notes, and screen-specific gotchas.

**Read first:** `../../CLAUDE.md` (build manual) → `../../SPEC.md` (design contract + sample data) →
`../../balances.html` (gold-standard reference screen). Then the spec for the screen you're building.

The client does **NO money math** — every split, share, roll-up, and balance is server-computed and
returned (see `CLAUDE.md` §5 and §9). The specs reflect that throughout.

## Build in this order

| # | Spec | Route | What it does | Key states |
|---|---|---|---|---|
| 1 | [login.md](login.md) | `/login` ⇄ `/register` | Email + password auth | idle · submitting · invalid-creds (401) · 5xx · success→balances |
| 2 | [trips.md](trips.md) | `/trips` | Trip list + first-run empty | loading · empty · normal · 403 · 401→login |
| 3 | [create-trip.md](create-trip.md) | `/trips/new` | Create + guided setup, live payer preview | normal · 422-per-step · 5xx (draft kept) · success toast |
| 4 | [balances.md](balances.md) ⭐ | `/trips/:tripId/balances` | **Home** — per-payer net + directed edge list | loading · normal · **all-settled** · 403 · 401 |
| 5 | [add-expense.md](add-expense.md) ⭐ | `/trips/:tripId/expenses/new` | Hero branching survey A→H, single submit | loading · normal · pending · in-form invalid · 422→step · 5xx · success |
| 6 | [expense-detail.md](expense-detail.md) | `/trips/:tripId/expenses/:id` | Show-the-math + reconciliation + receipt | loading · normal · soft-deleted · receipt sub-states · 403 · 401 |
| 7 | [history.md](history.md) | `/trips/:tripId/history` | Chronological ledger, infinite scroll | loading · empty · day-groups · soft-deleted+restore · settle-up rows |
| 8 | [reports.md](reports.md) | `/trips/:tripId/reports` | By-category / by-person tabs, chart + table | loading · empty · normal (both tabs) · error |
| 9 | [settle-up.md](settle-up.md) | `/trips/:tripId/settle` | Recorded transfer claim, pre-filled from an edge | normal · pending · validation · success toast |
| 10 | [states.md](states.md) | (cross-cutting gallery) | Canonical loading/empty/all-settled/error/403/session-expired patterns | reference for every data route |

⭐ = the two hero screens; build them most carefully. `balances.html` is the gold-standard reference for
layout, money formatting, and the directed-debt row pattern; `add-expense` is the hardest logic (the
survey state machine + the no-client-math submit→server-breakdown contract).

## Cross-cutting (applies to every data route)

`states.md` is the canonical gallery — keep **loading ≠ empty ≠ all-settled ≠ error** visually distinct.
Error variants: retryable network/5xx · `403` "you don't have access to this trip" · `401` session-expired
→ redirect to login. Success toasts on create / edit / delete / settle.
