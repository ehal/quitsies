# History — chronological ledger (infinite scroll) — implementation spec

## Route & purpose
- **Route:** `/trips/:tripId/history` (CLAUDE.md §7). Nav target "История" / "History" — active link in both `side-rail` and `bottom-nav`.
- **One job:** show the trip's complete chronological ledger — expenses **and** settle-up transfers — grouped by trip day, newest scroll behavior via cursor pagination. It is a read/browse surface; every row taps through to expense detail (`/trips/:tripId/expenses/:expenseId`) or the settlement. Soft-deleted rows stay visible (struck-through) with a restore action. The client renders server amounts only — no math.

## Layout
- **Shell:** `<div class="app">` wraps everything. Mobile (<1024px): `app-header` (trip switcher) + `bottom-nav`. Desktop (≥1024px): `side-rail` (left, 280px) replaces both; `page-head` renders the `<h1>История` + subtitle.
- **Layout helper:** custom `app-main--ledger` (zero horizontal padding on mobile so day-lists are edge-to-edge; `--sp-10` gutter on desktop). The reading column is **`page-read` width (720px)** — the ledger.
- **Desktop column structure:** a screen-local `.ledger-shell` grid = `minmax(0,720px) 200px`, gap `--sp-8`, `max-width:952px` centered. Left = `.ledger` (primary read column); right = `.day-jump` sticky day-navigation rail (NOT `dash-2col` — narrower 200px rail). On mobile it collapses to the single ledger column; `.day-jump` is `display:none`.
- **Day groups:** each day = a sticky `.day-head` (День N · date · "итого <Money>") followed by a `.day-list` card-like surface of `.x-row`s. On mobile day-heads stick at `top:68px` (below app-header); on desktop `top:0` inside the scroll.

## Component tree
```
<HistoryScreen>                         route element; reads :tripId
  <AppShell active="history">           side-rail + app-header + bottom-nav (primitive)
    <PageHead title="История"           desktop-only h1 + subtitle
      subtitle="Хронология трат и переводов · {n} операций · {m} участников"/>
    <main class="app-main app-main--ledger">
      <LedgerShell>                     screen-local grid wrapper (.ledger-shell)
        <Ledger>                        .ledger — the infinite-scroll list
          <DayGroup* key={dayKey}>      one per server day-bucket
            <DayHead id="day-N"         sticky .day-head: day-n, day-date, day-tally
              tally={<Money/> | "перевод"}/>
            <DayList>                   .day-list surface
              <ExpenseRow*>             .x-row → expense detail
              <CompedRow*>              .x-row.comped (€0.00, "бесплатно")
              <DeletedRow*>             .x-row.deleted + <RestoreButton/>
              <TransferRow*>            .x-row.transfer (settle-up edge)
          <LoadMore/>                   .load-more sentinel: <Skeleton> rows + .load-hint
        <DayJump/>                       desktop .day-jump rail (scroll-spy)
      <EmptyState/> | <LoadingLedger/> | <ErrorState/>   mutually exclusive top-level
```
**NEW screen-specific components (detail):**
- **`DayGroup`** — props `{ dayNumber, dateLabel, dayId, tally: Money | 'перевод', rows[] }`. Renders sticky `DayHead` + `DayList`. `tally` is a **server-returned** per-day roll-up amount (or the transfer marker for transfer-only days); never summed client-side.
- **`ExpenseRow`** — props `{ id, category, name, paidByLabel, participantCount, alcoholAmount?, total }`. `.x-row` button → navigate to expense detail. Left `.x-cat` icon switches on `category` (food/store/excursion). Meta line = `платил{а} {payer} · {n} уч. · алкоголь {alcohol}` (alcohol segment only when present). Right = `<Money/>` + chevron.
- **`CompedRow`** — `ExpenseRow` variant with `.comped`: meta shows `.x-comp-note "бесплатно"`, money greyed `€0.00`. A comped €0 row is **valid**, rendered calm — not an error.
- **`TransferRow`** — props `{ id, fromName, toName, amount }`. `.x-row.transfer` (coral-tinted). Name uses `.transfer-edge`: `{from} → arrow → {to}`, meta "Перевод · погашение долга", right `<Money/>`. Taps to the settlement record. Visually distinct from shared-cost rows.
- **`DeletedRow`** — props `{ id, name, deletedByName, reason, onRestore }`. `.x-row.deleted` (struck-through name + money, greyed). Meta `.x-del-meta`: `удалил {who} · причина: {reason}`. Contains a `RestoreButton` (≥44px). Rendered as a non-button container (not navigable) since the row itself is inert; only the restore control is interactive.
- **`LoadMore`** — bottom sentinel. `.load-more` holds a hidden `Skeleton` day-list + `.load-hint` (spinner + "Загрузка ещё…"). When the cursor is exhausted, hint becomes static "Это вся история поездки".
- **`DayJump`** (desktop) — `.day-jump` sticky rail; list of anchors `#day-N` with date; active link reflects current day via IntersectionObserver scroll-spy.

