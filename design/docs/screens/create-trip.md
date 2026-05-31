# Create trip + guided setup — implementation spec

## Route & purpose
- **Route:** `/trips/new` (no `:tripId` yet — trip does not exist until submit).
- **One job:** collect a new trip's name, dates, currency, and people-with-payer-overlay, then
  `POST /trips`. The live preview shows **how participants roll up to payer nodes** (self-payers + their
  dependents) before the trip is created. On success → redirect to the new trip's balances home.
- This is the only place the **payer overlay** (who settles for whom) is authored in v1. Re-configuring
  payers later only affects future expenses (the info banner says so).

## Layout
- **Shell:** wrap in `AppShell`. Mobile = `app-header` (back chevron + "Новая поездка" + close X, both
  call history.back / navigate `/trips`) and `bottom-nav` (Trips active). Desktop = `side-rail` (Поездки
  active). No trip switcher context here — trip isn't created.
- **Layout helper:** `dash-2col aside` (`.setup-aside`) = form column + **360px right rail**. Collapses to
  one column on mobile. Desktop also renders `page-head` (`<h1>Новая поездка</h1>` + `.ph-sub`).
- **Desktop columns:** LEFT = guided form (3 numbered steps + create footer). RIGHT = sticky live preview
  rail (`.preview-col` is `position: sticky; top: var(--sp-10)`; never collapsible on desktop).
- **Mobile:** single column, steps stacked; preview is a **collapsible card** below the form; create
  footer is `position: sticky; bottom: 0` with blur backdrop. Non-`normal` states (empty/error) use
  `page-narrow` instead of the 2-col grid.

## Component tree
```
<CreateTripScreen>                       // route component; owns form state + mutation
  <AppShell active="trips" header={backTitleClose}/>
  <PageHead title="Новая поездка" subtitle="…"/>     // desktop only
  // state-driven body:
  ├─ <CreateTripSkeleton/>               // loading
  ├─ <PeopleEmptyState/>                 // empty (no named people)  -> EmptyState primitive
  ├─ <CreateTripError/>                  // 5xx network -> ErrorState/Banner(error)
  └─ <SetupGrid> (dash-2col aside)       // normal
       ├─ <SetupForm>
       │    ├─ <StepSection idx="01" title="Как называется поездка?">
       │    │    ├─ <Field label="Название"> (Input, FieldError name-err)
       │    │    └─ <DateRange from to>  → <NightsLabel/>     // NEW
       │    ├─ <StepSection idx="02" title="Основная валюта">
       │    │    └─ <CurrencyPicker/>     // NEW: cur-glyph + Select
       │    └─ <StepSection idx="03" title="Кто едет">
       │         ├─ <Banner variant="info"/>
       │         ├─ <PeopleEditor>        // NEW: maps people[] → PersonRow[]
       │         │    └─ <PersonRow/>      // NEW (avatar+name input+via Select+remove)
       │         └─ <AddPersonButtons/>   // NEW: managed + invite dashed rows
       │    └─ <CreateFooter/>            // summary + Button primary "Создать поездку"
       └─ <PayerPreview>                  // NEW (right rail / collapsible card)
            └─ <PayerGroup>* → <PayerNode> + <DependentRow>*   // NEW
```
NEW screen-specific components (detail):
- **`PersonRow`** — props `{person, payers, onName, onVia, onRemove}`. Renders `.prow`: `Avatar`
  (`.payer` ring when `via==='self'`), inline `.pname` text input, "оплата через" `Select` (`.settled`),
  remove `icon-btn` (`.rm`). Options = "сам платит" + every **other** self-payer.
