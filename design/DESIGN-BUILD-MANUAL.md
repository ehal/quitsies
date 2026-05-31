# CLAUDE.md — Trip Budget Planner

This repo is a **design handoff**, not an app yet. It contains a complete, high-fidelity
HTML mockup set plus a W3C DTCG design-token system for a money/ledger web app. **Your job
is to implement it as a production React single-page app.** The mockups are the visual +
interaction source of truth; this file is your operating manual; `SPEC.md` is the design-system
contract; `docs/screens/*.md` are the per-screen build specs.

> Read order before writing code: **this file → `SPEC.md` → `design-system.css` → `balances.html`
> (the gold-standard reference screen) → the `docs/screens/*.md` for the screen you're building.**

---

## 1. The product in one line

**Trip Budget Planner** answers one question for a group on a trip: **"who owes whom, and how much."**
A group sets up a trip (participants, who pays for whom, one currency), logs shared expenses, and the
app shows the netted, directed **who-owes-whom**. It is a **ledger product**: numbers must read as
**exact and trustworthy**. The common case (everyone present, everyone ate, one person paid) must be
**1–2 taps**. Mobile-first, scaling cleanly to tablet/desktop. **Balances is the home** inside a trip.

---

## 2. What's in this repo

| File | Role | Use it as |
|---|---|---|
| `tokens.json` | W3C DTCG tokens, primitive→semantic, light theme | Token source of truth (optionally regenerate CSS from it) |
| `design-system.css` | Tokens → CSS custom properties + component classes | **Keep it.** The styling foundation — port to React, don't re-author |
| `SPEC.md` | Design-system contract + sample data + art-direction rules | Binding visual/UX rules + the verbatim Greek-trip sample data |
| `index.html` | Launcher / overview of all screens | Map of the deliverable; not a product route |
| `login.html` `trips.html` `create-trip.html` `balances.html` `add-expense.html` `expense-detail.html` `history.html` `reports.html` `settle-up.html` `states.html` | The 10 high-fidelity mockups, each with its states | **Reference targets** — open in a browser to see the goal, then port to React |
| `docs/screens/*.md` | Per-screen implementation specs | Component tree, state, API, states, validation per screen |

**The mockups are reference, not source.** Do not ship the raw HTML. Port each screen to React
components that reuse `design-system.css` classes. Keep `tokens.json` + `design-system.css` as the
foundation so the visual system survives the port intact.

---

## 3. Recommended stack

- **Vite + React 18 + TypeScript** — SPA, fast HMR.
- **React Router** — the routes in §7.
- **TanStack Query (React Query)** — server state. **Critical**: because the client does no money math
  (§5), every amount is server-owned; React Query is how you fetch/cache/invalidate the server's truth.
- **Styling: keep `design-system.css`** (global import) + optional CSS Modules for screen-only rules.
  Don't introduce Tailwind/MUI/Chakra — they'd fight the hand-tuned token system and reintroduce the
  generic look the brief forbids.
- **Forms: react-hook-form + zod** — the guided expense entry is a branching survey with real validation.
- *(Optional)* **Style Dictionary** to regenerate the CSS custom properties from `tokens.json` if you
  want a single source. Not required — `design-system.css` already encodes the semantic layer.

---

## 4. The design pipeline — don't reinvent the look

`tokens.json` (DTCG primitive → semantic) is already realized in `design-system.css` as CSS custom
properties (`--accent`, `--fg`, `--surface`, `--sp-*`, `--r-*`, `--e1..e3`, `--font-*`) **and** a
component class vocabulary. Build **thin React wrappers** over these classes — keep the class names.

Type scale: `.t-display-lg .t-display .t-title .t-heading .t-body .t-caption .t-micro .t-kicker`
(one family, weight-driven hierarchy).
Core classes you'll wrap: `.app .app-header .bottom-nav .side-rail .page-head` (shell);
`.page-narrow/.page-read/.page-wide .dash-2col.aside/.even` (desktop layout); `.card .card-pad .card-link`;
`.btn .btn-primary/.secondary/.ghost/.danger .btn-block/.sm/.lg`; `.field .label .hint .input .select
.input-error .field-error .input-affix`; `.chip` (the only pill); `.avatar (.payer .sm)`; `.row .edge`;
`.status .tag .segmented`; `.sheet .sheet-scrim .sheet-grip`; `.skeleton .empty .toast .banner .reconcile`;
`.money` (with `.cur` / `.minor` wrappers); helpers `.stack .cluster .between .divider .section-label .icon-btn`.

