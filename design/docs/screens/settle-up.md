# Settle-up entry (pre-filled from a balances edge) — implementation spec

## Route & purpose
- Route: `/trips/:tripId/settle`, opened over the Balances home, pre-filled via query: `?from=<payerId>&to=<payerId>&amt=<number>` (mockup uses slug ids `tolya|zhenya|timofey`; in React use real `payerId`s).
- One job: **record a settle-up claim** — a single payer (debtor) → single payer (creditor) → amount, for money that already moved *outside* the app. It is NOT a transfer; it is a ledger entry that nets down a balances edge. Confirmed numbers (new balances) come back from the server, not computed here.

## Layout
- Two visual layers: the **Balances backdrop** (real, dimmed context) + a **settle overlay** (mobile bottom sheet / desktop centered dialog).
- Shell: include all three chromes from CLAUDE.md §4 — `.side-rail` (desktop ≥1024), `.app-header` + `.bottom-nav` (mobile <1024). On this screen the mobile header's left `.icon-btn` is a **back-to-balances** affordance (not the trip switcher).
- Backdrop main is `.app-main.backdrop.dimmed`; it carries the desktop `.page-head` (`<h1>Записать оплату</h1>` + `.ph-sub`).
- Layout helper for the backdrop content: **`.page-read`** (720px reading column) — it holds the balances edge list `.card` + per-payer net `.card.card-pad.stack`. No `dash-2col` here.
- The settle form itself is a single narrow column inside the `.sheet` (sheet width ≈ `.page-narrow`/560 feel on desktop); pickers are a 2-col grid (`.pickers` → `1fr 1fr`).
- Overlay rendering: `.sheet-scrim` + `.sheet.settle-sheet`. On mobile the sheet docks bottom (`translateY` up); ≥1024 it becomes a centered modal dialog (`translate(-50%, -50%)`).

## Component tree
```
SettleRoute (/trips/:tripId/settle)
└─ AppShell (side-rail + app-header[back variant] + bottom-nav, active=Balances)
   ├─ BalancesBackdrop  (dimmed; reuses Balances data, read-only)
   │  ├─ PageHead h1="Записать оплату"
   │  ├─ DebtEdgeList (Card)
   │  │  └─ DebtEdge ×N  (one flagged .is-target = the prefilled edge)
   │  └─ PerPayerNet (Card.card-pad.stack)
   │     └─ NetLine ×3  (name + Status credit/debit + Money)
   └─ SettleOverlay (scrim + sheet)            // NEW
      └─ SettleSheet (Sheet wrapper)           // NEW, switches on overlay state:
         ├─ SettleForm  (state: form)          // NEW
         │  ├─ LedgerNote (claim-not-a-transfer band)   // NEW
         │  ├─ DirectionFlow (from-node → arrow → to-node)  // NEW
         │  ├─ PayerPicker ×2 (Field+Select: "Кто платит" / "Кому")  // NEW
         │  ├─ AmountField (Field + input-affix "€", money-input)
         │  ├─ Field date (optional)  ·  Field note (optional, maxlength 80, hint)
         │  ├─ Banner error (submit-time network, hidden until fired)
         │  └─ Actions: Button primary "Записать оплату" + Button ghost "Отмена"
         ├─ SettleSheetSkeleton (state: loading)   // NEW (sk-flow + skeleton rows)
         ├─ SettleClosed (state: closed; "Открыть снова")   // NEW
         ├─ ErrorState (state: error → alertdialog, Retry + К балансам)
         └─ ErrorState (state: expired → 401, "Войти заново" → /login)
```
New screen-specific components: `SettleOverlay`, `SettleSheet`, `SettleForm`, `DirectionFlow`, `PayerPicker`, `LedgerNote`, `SettleClosed`, `SettleSheetSkeleton`. Everything else reuses primitives (`AppShell`, `Card`, `DebtEdge`, `Money`, `Status`, `Field`/`Select`, `Button`, `Banner`, `Sheet`, `Skeleton`, `ErrorState`, `Toast`).

