# Reports (by category / by person) — implementation spec

## Route & purpose
- **Route:** `/trips/:tripId/reports` (active trip context; bottom-nav + side-rail "Reports/Отчёты" tab active).
- **One job:** Show **where the trip money went** — a read-only roll-up of all *active* expenses, grouped two ways via a tab: **By category** (structure of spend: chart + amounts table) and **By person** (which payer fronted how much + their server-computed net balance). Pure reporting; no editing, no money math client-side.

## Layout
- **Mobile (<1024px):** shell = `.app-header` (canonical trip switcher) + `.bottom-nav`. Content stack: a `.rep-summary` block (trip total eyebrow + big `.money md` total + meta), then the `.seg-wrap` segmented tabs full-width, then the active panel. Category panel two cards stack vertically; person panel is one card. No `.page-head` (hidden on mobile).
- **Desktop (>=1024px):** shell = `.side-rail`; `.page-head` carries the `<h1>Отчёты</h1>` + subtitle (`.ph-sub` = "Куда ушли деньги … €450.20 по 3 тратам"). `.rep-summary` is hidden (page-head owns the title/total).
- **Layout helper:** **`.dash-2col.even`** (two equal columns) inside the **category** panel — chart card LEFT, amounts table card RIGHT, side by side, `align-items:stretch`. The **person** panel is a single full-width `.card` (chart on top, `.divider`, then 3-column table). Error state uses `.page-narrow`; empty uses a centered `max-width:520px` card.

## Component tree
```
ReportsScreen (route component)
  AppShell (side-rail + app-header + bottom-nav; active="reports")
    PageHead title="Отчёты" subtitle={…}            // desktop only
    <ReportsContent>                                  // switches on query state
      ReportsHeaderMobile  -> trip total (Money "md") // .rep-summary, mobile only
      Segmented role=tablist                           // "По категориям" | "По людям"
      <CategoryPanel>      role=tabpanel               // hidden when person tab active
        Card.cat-card  -> ReportChart (bars)           // .dash-2col.even, col 1
        Card.table-card -> CategoryTable               // .dash-2col.even, col 2
        EmptyState (cat-empty)                          // when no categories
      <PersonPanel>        role=tabpanel
        Card.ppl-card -> ReportChart + Divider + PersonTable
        EmptyState (ppl-empty)
      Skeleton view / EmptyState (whole-screen) / ErrorState
```
New screen-specific components (reuse all primitives from CLAUDE.md section 4):
- **`ReportChart`** — props `{ rows: {label, amount, pct?, meta, lead?, zero?}[] }`. Renders `.chart` of `.bar-row` (add `.lead` for the top/coral bar, `.zero` for €0 rows). Each row: `.bar-top` (`.bar-label` + `.bar-amt money`), `.bar-track`>`.bar-fill` (width via `--v` CSS var = server pct as a 0..1 fraction — **the only place a ratio touches the DOM; it comes from the server roll-up, the client does not compute it**), `.bar-meta` (`<b>53%</b> от расходов · 2 траты`).
- **`CategoryTable`** — `.rep-table` with `<thead>` (Категория / Сумма[num]), `<tbody>` rows (`.cat-name` + `.swatch`; `.cn-sub` for the comped-tour note), `.lead`/`.zero` row modifiers, `<tfoot>` "Всего" total row.
- **`PersonTable`** — `.rep-table`, 3 cols: Плательщик / Оплатил[num] / Чистый баланс[num]. Person cell = `.who-cell` (`Avatar.payer` + `.wc-name` + `.wc-sub` settle hint, e.g. "вы", "Юля → Тимофей"). Net cell = `.net-line`>`Status` (`.credit` "+" with up-right arrow / `.debit` "−" with down-left arrow) wrapping a `Money`. `<tfoot>` = "Всего оплачено" + total + "сходится в ноль".
- **`SegmentedTabs`** — wraps `.segmented`; ARIA tablist/tab/tabpanel, `aria-selected`, `aria-controls`.

## State
- **Local UI (useState):**
  - `tab: 'cat' | 'ppl'` — which panel; default `'cat'`. Sync to URL `?tab=cat|ppl` (deep-linkable, like the mockup ?tab=).
  - **No survey state machine here** (that is add-expense, A->H). Reports has no form.