## State
**Local UI state (`useState`):**
- `activeDayId` — scroll-spy highlight for `DayJump` (driven by IntersectionObserver, `rootMargin: "-10% 0px -70% 0px"`).
- Restore-in-flight flag per row (disable button while the restore mutation runs).
- No add-expense survey state machine on this screen (that lives in `add-expense.md`).

**Server state (TanStack Query):**
- `useInfiniteQuery(['history', tripId], …)` — cursor pagination. `pageParam` = server cursor; `getNextPageParam` reads the response cursor; `hasNextPage=false` → render "вся история". Flatten pages → day groups (server already buckets by day; client only groups by the returned `dayKey`).
- `restore` mutation: `useMutation` POST `.../restore` → on success **invalidate** `['history', tripId]` AND `['balances', tripId]` (a restored expense changes balances) and show success Toast. Optimistic local removal of `.deleted` styling is acceptable but the authoritative row (total, participant count, day tally) comes from the refetched server response — **do not** compute the new day tally client-side.
- This screen never holds derived money. `day-tally`, `total`, `alcoholAmount`, transfer `amount` are all server-returned fields.

## Interactions
- **Tap expense/comped row** → router push to `/trips/:tripId/expenses/:expenseId`.
- **Tap transfer row** → open the settlement record (settle-up detail/sheet).
- **Infinite scroll** → IntersectionObserver on the `LoadMore` sentinel (preferred over scroll-listener) triggers `fetchNextPage()` while `hasNextPage`. The mockup also lets the hint be **tapped** for short pages that never scroll — keep that as a fallback button.
- **Restore (deleted row)** → click `RestoreButton` → restore mutation → on success the row re-renders as a live `ExpenseRow` and day tally + balances refetch. **Never use `scrollIntoView`** (CLAUDE.md §5).
- **Day-jump click (desktop)** → `e.preventDefault()`, compute target `getBoundingClientRect().top + scrollY - 80`, `window.scrollTo({ top, behavior:'smooth' })` (reduced-motion → instant). Scroll-spy updates the active link.
- **No tabs/segmented/chip/lightbox** on this screen (those belong to reports/expense-detail). The `demo-band` state switcher in the mockup is review-only chrome — **do not ship it**.

## API calls
- **`GET /trips/:tripId/history?cursor=…`** → `{ days: [{ dayKey, dayNumber, dateLabel, tally|null, rows: Row[] }], nextCursor: string|null }`. `Row` is a discriminated union: expense (`{ kind:'expense', id, category, name, paidByLabel, participantCount, alcoholAmount?, total, active, deleted?:{ by, reason } }`) or transfer (`{ kind:'transfer', id, fromName, toName, amount }`). **Soft-deleted rows are included** in this feed (CLAUDE.md §9) with `deleted` metadata and struck-through rendering. All amounts (`total`, `alcoholAmount`, `tally`, transfer `amount`) are **server-returned** — the client formats via `Money`, never sums.
- **`POST /trips/:tripId/expenses/:expenseId/restore`** → returns the restored, server-confirmed expense (with recomputed `total`/shares) so the refetched history + balances reflect truth. (CLAUDE.md §9.)
- Balances/edges and per-payer roll-ups are owned by `GET /trips/:tripId/balances` — only relevant here because restore invalidates that cache.

## States to render
- **Loading skeleton** (`LoadingLedger`) — `.ledger-shell` with static (`position:static`) skeleton `.day-head`s + `.sk-row` rows + a skeleton `.day-jump`. Reads as grey placeholder geometry, not copy.
- **Empty** (`EmptyState`) — centered `card flat` with clock-art (`empty-art`, coral tint), `<h3>Пока нет операций`, copy "Когда кто-то добавит первую трату…", and a primary CTA `btn btn-primary` → add-expense. No day groups, no rail.
- **Normal** — day groups with mixed expense / comped / transfer / deleted rows + `LoadMore` affordance at the bottom.
- **All-settled** — note: history is a **ledger of events**, so "all settled" is a *balances*-only state, not a history state. History still lists every expense/transfer even when balances net to zero. Do not show a celebratory all-settled screen here.
- **Error — network/5xx** — `banner error` ("Не удалось загрузить историю") + `btn btn-secondary btn-block` "Повторить" → `refetch()`. Retryable.
- **Error — 403 no-access** — `ErrorState` "у вас нет доступа к этой поездке" (no retry button; offer "К поездкам" → `/trips`).
- **Error — 401 session-expired** → redirect to `/login` (handled by the query-client error boundary, not rendered inline).
- **Success toasts** — restore fires a Toast ("Операция восстановлена"). (Create/edit/delete toasts fire on their own screens.)

