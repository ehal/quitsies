# Trip list ("My Trips") + first-run empty — implementation spec

## Route & purpose
- Route: `/trips` (also the destination of the trip-switcher and the `Trips` nav item).
- One job: list every trip the user belongs to, each showing **the user's own server-computed net position** for that trip, and offer the single primary action **Create trip** (`/trips/new`). First-run users get an empty-state with the same CTA.
- This screen is **outside** the active-trip context: the mobile header shows the generic wordmark "Мои поездки" (no trip-switch chevron / settings cog), and no trip is active. Tapping a card enters a trip (redirects to that trip's balances home).

## Layout
- **Mobile (<1024px):** `app` shell with `.app-header` (wordmark + profile icon-btn) + `.bottom-nav` (Trips active). Mobile-only `.trips-head` block (kicker "Trip Budget Planner" + `.t-display` "Мои поездки"). Content is a single-column `.trip-grid` (`grid-template-columns: 1fr`). Primary action is a **fixed `.create-fab`** floating bar above the bottom-nav (`bottom: 96px`, full-width minus gutters, `--e3` shadow). `.app-main` reserves `padding-bottom: 76px` so the last card clears the FAB.
- **Desktop (≥1024px):** `.side-rail` (280px, Trips active via `aria-current="page"`) + content. Use `.page-head` (desktop-only `<h1>`Мои поездки + `.ph-sub` subtitle "Все ваши поездки и ваш баланс по каждой") with a right-aligned `.head-actions` group holding the `Создать поездку` `.btn-primary`. The mobile `.trips-head` and `.create-fab` are hidden. `.trip-grid` becomes `repeat(auto-fill, minmax(300px, 1fr))` — a 2–3 across responsive card grid. No `.page-narrow/.page-read/.page-wide/.dash-2col` wrapper here: the gallery grid owns the full content width.

## Component tree
```
TripsPage (route /trips)
  AppShell variant="rootless"        // wordmark header, no trip-switch/settings; side-rail Trips active
    <header> wordmark "Мои поездки" + ProfileButton (icon-btn)
    PageHead title="Мои поездки" sub="…" actions={<Button primary onClick=goCreate>Создать поездку</Button>}  // desktop
    TripsHead                          // mobile kicker + t-display
    <main>
      switch(query.status):
        loading → TripGridSkeleton (3× TripCardSkeleton)
        error(5xx/network) → TripsErrorState (Banner + retry Button)   // 401/403 handled globally, see States
        success & empty → TripsEmptyState (EmptyState art + primary CTA)
        success & data  → TripGrid → TripCard[] (one per trip)
    CreateFab (mobile, fixed Button) → goCreate
```
**NEW screen-specific components (detail):**
- **`TripCard`** — `<a class="card card-pad card-link trip-card">` linking to `/trips/:id/balances`. Props: `trip` (id, name, dateRange label, currencyCode), `members` (for avatar stack), `myPosition` (server `{ direction: 'credit'|'debit'|'settled', amount, currency }`). Renders:
  - `.tc-top`: name (`.tc-name`) + `.tc-meta` (date range, `.dot`, currency `.tag`); right side `AvatarStack`.
  - `.tc-foot`: a **`Status`** chip (`.status .credit|.debit|.settled` with directional/check icon + label) and a **`Money`** value (`.money .credit|.debit|.settled .tc-amt`).
  - `aria-label` carries the full human-readable position (e.g. "Greek Islands, 6 дней, вам должны 142 евро 50 центов"); inner numerals are aria-hidden via the label.
  - Custom `:focus-visible` ring (`box-shadow accent-ring` + `border-color accent`) — design-system only defines focus on `.btn`, so the card needs its own.
- **`AvatarStack`** — overlapping `.ava-stack` of up to 3 `.avatar` (payers get `.avatar.payer`), then a `.more` "+N" pill when membership exceeds shown count. `aria-hidden` (count is in the card label).
- **`TripCardSkeleton`** — `.card.card-pad.sk-card` with `.sk-top` (two `.skeleton.sk-line` + a block) and `.sk-foot` (two lines). `aria-busy` on the section.
- **`TripsEmptyState`** — `.empty-wrap` > `.empty` with the warm pin `.empty-art` SVG (accent fill via `.warm`), `<h3>`Ещё нет поездок, copy, and `Создать первую поездку` primary CTA.
- **`TripsErrorState`** — `.empty-wrap` > `.banner.error` + a `.btn-secondary.btn-block` retry.

## State
- **Server state (TanStack Query):**
  - `['trips']` → `GET /trips`. Returns the list with each trip's currency/minorUnits and **the server-computed `myPosition`** (direction + amount). The client renders these verbatim — it does **not** sum balances or derive who-owes-whom here.
  - Invalidate `['trips']` after: creating a trip (return from `/trips/new`), and on `window` refocus (Query default). Entering a trip does not need to invalidate this list.
- **Local UI state:** essentially none on this screen. No tabs, no sheet, no form. (The mockup's `.demo-band` state switcher is a **review-only affordance** — do NOT port it; render states are driven by Query status, not a manual toggle.) The "Create" action is plain navigation; no local form state lives here (it lives on `/trips/new`).
- The client does **no money math**: every `myPosition.amount` and its sign/direction come from the server.

## Interactions
- **Tap/click a `TripCard`** → navigate to `/trips/:id/balances` (sets active trip context). Cards are real anchors (keyboard-activatable, middle-click opens new tab).
- **Create trip** (`.btn-primary` in page-head on desktop, fixed `.create-fab` on mobile, and the empty-state CTA) → navigate to `/trips/new`.
- **Profile button** (mobile header icon-btn) → profile/settings (out of v1 scope for behavior; render the control + aria-label).
- **Retry** (error state) → `refetch()` the `['trips']` query; show the skeleton while pending, then resolve to list or re-show error.
- No infinite scroll, no lightbox, no chips, no segmented, no record-payment, no delete/restore on this screen.
- Mobile: the `.create-fab` is hidden in empty (the empty state owns its own CTA) and error states; shown in loading/normal.

## API calls
- `GET /trips` → `Trip[]`, each item shaped roughly:
  ```ts
  { id, name, currency, minorUnits, dateRangeLabel,
    members: { id, initials, isPayer }[],   // for the avatar stack
    myPosition: { direction: 'credit'|'debit'|'settled', amount: number } }  // SERVER-COMPUTED
  ```
  Errors: `5xx`/network → retryable error state; `401` → redirect to `/login` (session expired); `403` → "no access" (rare on the list itself; relevant when deep-linking a single trip).
- **Server-returned amounts (never derived client-side):** `myPosition.amount` and `myPosition.direction` per trip are netted roll-ups computed by the server (CLAUDE.md §5, §9 `GET /trips`). The card only formats them via `Money` using the trip's `currency` + `minorUnits` (data-driven minor units — do not hardcode 2 decimals; €/₾ symbols come from the trip).
- No POST/DELETE on this screen (`POST /trips` lives on `/trips/new`).

## States to render
- **Loading skeleton** — 3 `sk-card`s in the grid, `aria-busy="true"`. Distinct from empty: shows card-shaped shimmer placeholders, not centered art.
- **Empty (first-run)** — centered `.empty-wrap`, warm pin illustration, "Ещё нет поездок" + explainer + "Создать первую поездку". Warm/inviting, not an error. (Mobile FAB hidden so the only CTA is the empty-state button.)
- **Normal** — `.trip-grid` of `TripCard`s. Per-card position reads three ways:
  - **credit / "вам должны"** — `.status.credit` (teal `+`, arrow-out icon) + `+€142.50` (e.g. Greek Islands).
  - **debit / "вы должны"** — `.status.debit` (amber `−`, arrow-in icon) + `−₾24.50` (e.g. Тбилиси, GEL).
  - **all-settled / "всё закрыто"** — `.status.settled` (calm grey check) + `€0.00` (e.g. Лиссабон). **Settled is grey, never an error.**
- **Error — network/5xx** — `.banner.error` "Не удалось загрузить поездки" + `Повторить` retry. Retryable.
- **Error — 403 no-access** — handled when deep-linking a trip; on the list, a trip the user can't see simply isn't returned. If a 403 surfaces, show "У вас нет доступа к этой поездке" (no retry).
- **Error — 401 session-expired** — global interceptor redirects to `/login`; do not render an inline error.
- **Success toasts:** none fire *on arrival* at this screen. A "Поездка создана" toast fires after returning from `/trips/new` (owned by the create flow); the list just reflects the new card.

## Validation
Not applicable — this screen has no form. (Trip creation validation lives in the `/trips/new` spec.)

## Design-system classes
- Shell: `.app`, `.side-rail` (`.rail-brand .rail-glyph .rail-trip .rail-nav .rail-add .rail-foot .rail-acct`), `.app-header`, `.trip-switch .trip-name`, `.icon-btn`, `.bottom-nav` (`.active`, `.fab-plus`), `.app-main`.
- Layout/head: `.page-head` (`.ph-sub`, `.head-actions`), `.t-kicker`, `.t-display`.
- Cards: `.card .card-pad .card-link` + screen-local `.trip-card` (`.tc-top .tc-name .tc-meta .dot .tc-foot .tc-amt`), `.tag` (currency badge).
- Avatars: `.avatar` (`.payer`), screen-local `.ava-stack` / `.more`.
- Position: `.status` (`.credit`/`.debit`/`.settled`) with `.ico`; `.money` (`.cur`, `.minor`) with `.credit`/`.debit`/`.settled`.
- States: `.skeleton` + screen-local `.sk-card .sk-line .sk-top .sk-foot`; `.empty` (`.empty-art`, `.warm`) in `.empty-wrap`; `.banner.error`.
- Buttons: `.btn .btn-primary` / `.btn-secondary .btn-block`; screen-local `.create-fab`.
- Do **not** port `.demo-band` / `.state .show` JS — review scaffolding only.

## Accessibility & motion
- `TripCard` needs an explicit `:focus-visible` ring (`accent-ring` glow + accent border) — the only interactive primary element here and design-system only ships `.btn` focus.
- All targets ≥44px: cards are large; the `.create-fab` and `.btn`s meet height; the header `.icon-btn` is ≥44px.
- Each `TripCard` carries a full natural-language `aria-label` (trip + position in words); the avatar stack and inline numerals are `aria-hidden` so SR users hear one clean sentence, not "plus euro one four two".
- Debt direction is colorblind-safe: never color alone — credit = `+` & arrow-out, debit = `−` & arrow-in, settled = check; each pairs a label ("вам должны" / "вы должны" / "всё закрыто").
- Icon-only header `.icon-btn` has `aria-label="Профиль и настройки"`.
- Honor `prefers-reduced-motion` (skeleton shimmer + card-link hover-lift suppress). Card hover/focus lift via `.card-link`; money never animates at rest.
- Never use `scrollIntoView` (breaks embedded preview) — not needed here anyway.

## Gotchas
- **`myPosition` is a server roll-up to payer nodes**, not a client sum of edges. A trip rolls balances up to its payer members (Женя/Толя/Тимофей for Greek Islands); the card shows *the viewing user's* net, signed by the server. Do not recompute.
- **Settled (€0.00) is a calm grey success, not an error** — the Лиссабон card ("всё закрыто") must read as resolved, never red.
- **Comped/€0 trips and minor units are data-driven** — format with the trip's `currency`+`minorUnits` (€ vs ₾ shown in the mockup), never hardcode 2 decimals or a € symbol.
- **This is the "rootless" shell:** no active trip → mobile header is the generic wordmark with **no** trip-switch chevron and **no** settings cog (unlike the canonical header in SPEC.md). Don't paste the canonical trip header here.
- The `.demo-band` state switcher and its inline `<script>` are **demo-only**; production drives states from Query status. Shipping them would be a bug.
- The avatar `.more` "+N" reflects total membership minus the (≤3) shown avatars; payers among the shown get `.avatar.payer`.
- Currency symbol differs per trip (€ / ₾) and lives in `.cur`; the sign (`+`/`−`) is part of the symbol span for credit/debit and absent for settled — keep sign+symbol together so tabular alignment holds.
