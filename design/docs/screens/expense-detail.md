# Expense detail / show-the-math + receipt states — implementation spec

## Route & purpose
- **Route:** `/trips/:tripId/expenses/:expenseId`
- **One job:** *show the math.* Take one logged expense and make `€186.40` legible — who ate, who drank, who paid, how food/alcohol split, each person's share, and how those shares roll up to the 3 payer nodes. Secondary: manage the receipt attachment, edit/delete (with reason), and view the audit trail. The screen **displays** server-computed numbers only; it never derives a share, roll-up, or balance.

## Layout
- Shell wrapper `<div class="app">` includes all three chromes; CSS shows the right one per breakpoint.
  - **Mobile (<1024px):** `app-header` (back arrow → `history.back()`, title "Расход", kebab "Действия с расходом") + `bottom-nav` with **История active** (this screen lives under history). Content stacks single-column; the demo state-switcher band (`.demo-band--mobile`) sits above content.
  - **Desktop (≥1024px):** `side-rail` with **История active**; `page-head` renders `<h1>Dinner at Taverna Ouzeri</h1>` + subtitle "Разбор счёта · как €186.40 разошлись по людям и плательщикам", with the state-switcher tablist on the right.
- **Desktop column structure:** screen-local `.detail-grid` = `minmax(0,1fr) 360px`, `align-items:start`, gap `--sp-8`.
  - **`.col-main` (the math):** total card → `.layers-grid` (кто ел / кто пил side-by-side) → кто платил → состав счёта (food/alcohol bar) → доли по людям (table) → свод по плательщикам (roll-up) → reconciliation strip.
  - **`.col-side` (sticky, `top:--sp-8`):** meta facts card → actions card (+ delete-reason reveal) → receipt card → audit panel (hidden until opened).
- This is a **custom 2-col grid**, NOT one of the named helpers — `dash-2col.aside` is the conceptual analog but `.detail-grid` is screen-local. The **error** state uses `.page-narrow`.

## Component tree
```
<ExpenseDetailRoute>                       // owns the query, route params
  <AppShell active="history">              // side-rail + app-header(back,kebab) + bottom-nav
    <PageHead title subtitle/>             // desktop h1 + sub
    <ExpenseDetail expense={SplitResult}>  // the detail-grid
      <main col>
        <ExpenseTotalCard total category date active/>   // tag + meta-line + status + Money lg
        <LayerAvatars title="Кто ел"  members/>          // .avatars of .av-tag
        <LayerAvatars title="Кто пил" members/>
        <PayerRollupCard payers/>                        // кто платил: .av-tag.pay + Money
        <SplitBar food alcohol total/>                   // labeled food|alcohol bar + key + total
        <SharesTable rows footer rounding/>              // NEW — per-person tabular shares
        <PayerRollup edges note/>                        // NEW — share → payer DebtEdge-style
        <ReconcileStrip checks[]/>                       // .reconcile lines
      <aside col sticky>
        <MetaFactsCard facts/>                           // .facts rows
        <ActionsCard onEdit onReceipt onAudit onDelete>
          <DeleteReasonReveal onCancel onConfirm/>       // NEW — inline Field + reason
        <ReceiptPanel state onAttach onRetry onOpen>     // NEW — none/uploading/attached/error
        <AuditPanel entries open onClose/>               // NEW — edit-history rows
  <ReceiptLightbox open onClose/>                        // NEW — fixed overlay, focus-trapped
  <Toast/>
```
NEW screen-specific components (detail):
- **`SharesTable`** — `<table class="shares">` with thead `Участник | Еда | Алко | Доля`, a row per participant (avatar, name, `.roles` dots for ел/пил), `—` for non-drinkers, tfoot Итого. Every cell amount is a `<Money>`. Caption explains rounding.
- **`PayerRollup`** — list of `.edge` rows: `who(debtor) → arrow → who(payer)` + `edge-amt` (Money + `t-micro` "доля Гали"). Only renders edges for members who settle **via** a payer (self-paying members keep their own share — not shown as edges).
- **`DeleteReasonReveal`** — hidden card region; reveals a `Field` (reason input, required) + ghost Cancel / danger Confirm. Drives the soft-delete mutation.
- **`ReceiptPanel`** — switches on receipt status: `none` (attach CTA), `uploading` (skeleton thumb + progress), `attached` (thumb + filename/size/uploader/date + open button), `error` (banner + retry). In production the segmented switcher is replaced by real status from the upload mutation.
- **`ReceiptLightbox`** — fixed full-screen receipt view, Escape/scrim/close-button to dismiss, locks `body` scroll, focus-trapped.

## State
**Local UI (useState):**
- `receiptStatus: 'none'|'uploading'|'attached'|'error'` — in the mockup a manual switcher; in prod derived from the upload mutation state + `expense.receiptId`.
- `lightboxOpen: boolean`.
- `reasonOpen: boolean`, `reason: string`, `reasonError: boolean` (required-on-confirm).
- `auditOpen: boolean`.
- No survey/state-machine here (that lives on add-expense, A→H). This screen is read-mostly.

