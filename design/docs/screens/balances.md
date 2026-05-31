# Balances — who owes whom (HOME, gold-standard reference) — implementation spec

## Route & purpose
- **Route:** `/trips/:tripId/balances`. Also the redirect target of `/trips/:tripId` (trip home).
- **One job:** answer "who owes whom, and how much" for the active trip. Show the viewer's signed net
  position, every payer's signed net, and the netted **directed pairwise edges** (debtor → creditor).
  Each edge offers a one-tap shortcut into settle-up. No money math here — all values are server-returned.

## Layout
- **Shell:** `AppShell` always renders all three chromes; design-system.css media queries pick one.
  - **Mobile (<1024px):** `.app-header` (back/switch · trip name + EUR · settings) at top, `.bottom-nav`
    at bottom (Balances active). No `.page-head`.
  - **Desktop (≥1024px):** `.side-rail` (280px, Балансы active) + `.app-main`; `.page-head` renders the
    `<h1>Балансы</h1>` + subtitle "Кто кому должен по поездке Greek Islands".
- **Layout helper:** the normal + loading states wrap content in **`.dash-2col`** (NOT `.aside`/`.even`):
  the answer card and the edge-list `<section>` stack on mobile and become the dashboard two-column flow
  on desktop. The error state uses **`.page-narrow`** (560px). The all-settled state uses a single
  centered `.card` (`max-width:520px; margin-inline:auto`).
- **Desktop column structure of the answer card:** `.bal-answer` becomes a horizontal panel via
  `.answer-grid` = `minmax(260px,360px) 1fr` — left `.hero` (net number, left-aligned, right border),
  right `.payer-net` (3 equal columns), with `.net-foot` spanning `grid-column: 1 / -1`.

## Component tree
```
<BalancesScreen>                         // route component; owns query + state switch
  <AppShell active="balances">           // side-rail + app-header + bottom-nav (primitive)
    <PageHead title="Балансы" subtitle="Кто кому должен по поездке Greek Islands" />
    │
    ├─ loading → <BalancesSkeleton />     // sk-hero + payer-net skeletons + 3 sk-row edge skeletons
    ├─ error   → <BalancesError kind={403|5xx|401} />   // 401 redirects to /login
    ├─ settled → <AllSettled members={payerNodes} />    // celebrated state, NEW
    └─ normal  →
         <div class="dash-2col">
           <BalanceAnswerCard                            // NEW
              viewerNet={perPayer[viewer]}               // signed Money
              perPayer={perPayer[]}                      // 3 PayerNetCell
              reconciledToZero />                        // drives .net-foot
              ├─ <Money variant="lg" signed />           // hero number (primitive)
              ├─ <PayerNetCell payer signedAmount viewer? />  // NEW ×3 (avatar + name + Money)
              └─ net-foot (check icon + "Сумма позиций сходится в ноль")
           <section>
             <SectionLabel title="Кто кому должен" count="3 перевода" />
             <Card class="edge-card">
               <DebtEdge edge from to amount />          // primitive, ×N (one per edges[])
                 ├─ pair: <Avatar from/> <ArrowIcon/> <Avatar to payer/>
                 ├─ <Money/> (edge-amt, 18px)
                 ├─ claim "<b>{from}</b> должен <b>{to}</b>"
                 └─ <Button sm secondary>Записать оплату</Button>  // → settle prefilled
```
**New screen-specific components:** `BalancesScreen`, `BalanceAnswerCard`, `PayerNetCell`, `AllSettled`,
`BalancesSkeleton`. **`DebtEdge`** is the shared primitive but its full row markup (pair + amount + claim +
record-payment button) is defined here as the gold-standard pattern.