- **Server state (TanStack Query):**
  - `['trip', tripId, 'reports']` -> the report roll-up (categories + per-payer + total). Or compose from `['trip', tripId, 'balances']` (for net) + an expenses/report aggregate; prefer a single report endpoint so the **client never sums**.
  - **Invalidate** `['trip', tripId, 'reports']` (and `balances`) after any add/edit/delete/restore expense or settle-up mutation elsewhere — reports are derived from those.
  - The client does **NO money math**: category totals, percentages, per-payer "paid", net balances, the grand total, and "sums to zero" are all server-returned. The `--v` bar fraction is a server-provided ratio, not `amount/max` computed locally.

## Interactions
- **Tab switch (Segmented):** click/Enter/Space on "По категориям" / "По людям" -> toggle `.active` + `aria-selected`, set the other panel `hidden`, update `?tab=`. Roving focus; arrow keys move between tabs (optional). No data refetch — both panels come from the same cached report.
- **Bar fill animation:** on panel mount, `.bar-fill` transitions `scaleX(0)->var(--v)` over `--dur-slow` ease-out (CSS only); suppressed under reduced motion.
- **Empty CTA:** "Добавить трату" / "Добавить первую трату" links -> `/trips/:tripId/expenses/new`.
- **Error retry:** "Повторить" button -> `refetch()` of the reports query; "К балансам" -> `/trips/:tripId/balances`.
- No lightbox, no sheet, no chip select, no infinite-scroll, no delete/restore on this screen (those live on detail/history). The `demo-band` state switcher in the mockup is **review scaffolding — do NOT ship it.**

## API calls
- **`GET /trips/:id`** -> trip name, `currency`, `minorUnits` (drives `Money` formatting; do not hardcode 2 decimals).
- **Report data — server is the source of truth for every amount.** Either a dedicated report endpoint or derive from existing contract (CLAUDE.md section 9):
  - **`GET /trips/:id/balances`** -> `{ perPayer[], edges[] }` (set **sums to zero**). `perPayer` gives each payer net balance (signed) for the "Чистый баланс" column and the per-person chart net read.
  - Category roll-up + per-payer "paid" (Оплатил) + grand total: from a report aggregate over active expenses (server-computed `SplitResult`/roll-up). If no single endpoint exists, add `GET /trips/:id/reports` returning `{ total, byCategory: {category, amount, pct, count, comped?}[], byPayer: {payerId, name, paid, net}[] }`.
- **Server-returned amounts (never client-derived):** category sums, category percentages (the `--v` fractions), per-payer "paid", per-payer net balance, grand total (€450.20), and the "sums to zero" reconciliation. Soft-deleted expenses are **excluded** from these roll-ups by the server.

## States to render
- **Loading skeleton:** `aria-busy="true"`. A `.skeleton` segmented bar (46px) + `.dash-2col.even` of two `.card`s with skeleton lines (mimics chart bars + table rows). Distinct from empty: shapes, no copy.
- **Empty (no active expenses at all):** centered `.empty.card.flat` (max-width 520px), bar-chart line art, "Пока считать нечего" + "В поездке ещё нет ни одной траты…" + **primary** CTA "Добавить первую трату". (Per-panel `cat-empty`/`ppl-empty` variants exist with `.btn-secondary` for when a tab has no rows but others do.)
- **Normal:** summary total + tabs + populated chart/table. Coral `.lead` highlights the largest category / top payer.
- **All-settled note:** Reports has no dedicated "all-settled" celebration (that is Balances). But the person table net column must render **settled = calm grey** (not error) and the tfoot reads "сходится в ноль"; a €0.00 comped category renders as a calm `.zero` row, never an error.
- **Error — network/5xx:** `.banner.error` "Не удалось собрать отчёт … (5xx)" + "Повторить" (refetch) + "К балансам" in `.page-narrow`.
- **Error — 403 no-access:** ErrorState "У вас нет доступа к этой поездке" (no retry; offer trip list).
- **Error — 401 session-expired:** redirect to `/login` (handled by app-shell auth boundary, not inline).
- **Toasts:** none fire *from* this read-only screen; success toasts originate from the mutations that invalidate it.