**Server (TanStack Query):**
- `['trip', tripId]` — trip (currency, minorUnits, members, payerNodes) for formatting + payer overlay.
- `['expense', tripId, expenseId]` — the `Expense` + its `SplitResult` (foodComponent, alcoholComponent, perPersonShares[], perPayerCharge[], reconciliation). **This is the source of every amount on screen.**
- `['expense', tripId, expenseId, 'audit']` — audit trail (lazy: fetch on first `auditOpen`).
- **Invalidate on:** delete (soft) → invalidate `['expense',…]`, `['trip',tripId,'history']`, `['trip',tripId,'balances']`; restore → same; receipt upload/delete → invalidate `['expense',…]`. Edit navigates to add-expense flow; on return invalidate the expense + balances + history.
- **No money math client-side.** The only permitted local arithmetic (live "paid so far / remaining") belongs to add-expense, not here.

## Interactions
- **Back (mobile header):** `history.back()` / router back to history.
- **State switcher (demo only):** tablist toggles normal/loading/error; remove or gate behind a dev flag in prod — real state comes from the query.
- **Edit:** navigates to the guided expense flow pre-loaded with this expense (`/trips/:tripId/expenses/new?edit=:expenseId` or equivalent edit route).
- **Чек / receiptJump:** scroll to the receipt section — via ref + `window.scrollTo`, **never `scrollIntoView`** (breaks embedded preview).
- **История правок (audit):** reveal `AuditPanel` (lazy-fetch), soft-scroll to it; close collapses it.
- **Delete:** reveals `DeleteReasonReveal`, soft-scrolls, focuses the reason input (~220ms after reveal). Confirm with empty reason → show inline `field-error` "Нужна причина для записи в аудит." + `.input-error`, refocus. Valid reason → fire `DELETE` mutation (button → "Удаляем…", disabled). On success: success toast, the row becomes soft-deleted (stays visible, struck-through where listed — e.g. history).
- **Receipt — attach / retry:** opens file picker → upload mutation → `uploading` → `attached` (or `error`). Retry re-runs the upload.
- **Receipt — open lightbox:** click/Enter/Space on the thumb (`role="button"`), or the expand icon-button → `lightboxOpen=true`, lock body scroll. Close via X, scrim click, or Escape.
- **Restore** (only reachable when this expense is soft-deleted): `POST …/restore` → toast, invalidate.

## API calls
- `GET /trips/:tripId/expenses/:expenseId` → `Expense` + **server-computed `SplitResult`**:
  `{ foodComponent, alcoholComponent, perPersonShares[]:{memberId, food, alcohol, share}, perPayerCharge[]:{payerId, amount}, reconciliation:{sharesSumOk, balancesZero} }`. **Every** number rendered (total, food/alcohol split, each per-person food/alco/доля, footer totals, each roll-up edge amount) is server-returned. The client only formats via `Money` (`Intl.NumberFormat`, trip currency + data-driven `minorUnits`).
- `DELETE /trips/:tripId/expenses/:expenseId` body `{ reason }` → soft-delete (server records who + reason + timestamp into audit). `422` if reason missing → mirror as field error.
- `POST /trips/:tripId/expenses/:expenseId/restore` → un-delete.
- `POST /trips/:tripId/expenses/:expenseId/receipt` (multipart) → upload; returns receipt meta (filename, size, uploadedBy, date). States: none / uploading / attached / upload-error.
- `GET /trips/:tripId/expenses/:expenseId/audit` → ordered audit entries `{ title, actor, datetime }`.
- (Edit reuses `POST /trips/:tripId/expenses` semantics — server recomputes `SplitResult`, may `422` "ambiguous, fix the payers" → returns user to payer step in the flow.)

## States to render
- **Loading skeleton:** `state-loading`, `aria-busy`. Total-card skeleton (tag + amount blocks) in main; `.sk-row` list standing in for shares; side-rail skeleton blocks for actions/facts. Reads as *structured grey placeholders*, not empty copy.
- **Empty:** N/A for a single existing expense (a missing/404 expense → ErrorState "не найдено", not an empty state). The **receipt sub-state** has its own "нет чека" attach-CTA empty — that is local, not the screen empty.
- **Normal:** full two-column math (the default). Success toasts fire on: receipt attached, expense edited, expense deleted (with reason), expense restored.
- **All-settled:** N/A here — "all-settled" is a **balances-only** state. An expense detail has no settled/unsettled axis; status chip shows `активен` (or struck-through if soft-deleted).
- **Error:**
  - **network/5xx:** retryable `ErrorState` with a Retry that refetches the expense query.
  - **403 no-access:** "У вас нет доступа к этой поездке" — no retry, offer link back to /trips.
  - **401 session-expired:** the mockup's `state-error` — `.page-narrow` banner "Сессия истекла" + primary "Войти снова" (`login?next=…this screen`) + ghost "К истории". Redirect to login preserving return URL.
- **Soft-deleted view:** expense still renders (numbers + math intact) but flagged deleted (struck-through title, who-deleted + reason banner) with a **Restore** action instead of delete.