## Validation
No forms on this screen — skip. (Restore is a single action with no input; delete-with-reason validation lives in expense-detail.)

## Design-system classes
- Shell: `app`, `side-rail`, `rail-brand`/`rail-glyph`/`rail-trip`/`rail-nav`/`rail-add`/`rail-foot`/`rail-acct`, `app-header`, `trip-switch`/`trip-name`/`trip-cur`, `bottom-nav` (+ `.active`, `fab-plus`), `icon-btn`, `app-main` (+ screen-local `app-main--ledger`), `page-head`/`ph-sub`.
- Ledger (screen-local, composed over tokens): `ledger-shell`, `ledger`, `day-head` (`day-n`/`day-dot`/`day-date`/`day-tally`), `day-list`, `x-row` (+ `comped`/`deleted`/`transfer`), `x-cat`, `x-main`/`x-name`/`x-meta`/`paid-by`, `x-right`/`x-chev`, `x-comp-note`, `x-del-meta`, `restore-btn`, `transfer-edge`/`arrow`, `load-more`/`load-hint`/`spin`, `sk-row`/`sk-cat`, `day-jump`/`dj-list`/`dj-date`/`dj-label`.
- Primitives/shared: `money` (+ `cur`/`minor`), `avatar` (+ `payer sm`), `card`/`flat`, `empty`/`empty-art`, `btn` (+ `btn-primary`/`btn-secondary`/`btn-block`), `banner error`, `skeleton`, `t-kicker`, `page-narrow` (error column), `state-centered`.
- All these custom classes ship in screen-local CSS (composing token vars `--sp-*`, `--r-*`, `--surface*`, `--border*`, `--accent*`, `--fg*`); do not redefine tokens or core component classes.

## Accessibility & motion
- `.x-row` is a real `<button type="button">` with `:focus-visible` ring (`inset 0 0 0 2px var(--accent-ring)`). `DeletedRow` is inert; only `restore-btn` is focusable.
- Hit targets ≥44px: `restore-btn` `min-height:44px`; `load-hint`/day-jump links sized for touch; `x-row` is 60px.
- Icon-only buttons get `aria-label` (app-header switch/settings); decorative `.x-cat`/chevrons/arrows are `aria-hidden`.
- Debt direction (transfer rows) is explicit and colorblind-safe: `{from} → {to}` with a visible arrow + the word "Перевод", never color-only. Coral tint is brand emphasis, not red/green semantics.
- Loading container uses `aria-busy="true"`; skeleton rows `aria-hidden`.
- Motion 120–220ms ease-out; honor `prefers-reduced-motion` (smooth day-jump scroll → instant). **Never `scrollIntoView`** — use `window.scrollTo` via computed offset. Money never animates at rest.

## Gotchas
- **Client does NO math:** `day-tally`, expense `total`, `alcoholAmount`, and transfer `amount` are all server-returned. After a restore, the new day tally comes from the refetched server feed (the mockup hardcodes 186.40+12.00=198.40 only as a demo) — never add client-side.
- **Payer roll-up vs. row payer:** the meta "платил Толя/Тимофей/Женя" names the actual payer member; balances roll those up to the three payer nodes (Женя/Толя/Тимофей) elsewhere — don't conflate the row label with a balance node.
- **alcohol ≠ ate layers:** the "алкоголь €54.00" meta is the server-computed alcohol *component* of the bill, not who drank; it only appears when `alcoholAmount > 0`. Don't render an alcohol segment for €0.
- **Comped €0.00 is valid:** render the "Free walking tour" row calm/greyed with "бесплатно" — not an error, not hidden.
- **Soft-deleted rows stay visible:** the history feed returns deleted expenses (struck-through, with who deleted + reason). Do not filter them out; offer restore. Deleted rows are NOT navigable buttons.
- **Settle-up is a recorded claim, not a transfer:** the `.x-row.transfer` row represents money moved *outside* the app (a recorded settlement), styled distinctly from shared costs. Tapping it opens the settlement record, not a payment flow.
- **Day grouping is server-driven:** group strictly by the server's `dayKey`/`dayNumber`; don't recompute day boundaries from timestamps client-side. A transfer-only day shows the literal "перевод" marker in place of a money tally.
- **Demo state-switcher is not product:** the `demo-band` and inline `<script>` in the mockup are review scaffolding — replace with real TanStack Query states, not a manual toggle.
- **Sticky offsets:** mobile day-heads stick at `top:68px` under the app-header; desktop at `top:0` inside the scroll region — keep both so headers don't hide under the chrome.