Suggested primitive components: `AppShell`, `Money`, `Button`, `Card`, `Field`/`Input`/`Select`,
`Chip`, `Avatar`, `DebtEdge`, `Row`, `Sheet`, `Toast`, `Skeleton`, `EmptyState`, `ErrorState`,
`Banner`, `Segmented`, `Status`, `Tag`, `Reconcile`.

---

## 5. Hard rules (from the brief — non-negotiable)

- **The client does NO money math.** The server computes every split, per-person share, alcohol/food
  component, per-payer roll-up, and balance, and returns confirmed values. The UI only **displays** and
  **formats** them. Never derive a share, net, roll-up, or balance client-side.
  - *Sole exception:* the expense form may **sum the user's own typed payer amounts vs. the typed total**
    to drive the live "paid so far / remaining / over by" feedback. That is input echo for instant
    validation, not split math — the server re-validates and the post-submit breakdown is server-confirmed.
- **Light theme only (v1).** Tokens are authored semantically so dark mode can be added later without
  restructuring — keep the semantic layer; don't hardcode hex in components.
- **Money formatting:** tabular lining numerals, right-aligned; currency symbol + minor units subordinate
  to magnitude (`.money` + `.cur` + `.minor`). Use `Intl.NumberFormat` with the **trip's** currency;
  **minor-units are data-driven** — don't hardcode 2 decimals. Money never sits in a gradient/glow and
  **never animates at rest**.
- **Debt direction is explicit:** debtor → arrow → creditor + **sign + label**, colorblind-safe — never
  red/green alone. credit/"you are owed" = teal `+`; debit/"you owe" = amber `−`; settled = calm grey,
  **not** an error.
- **One accent (coral), used sparingly** — primary actions, active states, brand moments only. Pill radius
  **only** on participant `.chip`s. One light source for shadows. No glassmorphism/glow/neon.
- **Icons:** inline line SVG, single stroke weight, Lucide/Feather style. **No emoji.** No icon-per-heading.
- **Accessibility & motion:** hit targets ≥44px; visible `:focus-visible` rings on every interactive control;
  honor `prefers-reduced-motion`; motion 120–220ms ease-out. **Never use `scrollIntoView`** (it breaks the
  embedded preview) — scroll via refs / `window.scrollTo`.

---

## 6. Out of scope — DO NOT build (v1)

Debt-simplification / "minimize transfers" (v1 shows only pairwise edges); auto-resolving the
multi-payer-multi-debtor case (it is **rejected** with a recoverable message that returns the user to the
payer step — do not auto-decompose); multi-currency / FX (one trip = one currency); OCR / scan-to-fill
(receipt is an attachment only); in-app real payments (settle-up is a **recorded claim** money moved
outside the app, not a transfer); Telegram-bot / native-mobile screens; generic shares/percentages/weights
split UI; recurring expenses; comments/chat; push-notification management; trip-wide activity feed (only a
per-expense audit trail); CSV/PDF export; forgot-password / email-verification; "remember me" / token-paste auth.

---

## 7. Information architecture / routes

**Unauthenticated:** `/login` ⇄ `/register` (email + password, inline invalid-credentials error).

**Authenticated app shell** — desktop `.side-rail`, mobile `.app-header` + `.bottom-nav`, persistent
active-trip context (header shows trip name + currency; switcher returns to the trip list):

| Route | Screen | Mockup |
|---|---|---|
| `/trips` | Trip list ("My Trips") + first-run empty | `trips.html` |
| `/trips/new` | Create trip + guided setup | `create-trip.html` |
| `/trips/:tripId` | → redirect to balances (trip home) | — |
| `/trips/:tripId/balances` | **Balances — who owes whom (HOME)** | `balances.html` |
| `/trips/:tripId/expenses/new` | Guided expense entry (hero flow) | `add-expense.html` |
| `/trips/:tripId/expenses/:expenseId` | Expense detail / show-the-math + receipt | `expense-detail.html` |
| `/trips/:tripId/history` | Chronological ledger (infinite scroll) | `history.html` |
| `/trips/:tripId/reports` | Reports (by category / by person) | `reports.html` |
| `/trips/:tripId/settle` | Settle-up (pre-filled from a balances edge) | `settle-up.html` |

**Cross-cutting states on every data route** (`states.html` is the gallery): loading skeleton ≠ empty ≠
"all settled" ≠ error. Errors: retryable network/5xx; `401` session-expired → login; `403` "you don't have
access to this trip". Success toasts on create/edit/delete/settle.

---

## 8. Data model (shape, not final schema)