## Validation
Only one form here — the **delete reason**:
- `reason` (required, non-empty after trim). Empty on confirm → `field-error` "Нужна причина для записи в аудит." + `.input-error`; clears on input. Server is authoritative (`DELETE` rejects empty reason per §9 "DELETE with a reason"). No money fields on this screen → no Σ(payers)/total/alcohol-drinker validation (those belong to add-expense §9).

## Design-system classes
- Shell: `.app .side-rail .rail-* .app-header .icon-btn .trip-switch .bottom-nav .app-main .page-head .ph-sub`.
- Layout/cards: screen-local `.detail-grid/.col-main/.col-side`; `.card .card-pad .flat .card-link`; `.section-label .stack .stack-2 .stack-3 .cluster .between .divider`.
- Money: `.money` (+ `.lg .md`) with `.cur` / `.minor` wrappers — tabular, right-aligned, subordinate symbol/minor.
- Status/meta: `.tag` (category Food), `.status.settled` (активен), `.t-display/.t-title/.t-heading/.t-body/.t-caption/.t-micro/.t-kicker`, `.t-mono .t-subtle`.
- Avatars: `.avatar` (+ `.sm .payer`); screen-local `.av-tag .av-tag.pay .avatars`.
- Math viz (screen-local, composing tokens): `.split-bar .seg-food .seg-alc .split-key .sw .split-total`; `.shares` table + `.who-cell .roles .role-dot.eat/.drink`; `.rollup .edge .arrow .who .edge-amt`; `.reconcile`.
- Receipt: `.state-band .segmented .seg-mini`; `.attach-cta`; `.uploading .progress + .skeleton.thumb-sk`; `.receipt-attached .receipt-thumb .zoom`; `.banner.error`; `.lightbox .frame .paper .close`; `.dot-sep`.
- Actions/form: `.btn .btn-secondary/.ghost/.danger/.primary/.block/.sm`; `.field .label .input .input-error .field-error`.

## Accessibility & motion
- `:focus-visible` rings on every control (already on `.receipt-thumb:focus-visible`); icon-only buttons carry `aria-label` (back "Назад", kebab "Действия с расходом", thumb-open "Открыть на весь экран", audit-close "Свернуть", lightbox close "Закрыть").
- Receipt thumb is `role="button" tabindex="0"` with Enter/Space handlers; lightbox frame is `role="dialog"` with an `aria-label`, Escape-to-close, scrim click, body-scroll lock, and should **trap focus** + restore focus to the thumb on close.
- Hit targets ≥44px: `.av-tag.pay` `min-height:44px`, lightbox close 44px, `.rollup .edge` min 56px; ensure seg-mini/action buttons meet 44px in prod (mockup uses 36px for the demo band only).
- Split bar is `role="img"` with `aria-label="Еда 132.40 €, алкоголь 54.00 €"`; roll-up arrows are `aria-hidden` and direction is conveyed by debtor→creditor order + text label "доля Гали", not color alone (colorblind-safe).
- Honor `prefers-reduced-motion` (progress-bar/lightbox `sheet-up` animations); money never animates at rest. Scroll via refs + `window.scrollTo` (soft-scroll helper) — **never `scrollIntoView`**.

## Gotchas
- **Payer roll-up rule:** only members who settle **via** a payer create an edge (Галя→Женя, Вика→Толя, Юля→Тимофей). The three self-paying payers (Женя/Толя/Тимофей) keep their own shares — they do **not** appear as roll-up edges. Don't render six edges.
- **Alcohol ≠ ate are separate layers:** "кто ел" (6) and "кто пил" (4) are independent sets. Food splits ÷ ate-count, alcohol ÷ drank-count; a person can be in one and not the other (Галя/Вика ate but didn't drink → `—` in the Алко column). Never assume drinkers ⊆ a single share.
- **Rounding is the server's:** food €22.07 ×4 + €22.06 ×2 = €132.40 exactly. Display the server's per-person values verbatim and the rounding note; do not re-divide client-side or you'll drift by a cent.
- **Comped €0.00 is valid:** the "Free walking tour" expense renders as a calm normal detail (total €0.00, food/alcohol €0.00, shares €0.00) — never an error or empty state.
- **Soft-deleted rows stay visible:** a deleted expense still opens and shows its math; it is struck-through with who-deleted + reason, and offers Restore (not Delete). Delete is a soft-delete with a mandatory reason written to audit.
- **Settle-up is not an expense:** the Толя→Женя €50.00 transfer is a recorded claim, lives in history/settle, and never appears here — this route is expenses only.
- **Demo state-switcher is mockup scaffolding:** the `.demo-band` (normal/loading/error) and the receipt `.seg-mini` switcher exist to preview states in the static HTML. In React, state is driven by the query/upload mutation — don't ship the manual switcher to users.
- **Desktop hides the in-card title:** at ≥1024px `.detail-head .total .ttl` is replaced by the label "Итого по счёту" (the h1 in `page-head` carries the name). Don't double-print the expense name on desktop.
- **Money always via `<Money>`:** even table cells and roll-up amounts; never hardcode `.00` decimals — `minorUnits` is trip-data-driven.