## State
Local UI (`useState`/small reducer — no money math):
- `overlayState: 'form' | 'loading' | 'closed' | 'error' | 'expired'` (the mockup's `showState`; loading/error/expired come from the create-settlement mutation lifecycle, `closed` from cancel/success).
- Form fields via **react-hook-form + zod**: `fromPayerId`, `toPayerId`, `amount` (string→number), `date?`, `note?` (≤80).
- `DirectionFlow` is derived from `fromPayerId`/`toPayerId` (initials + names) — pure presentation; mirrors the mockup `syncFlow`.
- Same-person guard: changing one select that equals the other auto-bumps the other to the first different payer (mockup `guardSame`).
- This is **not** the A→H add-expense survey state machine — settle-up is a single flat form with one submit; no branching steps.

Server state (TanStack Query):
- `['trip', tripId]` (currency + minorUnits + payerNodes for the pickers/Money).
- `['balances', tripId]` → `{ perPayer[], edges[] }` feeds the backdrop edge list + net + the prefill source.
- Mutation `POST /trips/:tripId/settlements`. On success → **invalidate `['balances', tripId]`** (and `['history', tripId]` so the settle-up transfer row appears). The new netted edges/positions are server-returned; never recompute.

## Interactions
- **Open / prefill:** route mounts with overlay=`form`; read `from/to/amt` from query → set selects, run same-person guard, sync flow, format `amt` to trip minor units. The matching backdrop edge gets `.is-target` highlight.
- **Swap payer (select change):** update `DirectionFlow` (avatar initials + name); arrow does a 160ms `translateX(3px)→0` nudge (skip under reduced-motion). Run same-person guard.
- **Amount input:** parse for echo only; clear inline error once `> 0`. No live netting.
- **Submit "Записать оплату":** validate (below) → overlay `loading` → POST → on 2xx fire success `Toast` "Платёж записан", invalidate, close to `closed` rest state; on network/5xx show inline `Banner error` (#submitErr) and stay on form; on 401 → `expired`.
- **Cancel / scrim click / Esc:** animate sheet+scrim out (200ms) → `closed` rest state ("Запись отменена — ничего не сохранено", button "Открыть снова"). Scrim dismiss applies **only** in `form` state; error/expired/loading require their explicit actions.
- **Reopen:** `closed` → `form`, focus the amount input.
- **Retry (error state):** → `loading` → back to `form` on success.
- Record-payment shortcut: this screen *is* the target of the Balances "record payment" affordance per edge.

## API calls
- `GET /trips/:id` → `Trip { currency, minorUnits, payerNodes, members }` — drives Money formatting + picker options.
- `GET /trips/:id/balances` → `{ perPayer: [{payerId, net}], edges: [{fromPayerId, toPayerId, amount}] }` (set sums to zero). **All amounts server-returned** — edge amounts, per-payer net (`+€142.50 / −€24.50 / −€118.00`), and the prefill amount.
- `POST /trips/:id/settlements` — request `{ fromPayerId, toPayerId, amount, date?, note? }` (single from → single to per CLAUDE.md §8 `SettleUp`). Response: created `SettleUp` + refreshed balances (server re-nets). On invalid → `422` field-scoped (map `amount` error to the amount field). `401` → expired; `403` → no-access; `5xx` → retryable banner.
- The client sends the *typed* amount; the resulting new balances/edges are **server-confirmed** — re-render from the invalidated `['balances']` query, do not subtract locally.

## States to render
- **Loading skeleton** (`#ov-loading`): `aria-busy`; `sk-flow` (two avatar circles + arrow) + 4 skeleton bars (select, money 58px, date, button). Reads as "form is coming".
- **Normal / form** (`#ov-form`): full editable sheet over dimmed backdrop. Default.
- **Closed** (`#ov-closed`): calm centered rest card, X glyph, "Запись отменена — ничего не сохранено", "Открыть снова". Reached after cancel **and** after a successful save.
- **All-settled** (balances-only context): if `edges` is empty there is nothing to settle — backdrop shows the celebrated all-settled balances and the overlay should not open (or shows an empty note). This screen has no edge to prefill then.
- **Error: network/5xx** (`#ov-error`, `role=alertdialog`): "Нет соединения / Не получилось загрузить форму", `Banner error` + Retry + "К балансам". Submit-time 5xx instead surfaces the inline `#submitErr` banner without leaving the form.
- **Error: 403 no-access**: full-screen `ErrorState` "у вас нет доступа к этой поездке" (not a sheet) — gate before rendering the backdrop.
- **Error: 401 session-expired** (`#ov-expired`, info banner): "Сессия истекла / Нужно войти заново", single action → `/login`; draft not saved.
- **Success toast**: `.toast.success` "Платёж записан" fires on 2xx submit, auto-dismiss ~2.6s, while sheet animates to `closed`.

## Validation
react-hook-form + zod, mirroring CLAUDE.md §9 (server is authoritative):
- `amount`: required, numeric, **> 0** (no comped €0 here — a settle-up of 0 is meaningless). Inline error "Укажите сумму больше нуля" (`#amtErr`), `.input-error` on the field. Parse with locale-tolerant `replace(',', '.')`; format/round to trip `minorUnits` on blur — do **not** hardcode 2 decimals.
- `fromPayerId` / `toPayerId`: both required, **must differ** (enforced by same-person guard; reject equal on submit too).
- `date`: optional, valid date, not in the future (sample `2026-05-28`).
- `note`: optional, ≤ 80 chars; hint "Видна всем участникам в истории."
- Server `422` re-maps `amount`/payer errors back onto their fields.

## Design-system classes
- Shell: `.app .side-rail .rail-* .app-header .icon-btn .trip-switch .bottom-nav .fab-plus`.
- Backdrop: `.app-main .backdrop .dimmed`, `.page-head` + `.ph-sub`, `.page-read`, `.card .card-pad .stack`, `.divider`, `.between`/`.cluster`, `.t-heading .t-caption .t-kicker`.
- Edges & net: `.b-edge` (screen-local) with `.is-target`, `.avatar`, `.avatar.payer`, arrow inline SVG; `.status.credit` / `.status.debit`, `.money` + `.cur` + `.minor` (credit uses `+€`, debit uses `−€`).
- Sheet: `.sheet-scrim`, `.sheet.settle-sheet`, `.sheet-grip`, `.sheet-head`, `.sheet-title`, `.sheet-explain`, `.sheet-body`, `.sheet-actions`.
- Screen-local: `.ledger-note`, `.flow` (`.node .nm .role .arrow-wrap .arrow-lbl`), `.pickers` (`.sub`), `.amount-field` (`.input.money-input`), `.reopen-rest`, `.sk-flow`, `.ov`/`.ov.show`.
- Form: `.field .label .hint .input .select .input-affix .affix .field-error .input-error`; `.t-subtle` for "— необязательно".
- Feedback: `.banner.error` / `.banner.info`, `.toast.success` (`.dot`), `.skeleton`, `.btn .btn-primary .btn-ghost .btn-secondary .btn-block`.
- Radius: pill only on `.chip` (none here); buttons/inputs `--r-sm`, sheet/cards `--r-md`/`--r-lg`.

## Accessibility & motion
- Sheet/dialog: `role="dialog" aria-modal="true" aria-labelledby="sheetTitle"`; error/expired use `role="alertdialog"`; loading `aria-busy="true"`. Inactive overlays `aria-hidden="true"`. Trap focus inside the open sheet; on open focus the first control (amount on reopen); on close restore focus to the triggering edge; **Esc** closes the form state.
- Visible `:focus-visible` rings on selects, amount, date, note, and all buttons. Hit targets ≥44px (mockup demo buttons are 32px — those are meta chrome, not product; real controls must be ≥44px).
- Icon-only buttons need `aria-label` (back = "Назад к балансам", settings = "Настройки поездки", trip switch).
- Debt direction colorblind-safe: debtor → arrow → creditor with **sign + word** ("платит/отдаёт/получает", "должен", `+/−€`), never color alone; settled = calm grey.
- Motion 120–220ms ease-out; honor `prefers-reduced-motion` for the arrow nudge and sheet/scrim slide/fade. **Never `scrollIntoView`** — scroll via refs/`window.scrollTo`.

## Gotchas
- **Settle-up is a recorded claim, not a payment** — surface the `.ledger-note` ("это запись в реестре, а не платёж; деньги внутри приложения не двигаются"). No real money moves; do not imply a transfer.
- **No client money math** — after save, the new edge/net values must come from the re-fetched `['balances']` query; never subtract the settled amount locally.
- **Payer-node only** — `from`/`to` are the 3 payer nodes (Женя/Толя/Тимофей), NOT all 6 members. Галя/Вика/Юля settle *via* their payer and never appear in the pickers.
- **From ≠ To** must hold at all times; the same-person guard auto-bumps to keep a valid directed edge.
- `closed` state is reached by **both** cancel and successful submit — distinguish copy if needed (cancel: "ничего не сохранено"; success path relies on the toast). The closed sheet is re-openable; nothing is persisted on cancel.
- The query-param prefill uses **slug ids** in the mockup (`tolya/zhenya/timofey`) — map to real `payerId`s; tolerate a missing/invalid edge (fall back to empty form, default first valid pair).
- Format the prefilled amount to the **trip's** minor units (mockup hardcodes `.00`); EUR=2 but read it from `Trip.minorUnits`.
- Scrim click dismisses **only** the editable form — loading/error/expired must not fall through to `closed`.
- The `.demo-band` state switcher in the mockup is review-only chrome — **do not port it**; overlay state is driven by route/query + mutation lifecycle.