```ts
type Trip      = { id; name; currency; minorUnits; members: Member[]; payerNodes: string[] }
type Member    = { id; name; initials; settlesVia: string | 'self' } // payer OVERLAY, not "couples"
// payerNodes = members who settle for self → Женя / Толя / Тимофей. Balances roll up to these.

type Expense   = { id; tripId; category; date; total; active: boolean;
                   participants: string[]; ate: string[]; drank: string[];
                   alcoholLines: AlcoholLine[]; payers: Payer[]; receiptId?: string }
type AlcoholLine = { mode: 'by-volume' | 'by-item'; unitPrice: number; qty: number } // qty ≥0; by-item ⇒ integer
type Payer     = { memberId: string; amount: number } // Σ amount === total, exactly

// Server-computed (client never derives these):
type SplitResult = { foodComponent; alcoholComponent; perPersonShares[]; perPayerCharge[]; reconciliation }
type BalanceEdge = { fromPayerId; toPayerId; amount } // directed pairwise
type SettleUp    = { id; fromPayerId; toPayerId; amount; date } // single from → single to
```

**Sample data is verbatim in `SPEC.md` §"Sample data"** — the 6-person Greek-islands trip, three payer
nodes (Женя/Толя/Тимофей), the balance edges that sum to zero, and the five sample expenses. Use it
exactly in fixtures so screens match the mockups.

---

## 9. API contract (the shape the UI expects — server is the source of truth for every amount)

- `POST /trips`, `GET /trips`, `GET /trips/:id`
- `POST /trips/:id/expenses` → **server computes** and returns `SplitResult`. On invalid input → `422`
  with **field-scoped** errors (mapped back to the survey step). The 2+-net-owed-AND-2+-net-owe case → `422`
  "ambiguous, fix the payers" (recoverable, returns to payer step — not auto-split).
- `GET /trips/:id/balances` → `{ perPayer[], edges[] }` (the set sums to zero).
- `POST /trips/:id/settlements` (single from-payer → single to-payer).
- Expenses soft-delete: `DELETE` with a **reason**; `GET /history` returns deleted rows (shown struck-through,
  with who deleted + reason) + a `POST .../restore`.
- Receipts: `POST` upload → states no-receipt / uploading / attached-thumbnail / full-lightbox / upload-error.
- Errors: `401` session-expired → login; `403` no-access → "you don't have access to this trip"; `5xx` retryable.

**Validation (server-authoritative; UI mirrors for instant feedback, scoped to its step):** total ≥ 0;
Σ(payers) === total (under/over/empty all flagged); each payer amount > 0; if alcohol > 0 there must be a
drinker; alcohol ≤ total (equal = alcohol-only bill, OK); a positive bill needs ≥1 participant. A **€0.00
"comped" expense is valid** — render it as a calm normal row, not an error.

---

## 10. Build order

1. **Scaffold** — Vite + TS + Router + Query; import `tokens.json` concept + `design-system.css`; currency/
   money context (`Intl.NumberFormat`, trip-driven minor units).
2. **Primitives** — `AppShell` (side-rail + bottom-nav + header), `Money`, `Button`, `Card`, `Field`/`Input`,
   `Chip`, `DebtEdge`, `Sheet`, `Toast`, `Skeleton`, `EmptyState`, `ErrorState` (403 / session / 5xx), `Banner`.
3. **Auth** — login/register, inline invalid-credentials.
4. **Trip context** — trips list + first-run empty; create/guided-setup; active-trip provider + switcher.
5. **Balances (home)** — per-payer signed position + directed edge list + record-payment shortcut + celebrated
   all-settled state.
6. **Guided expense entry** — the hardest: the branching survey state machine (A→H), single submit,
   pending→success(server breakdown)→failure(restore inputs, error on the right step).
7. **Expense detail / show-the-math** — reconciliation, receipt states, delete-with-reason, audit.
8. **History** — infinite scroll, day groups, soft-deleted + restore, distinct settle-up transfer rows.
9. **Reports** — by-category + by-person tabs, chart + table, empty states.
10. **Settle-up** — sheet pre-filled from a balances edge.
11. **States pass** — make loading ≠ empty ≠ all-settled ≠ error distinct on every route; a11y + motion sweep.

---

## 11. Conventions recap

- Reuse `design-system.css` classes; add only screen-local CSS. Never redefine tokens or core components.
- All money through the `Money` component (tabular, right-aligned, subordinate symbol/minor units). No client math.
- `:focus-visible` rings on every control; ≥44px targets; honor `prefers-reduced-motion`; no `scrollIntoView`.
- Keep files < ~1000 lines; split components. Inline line-SVG icons, one stroke weight, no emoji.
- The accent is **sunset coral** and is **reversible to deep teal-green** via the `--accent*` tokens in
  `design-system.css` + the matching `tokens.json` values — change it in one place, not per-component.