## State
- **Server state (TanStack Query) — source of truth for every amount:**
  - `useQuery(['balances', tripId])` → `GET /trips/:id/balances` → `{ perPayer[], edges[] }`.
  - `useQuery(['trip', tripId])` for member names/initials/currency/minorUnits (Money formatting + viewer id).
  - Derived render state = pure function of the query result: `edges.length === 0` → **all-settled**;
    `isLoading` → skeleton; `error.status` → error variant. The viewer's net is read from `perPayer`
    (matched by the authenticated payer id), never computed.
  - **Invalidate** `['balances', tripId]` after a successful settle-up (`POST .../settlements`) and after any
    expense create/edit/delete/restore (those mutations live on other screens but must invalidate this key).
- **Local UI state:** essentially none for the product flow. (The mockup's `.demo-band` state-switcher is a
  review affordance — do NOT port it; real state comes from the query.) No add-expense state machine on this
  screen — A→H survey lives on `/expenses/new`.

## Interactions
- **Tap "Записать оплату"** on an edge → navigate to `/trips/:tripId/settle` pre-filled from that edge
  (`from` = debtor payer id, `to` = creditor payer id, `amount` = edge amount). Mockup encodes this as
  `settle-up.html?from=tolya&to=zhenya&amt=100.00`; in React pass via router state / query params.
- **Tap trip name / switch (header back chevron or side-rail trip row)** → `/trips` (trip switcher).
- **Tap settings icon (mobile header)** → trip settings (out of scope v1; keep the button + aria-label).
- **Bottom-nav / side-rail nav** → route changes (History, Add, Reports, Trips); Balances stays active here.
- **Error 403 "К списку поездок"** → `/trips`. **401** → redirect to `/login`. **5xx** → Retry button refetches.
- No toggles/tabs/segmented/lightbox/infinite-scroll/delete on this screen. (Success toast for settle-up fires
  on the settle-up screen, then this screen reflects the updated edges after invalidation.)

## API calls
- **`GET /trips/:id/balances`** → `{ perPayer: { payerId, net }[], edges: { fromPayerId, toPayerId, amount }[] }`.
  The set **sums to zero** (server-guaranteed; drives the `.net-foot` reconciliation line). **All amounts here
  are server-returned** — `perPayer[].net` (signed) and `edges[].amount` (positive magnitude, direction in the
  from/to ids). Client never sums, nets, or simplifies.
- **`GET /trips/:id`** → `Trip` (name, currency `EUR`, `minorUnits`, members, `payerNodes`) for labels + Money.
- **`POST /trips/:id/settlements`** is NOT called here — only navigated to (settle-up screen owns it).
- Errors per CLAUDE.md §9: `401`→login · `403`→no-access banner · `5xx`→retryable.

## States to render
1. **Loading skeleton** — `aria-busy="true"`; `.sk-hero` (kicker/number/sub bars) + 3-cell `.payer-net`
   skeletons + 3 `.sk-row` edge skeletons. Reads as the same layout, greyed — not empty, not error.
2. **Empty** — N/A as a separate state: a trip with no expenses yields zero edges, which renders as
   **all-settled**. (There is no "no data" empty distinct from settled on this screen.)
3. **Normal** — answer card (viewer net `+€142.50` credit; Женя·вы `+€142.50`, Толя `−€118.00`,
   Тимофей `−€24.50`) + reconciliation foot + 3 edges (Толя→Женя €100.00, Тимофей→Женя €42.50,
   Толя→Тимофей €18.00).
4. **All-settled** (balances-only) — celebrated `.settled-hero`: teal check art, "Никто никому не должен",
   "Все переводы по этой поездке закрыты. Баланс ровный.", overlapping payer avatars. Calm teal/grey,
   **never an error**.
5. **Error — network/5xx** — retryable banner + Retry. **403 no-access** — `.banner.error`
   "У вас нет доступа к этой поездке" + "К списку поездок" button. **401 session-expired** → redirect `/login`.
- **Toasts:** none fire on this screen directly; the settle-up success toast fires after returning here and
  the edge list updates via query invalidation.

## Validation
No form on this screen — skip. (Money input/validation lives on `/expenses/new` and `/settle`.)