## Validation
None — this screen has no form/inputs. (Skip.)

## Design-system classes
Shell: `.app .side-rail .rail-* .app-header .trip-switch .bottom-nav .app-main .page-head .ph-sub .icon-btn`.
Layout: `.dash-2col.even`, `.page-narrow`, `.cluster`, `.divider`.
Cards: `.card .card.flat`, screen-local `.cat-card .table-card .ppl-card .card-head .chart`.
Tabs: `.segmented` (+ `.active`), `.seg-wrap` (screen-local).
Chart: `.bar-row (.lead/.zero) .bar-top .bar-label .bar-amt .bar-track .bar-fill (--v) .bar-meta`.
Table: `.rep-table` (`th.num/td.num`, `tfoot .ft-label`), `.swatch .cat-name .cn-sub .who-cell .avatar.payer .wc-name .wc-sub .net-line`.
Money: `.money (.md) .cur .minor .settled`. Debt: `.status.credit` / `.status.debit` + `.ico` arrow. Misc: `.t-kicker`, `.empty .empty-art`, `.banner.error`, `.skeleton`, `.btn .btn-primary/.btn-secondary`.

## Accessibility & motion
- Segmented = ARIA **tablist** with `role="tab"` + `aria-selected` + `aria-controls`; panels `role="tabpanel"` + `aria-labelledby`, `hidden` when inactive. `:focus-visible` ring (`box-shadow 0 0 0 3px var(--accent-ring)`) on tabs and all controls.
- Targets >=44px (segmented buttons, CTAs, retry).
- Big trip total has `aria-label="450 евро 20 центов"`; icon-only header buttons keep `aria-label` (Сменить поездку / Настройки поездки).
- **Debt direction colorblind-safe:** never color alone — `+`/`−` sign + arrow glyph + `.credit`/`.debit` label; settled/zero = grey, not red.
- Honor `prefers-reduced-motion`: skip the `.bar-fill` scaleX transition. **Never `scrollIntoView`** — none needed here; if focusing a panel, use refs/`window.scrollTo`.

## Gotchas
- **Per-payer roll-up, not per-person:** the "По людям" table lists the **3 payer nodes** (Женя/Толя/Тимофей), not all 6 members. Non-payers fold in via the `.wc-sub` hint ("Юля → Тимофей", "Вика → Толя", "Галя → Женя"). Do not list Галя/Вика/Юля as rows.
- **Оплатил != Чистый баланс:** "Оплатил" = cash this payer fronted (Тимофей €240.00 — highest, so he is `.lead` in the chart); "Чистый баланс" = netted balance from `balances` (Тимофей is **−€24.50** despite paying most). Two unrelated numbers — both server-supplied; never infer one from the other. Женя leads by net (+€142.50) though he paid €186.40, not the top.
- **`--v` is a server ratio, not a client calc.** Do not compute `amount/maxAmount` in JS — render the server fraction. Mockup values (1, .777, .099) are illustrative.
- **Comped €0.00 is valid data:** the "Free walking tour" Excursion row renders as a calm `.zero` row with `.money.settled` €0.00 and a `.cn-sub` "бесплатный тур" — **not** an error, not hidden.
- **Excursion appears twice in the category table** (Catamaran €240 + comped tour €0) but the chart aggregates Excursion to one €240 bar / 53% / "2 траты". Category *count* and *sum* are server-grouped; trust the payload.
- **Total counts:** "€450.20 по 3 тратам · 4 записи" — the grand total spans 3 *paid* expenses but **4 records** (the €0 tour is a record). The settle-up (Толя -> Женя €50) is a recorded claim, **not spend** — it must NOT appear in category totals or the €450.20.
- **Soft-deleted expenses stay visible on History but are excluded from Reports roll-ups** (server filters active:false). Do not fold deleted amounts back in.
- Do not ship the `.demo-band` state switcher or the inline vanilla `<script>` — they are mockup-only review affordances; the React version drives states from query status + the tab `useState`.
