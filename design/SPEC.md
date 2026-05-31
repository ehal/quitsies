# Trip Budget Planner — build spec for screen authors

You are building ONE high-fidelity screen of a mobile-first responsive web app
(money/ledger product). Read `design-system.css` in the project root FIRST and
compose with its classes. Read `tokens.json` for the token rationale. Do not
invent new colors, fonts, or spacing — everything you need is already a class
or CSS variable.

## Direction (v2 — Airbnb): warm, clean, confident. The single success criterion: must NOT look AI-generated.

The visual language is **Airbnb-flavoured**: one warm geometric-humanist sans (**Plus Jakarta Sans**, a Cereal-alike — already `@import`-ed by `design-system.css`) used as a SINGLE family, with hierarchy carried by **weight + size**, not a second face; one confident warm-coral accent used sparingly; calm 12px cards; soft one-light-source shadows; generous whitespace. Apple-HIG restraint governs the ledger; Aviasales warmth lives in non-financial surfaces (auth, empty states, the entry flow). **The mobile layout is considered good — preserve its density and feel. The DESKTOP layout is the priority to get right** (see Desktop below).

## Hard rules

- Link the shared stylesheet in `<head>`: `<link rel="stylesheet" href="design-system.css">`.
  Add only screen-specific CSS in a small `<style>` block; never redefine tokens or core components.
- **Responsive, mobile-first.** Wrap the screen in `<div class="app"> … </div>`. Include BOTH chromes:
  - mobile: `<header class="app-header">` (top bar) + `<nav class="bottom-nav">` (tabs) — shown < 1024px.
  - desktop: `<aside class="side-rail">` (left sidebar) — shown ≥ 1024px. The media queries in `design-system.css` show/hide the right one; you just include all three.
- Money: always `.money` (tabular lining nums), right-aligned, currency symbol/minor units subordinate
  (use `<span class="cur">€</span>` and `<span class="minor">.00</span>` wrappers). Never animate money at rest. Money never sits in a gradient/glow.
- Debt direction is EXPLICIT: debtor → arrow → creditor + sign + label. Never red/green alone.
  "you are owed" = `.credit` (teal, '+'); "you owe" = `.debit` (amber, '−'); settled = calm grey, not an error.
- Icons: inline SVG, single stroke weight (1.75), Lucide/Feather style line icons. NO emoji. NO icon next to every heading.
- Radius: pill ONLY on `.chip` participant toggles. Buttons/inputs use `--r-sm` (8px); cards `--r-md` (12px); large/dialog `--r-lg` (16px). Do NOT pill-ify buttons/cards/inputs.
- One light source (shadows from top). No glassmorphism/glow/neon. One accent (coral) used sparingly — primary actions, active states, brand moments only.
- Real copy only, Greek-trip sample data below. No lorem, no invented metrics.
- Hit targets ≥ 44px. Respect `prefers-reduced-motion` (shared CSS already does).

## Desktop (≥1024px) — make it a real layout, not a stretched phone

- The shell becomes a grid: `[280px side-rail] [content]`, max-width 1320px, centered. `.app-main` gets generous padding (`--sp-10 --sp-12`).
- **Use the width.** Don't strand content in a narrow column with a dead right gutter. Use the helpers:
  - `.page-read` (720px) for reading/ledger columns · `.page-narrow` (560px) for forms · `.page-wide` (1040px) for galleries.
  - `.dash-2col.aside` = content + 360px right rail · `.dash-2col.even` = two equal columns. Both collapse to one column on mobile automatically.
  - `.page-head` (desktop-only) renders an `<h1>` + subtitle block at the top of the content area — add one per screen (hidden on mobile, where the `app-header` covers it).
- Add hover/focus states for desktop pointer use (cards lift via `.card-link`, buttons darken). Verify no horizontal scroll at 1024 / 1280 / 1440 / 1920 and that the mobile column still reads well at 360 / 390 / 430.

## Sample data (use verbatim)

Trip: **"Greek Islands · 6 дней"**, currency **EUR (€)**. Members & payer overlay:

| Person   | Settles via |
|----------|-------------|
| Женя     | self (PAYER) |
| Галя     | → Женя |
| Толя     | self (PAYER) |
| Вика     | → Толя |
| Тимофей  | self (PAYER) |
| Юля      | → Тимофей |

Balances roll up to the **3 payers**: Женя / Толя / Тимофей.
Avatars = initials (Ж, Га, То, Ви, Ти, Ю). Payer avatars get class `.avatar.payer`.

Sample balances (sums to zero):
- Толя owes Женя **€100.00**
- Тимофей owes Женя **€42.50**
- Толя owes Тимофей **€18.00**
- Net: Женя +€142.50 (owed) · Тимофей −€24.50 · Толя −€118.00