## Design-system classes
Shell: `.app .side-rail .rail-brand .rail-glyph .rail-trip .rail-nav .rail-add .rail-foot .rail-acct`
`.app-header .trip-switch .trip-name .trip-cur .icon-btn .app-main .page-head .ph-sub .bottom-nav .fab-plus`.
Layout: `.dash-2col` · `.page-narrow`. Cards: `.card`. Section: `.section-label .t-heading .t-caption`.
Type: `.t-kicker`. Money: `.money .lg .cur .minor` + state classes **`.credit`** (teal, `+`) /
**`.debit`** (amber, `−`). Avatars: `.avatar .avatar.payer`. Buttons: `.btn .btn-sm .btn-secondary .btn-block`.
Banner: `.banner .banner.error`. Skeleton: `.skeleton`. Screen-local: `.bal-answer .answer-grid .hero
.hero-kicker .hero-label .hero-sub .payer-net .pn .pn-name .net-foot .edge-card .edge-row .edge-top .pair
.edge-amt .edge-bottom .edge-claim .settled-hero .settled-art .settled-chips .sk-hero .sk-row`.

## Accessibility & motion
- **Money aria:** give the hero number a human `aria-label` e.g. `aria-label="вам должны 142 евро 50 центов"`
  (sign/magnitude spoken, not glyphs). Each `PayerNetCell` and edge amount likewise reads sign + magnitude.
- **Debt direction colorblind-safe:** never color alone — always arrow + sign + explicit claim text
  ("Толя должен Жене"). `.credit` `+`, `.debit` `−`, settled = calm grey.
- **Icon-only buttons** (header switch, settings) keep `aria-label`. Decorative SVG (arrow, settled art,
  net-foot check) `aria-hidden="true"`. Settled-chips group has an `aria-label`.
- **Targets ≥44px:** "Записать оплату" buttons, nav items, header icon-btns.
- **Focus:** `:focus-visible` rings on every link/button (edges, nav, retry, "К списку поездок").
- **Motion:** honor `prefers-reduced-motion`; money never animates at rest; 120–220ms ease-out only.
  **Never `scrollIntoView`** — use refs / `window.scrollTo` if scroll is ever needed.

## Gotchas
- **Balances roll up to the 3 payer nodes only** (Женя/Толя/Тимофей), not all 6 members. Галя/Вика/Юля settle
  *via* their payer and never appear as their own edge endpoint. Render `.avatar.payer` for payer nodes.
- **Per-payer nets sum to zero** and the edge set sums to zero — the `.net-foot` "сходится в ноль" line is a
  trust signal; trust the server, never recompute. If the server set ever does not reconcile, surface it
  (show `.reconcile`/warning) rather than silently hiding.
- **Viewer net vs. a payer cell are the same number** in this sample (Женя is the viewer): the hero `+€142.50`
  equals the Женя·вы cell. Don't double-source; both read from `perPayer[viewer]`.
- **Edges are pairwise, NOT simplified.** v1 shows raw directed edges (Толя→Женя €100, Толя→Тимофей €18 are
  two separate edges even though both involve Толя). Do not "minimize transfers" — that's out of scope (§6).
- **Settle-up is a recorded claim, not a payment.** "Записать оплату" records money moved *outside* the app;
  it does not transfer funds. After it posts, invalidate and the edge shrinks/disappears.
- **All-settled ≠ empty ≠ error.** Zero edges is a *success*, rendered celebratory in teal — not the grey empty
  state and not the red error banner. Keep the three readings visually distinct.
- **Money is data-driven:** format with `Intl.NumberFormat` using the trip currency (EUR) and **minorUnits**
  from the trip — don't hardcode 2 decimals; `.cur`/`.minor` wrappers carry symbol + subordinate minor units.
- **Drop the `.demo-band` state switcher** when porting — it is review-only meta chrome, not product UI.