- **`PayerPreview` / `PayerGroup` / `PayerNode` / `DependentRow`** — read-only grouping mirror. Each
  payer = a `.pv-group` with the payer + a nested `.pv-deps` list of dependents (arrow + "оплата через
  X"). Footer: "Балансы сводятся к N плательщикам". **Pure derivation of local form state — no money.**
- **`CurrencyPicker`** — `.cur-glyph` (the selected symbol) + currency `Select`; changing it updates the
  glyph + footer-summary currency code.
- **`DateRange` + `NightsLabel`** — two coupled date `Field`s with a `→` between; nights/days label is a
  **display-only** count (calendar arithmetic, NOT money math; ru pluralization).

## State
**Local UI state (`useReducer` over a draft):**
```ts
type Draft = { name; from; to; currency; people: Person[] }
type Person = { id; name; via: 'self' | personId; invite: boolean }
```
Actions: `setName/setDates/setCurrency`, `addPerson(invite)`, `removePerson(id)` (promote orphaned
dependents to `self`), `setName(id)`, `setVia(id, via)`. Derived selectors (memoized, **not money**):
`payers = people.filter(via==='self')`, `payerGroups`, counts for the summary/preview. Also local:
`previewCollapsed` (mobile), `nameError` flag.
This is **not** an A→H survey machine (that's add-expense). Here it's a flat editable form with live
client-side grouping — the only legitimate client derivation, since payer grouping is structural, not
monetary.

**Server state (TanStack Query):**
- Mutation `useMutation(POST /trips)`. On success: `queryClient.invalidateQueries(['trips'])`, then
  `navigate('/trips/:newId/balances')`. No query is read on entry (nothing to fetch for a new trip).
- The client sends the draft; the **server is the source of every future amount** — this screen produces
  none.

## Interactions
- **Type name** → clears `input-error` + hides name-err inline.
- **Pick dates** → recompute nights/days label only (display); invalid/reversed range → "выберите даты".
- **Change currency** → update `.cur-glyph` symbol + footer summary currency code. (Currency is fixed
  per trip; `minorUnits` derives from it server-side.)
- **Edit a person's name** → live-update that row's avatar initials + every other row's via-Select option
  labels + the preview.
- **Change "оплата через"** → re-group live: row avatar gains/loses `.payer` ring, preview regroups,
  payer count updates everywhere.
- **Add person (managed / invite)** → append blank row, focus its name input (via ref, **never
  `scrollIntoView`**). Invite vs managed differ only by the `invite` flag (managed = no account; invite =
  self-tracks expenses).
- **Remove person** → drop row; any dependents of a removed payer are **promoted to `self`** (never
  orphaned to a dead node).
- **Toggle preview** (mobile only) → collapse/expand card, flip `aria-expanded` + chevron. Desktop is
  always expanded (CSS forces `.preview-body` visible, hides chevron).
- **Create** → validate (below). If OK: disable button, label "Создаём…", fire mutation.

## API calls
- `POST /trips` (CLAUDE.md §9). Request body shape:
  ```ts
  { name, currency, from?, to?,
    members: { name; initials; settlesVia: 'self' | <memberRef>; invite: boolean }[] }
  ```
  The client assigns local ids only; server returns canonical `Trip`
  `{ id, name, currency, minorUnits, members[], payerNodes[] }`.
- **Server-returned amounts:** none on this screen. There are **no splits/shares/roll-ups/balances** to
  display here — the payer grouping in the preview is structural, derived from local input, and carries
  no money. `minorUnits` is server-decided from the chosen currency (don't hardcode 2 decimals downstream).
- On success the app navigates to `GET /trips/:id/balances` (separate screen).
- Errors: `422` field-scoped (e.g. empty name, no members) → map to the relevant step's `FieldError`;
  `5xx`/network → error state (draft preserved); `401` → login; `403` n/a (no trip yet).

## States to render
- **Loading skeleton** (`#state-loading`, `aria-busy`) — grey `.skeleton` blocks mirroring the 2-col
  layout (form fields + preview rows). Distinct from empty: shimmer placeholders, no copy, no CTA.
  Mainly the post-submit "Создаём…" pending shape; entry is usually instant.
- **Empty** (`#state-empty`) — no named people yet. Centered `page-narrow` card with illustration +
  "Пока никто не добавлен" + "Добавить человека" CTA. Distinct: friendly, single primary action.
- **Normal** — the 2-col form + live preview (default).
- **All-settled** — **N/A** (balances-only concept; this screen has no balances).
- **Error: network/5xx** (`#state-error`) — `Banner variant="error"` "Не удалось создать поездку … Черновик
  сохранён", with "Повторить" (primary) + "К списку поездок" (secondary). Draft stays in memory.
- **Error: 401 session-expired** → redirect to `/login` (global handler, not a local panel).
- **Error: 403 no-access** → N/A here (trip not created yet).
- **Success toasts:** fire `Toast` "Поездка создана" on `POST /trips` 201 just before navigating to
  balances. (Per-field 422s are inline, not toasts.)

## Validation
Server-authoritative; UI mirrors per step (CLAUDE.md §9):
- **Step 01 — name:** required, non-empty after trim. Empty → `input-error` + inline "Введите название
  поездки", focus the field. Cleared on input.
- **Step 01 — dates:** optional; if both present, `to >= from`. Reversed/invalid → nights label shows
  "выберите даты" (advisory, non-blocking in v1).
- **Step 02 — currency:** one of the offered ISO codes; defaults EUR. Required (always has a value).
- **Step 03 — people:** at least **one named** person (`name.trim()` non-empty) to create. If none →
  route to the empty state rather than a field error. A self-payer referenced by a dependent's `via` must
  still exist (removal auto-promotes, so this can't dangle).
- No monetary validation on this screen (no totals/payers-sum here — that's add-expense).

## Design-system classes
Shell: `app · side-rail (rail-brand/rail-trip/rail-nav/rail-add/rail-foot/rail-acct) · app-header ·
icon-btn · trip-switch/trip-name · app-main · page-head/.ph-sub · bottom-nav (.active, .fab-plus)`.
Layout: `dash-2col aside · page-narrow`. Cards: `card · card-pad · card-pad-lg`.
Form: `field · label · hint · input · select · input-error · field-error · stack-2/3/4 · cluster`.
Buttons: `btn · btn-primary · btn-secondary · btn-block`. People: `avatar · avatar.payer · avatar.sm`.
Feedback: `banner.info · banner.error · skeleton · t-title · t-muted · t-kicker`.
Screen-local (in `<style>`, layout-only, no token/component overrides): `step-sec/step-head/.idx/.step-note ·
daterange/.to/.nights · cur-row/.cur-glyph · people/.prow/.pname/.kind/.settled-wrap/.settled/.rm/.payer-flag ·
add-row/.sub · preview-card/.preview-head/.pv-title/.pv-sub/.chev/.preview-body · pv-group/.pv-payer/
.pv-name/.pv-role/.pv-deps/.pv-dep/.pv-arrow/.pv-dname/.pv-via/.pv-foot · ct-footer/.summary`.
(`demo-band` / `.state` are the mockup's review-only state switcher — **do not port**; React Query +
router state drive states instead.)

## Accessibility & motion
- Every control has a visible `:focus-visible` ring (`.prow:focus-within` outlines the whole row;
  `.add-row`, `.preview-head` have explicit rings). Targets ≥44px: `.pname`, `.settled`, `.rm` (44×44),
  `.add-row` (52px min).
- Icon-only buttons need aria-labels: header back ("Назад"), close ("Закрыть"), remove ("Убрать
  участника"), via-Select ("Оплата через — за кого считается этот человек"), name input ("Имя участника").
- Preview toggle uses `aria-expanded` + `aria-controls`; decorative SVGs `aria-hidden`.
- Honor `prefers-reduced-motion` (shared CSS); transitions 120–220ms ease-out (chevron rotate, row
  border). **Never `scrollIntoView`** — focus new rows via ref / `window.scrollTo`.
- Payer/dependent direction shown with **arrow + text label** ("оплата через X"), not color alone;
  colorblind-safe. (No debt sign/credit-debit here — no balances on this screen.)

## Gotchas
- **No money on this screen.** The payer-grouping preview looks like balances but carries zero amounts —
  it's structural roll-up of `via==='self'`. Don't fetch or render any `Money`/edge here.
- **Removing a payer promotes its dependents to `self`** — never leave a dependent pointing at a deleted
  node, and the payer count must reflect the promotion immediately.
- **Via-Select options exclude the person themselves** and list only **current self-payers**; renaming a
  person must re-label every other row's options and the preview live.
- **invite vs managed** is a single boolean overlay, not a separate hierarchy — both produce a `Member`;
  invite = self-tracks, managed = no account. Don't model them as different member types.
- The mockup's `demo-band`/`#state-*` switcher and `?state=` query param are **review scaffolding** — the
  React app derives states from query/mutation status, not a manual toggle.
- `minorUnits` is **data-driven from currency** and decided server-side; never assume 2 decimals for any
  later money display in this trip.
- Re-configuring payers later **does not retroactively recompute** recorded expenses (the info banner is a
  real product rule, surface it).
- Desktop preview is **never collapsible** (CSS overrides force it open + hide chevron) — don't wire the
  collapse handler to fire on desktop.