Sample expenses:
- "Dinner at Taverna Ouzeri" · Food · Day 2 · €186.40 · paid by Женя · 6 ate, alcohol €54.00
- "Market run (water, snacks)" · Store · Day 1 · €23.80 · paid by Толя · 4 in
- "Catamaran excursion" · Excursion · Day 3 · €240.00 · paid by Тимофей · 6 in
- "Free walking tour" · Excursion · Day 1 · €0.00 (comped) · 6 in
- Settle-up: Толя → Женя €50.00 (Day 4)

## Canonical header (paste, set active trip)

```html
<header class="app-header">
  <button class="icon-btn" aria-label="Switch trip">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M15 18l-6-6 6-6"/></svg>
  </button>
  <div class="trip-switch">
    <span class="trip-name">Greek Islands · 6 дней</span>
    <span class="trip-cur">EUR</span>
  </div>
  <button class="icon-btn" aria-label="Trip settings">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
  </button>
</header>
```

## Canonical bottom nav (set the current screen's link to `.active`)

Order: Balances (home) · History · [Add ＋] · Reports · Trips. Use line icons:
```html
<nav class="bottom-nav">
  <a href="balances.html" class="active">…scale icon… <span>Balances</span></a>
  <a href="history.html">…clock icon… <span>History</span></a>
  <a href="add-expense.html"><span class="fab-plus"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M12 5v14M5 12h14"/></svg></span></a>
  <a href="reports.html">…chart icon… <span>Reports</span></a>
  <a href="trips.html">…grid icon… <span>Trips</span></a>
</nav>
```
Balances scale icon: `<path d="M12 3v18M3 7h18M6 7l-3 6h6zM18 7l-3 6h6z"/>`
Clock: `<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>`
Chart: `<path d="M3 3v18h18M8 14v4M13 9v9M18 5v13"/>`
Grid: `<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>`

## Canonical DESKTOP side-rail (paste right after `<div class="app">`, before the mobile `app-header`)

Set the current screen's nav link to `.active`. Same icon set as the bottom nav. Hidden < 1024px by the shared CSS.

```html
<aside class="side-rail">
  <div class="rail-brand">
    <span class="rail-glyph"><svg viewBox="0 0 24 24"><path d="M12 3v18M3 7h18M6 7l-3 6h6zM18 7l-3 6h6z"/></svg></span>
    <div><div class="nm">Trip Budget</div><div class="sb">кто кому должен</div></div>
  </div>
  <a class="rail-trip" href="trips.html" aria-label="Switch trip">
    <span class="avatar sm" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style="width:16px;height:16px"><path d="M3 20h18M7 20c0-5 2-9 5-13M12 7c2 1 4 3 5 6M12 7c-2 1-4 1-6 0M12 7c2-1 3-3 3-5"/></svg></span>
    <span class="tn"><span class="nm">Greek Islands · 6 дней</span><span class="cur">EUR · 6 участников</span></span>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M8 9l4-4 4 4M8 15l4 4 4-4"/></svg>
  </a>
  <nav class="rail-nav">
    <a href="balances.html" class="active"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M12 3v18M3 7h18M6 7l-3 6h6zM18 7l-3 6h6z"/></svg> Балансы</a>
    <a href="history.html"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg> История</a>
    <a href="reports.html"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M3 3v18h18M8 14v4M13 9v9M18 5v13"/></svg> Отчёты</a>
    <a href="trips.html"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg> Поездки</a>
    <a class="rail-add" href="add-expense.html"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M12 5v14M5 12h14"/></svg> Добавить расход</a>
  </nav>
  <div class="rail-foot">
    <a class="rail-acct" href="#"><span class="avatar payer sm">Ж</span><span><span class="nm" style="display:block">Женя</span><span class="sb">REDACTED-EMAIL</span></span></a>
  </div>
</aside>
```

> No emoji anywhere — the trip avatar uses a small line-icon glyph. The gold-standard reference for the full desktop + mobile build is **`balances.html`** (read it before building your screen).

## States to include (call them out with a small label band at top of each demo region or stack them)
loading skeleton · empty · normal · all-settled (balances only) · error (network/5xx, 403 no-access, session-expired→login). Make the four readings — loading ≠ empty ≠ all-settled ≠ error — visually distinct.

## Interactivity
Add real JS for the screen's core verbs (toggles, tabs, sheet open/close, chip select, form validation, segmented switch, lightbox). Keep it vanilla, inline at end of `<body>`. No frameworks. The client does NO money math — show server-confirmed tallies as static values.
