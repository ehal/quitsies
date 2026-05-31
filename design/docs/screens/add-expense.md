# Guided expense entry (hero branching survey A→H) — implementation spec

## Route & purpose
- **Route:** `/trips/:tripId/expenses/new` (CLAUDE.md §7). Reached from bottom-nav `[Add ＋]`, side-rail "Добавить расход", or any "add expense" CTA.
- **One job:** capture one shared expense as a guided, branching survey (A→H) and submit it in **one POST**. The server computes the split (food/alcohol components, per-person shares, per-payer roll-up, reconciliation) and returns it. The client never derives money — it only echoes the user's own typed payer sums for instant feedback (CLAUDE.md §5 sole exception).

## Layout
- **Shell:** `<div class="app">` wraps everything. Include all three chromes; CSS shows the right one.
  - Mobile (<1024px): `.app-header` repurposed — left chevron = back (`history.back()`), center title **"Новый расход" / EUR**, right `×` = cancel. `.bottom-nav` with **Add** active (`aria-current="page"`). Step **H** = sticky `.submit-bar` at viewport bottom.
  - Desktop (≥1024px): `.side-rail` (Add active), `.page-head` renders `<h1>Новый расход</h1>` + `.ph-sub` subtitle.
- **Layout helper:** screen-local `.ae-layout` — a 2-col grid `grid-template-columns: minmax(0,1fr) 340px` (close cousin of `.dash-2col.aside`). Left = `.ae-main` survey column; right = `.ae-rail` **sticky summary** (`position: sticky; top: var(--sp-10)`) holding the summary card + the real submit button. On mobile `.ae-layout` collapses to one column, `.ae-rail` is `display:none`, and the sticky `.submit-bar` (step H) takes over.

## Component tree
```
AddExpensePage (route component; owns RHF form + survey reducer)
└─ AppShell variant="form-back"        // header chevron=back, ×=cancel; side-rail Add active; page-head
   └─ <form> (react-hook-form)
      └─ AeLayout
         ├─ SurveyColumn (.ae-main)
         │  ├─ StepCard A "Что за расход?"   → CategoryGrid + DateField + TotalField
         │  ├─ StepCard B "Кто участвует?"   → ParticipantChips (Chip[])
         │  ├─ StepCard C "Кто ел?"          (food only) → PersonSwitchList(ate)
         │  ├─ StepCard D "Алкоголь в счёте?" (food only) → Segmented (Нет/Да)
         │  ├─ StepCard E "Кто пил?"         (alcohol only) → PersonSwitchList(drank)
         │  ├─ StepCard F "Алкогольные позиции"(alcohol only) → AlcoholLineList + TrustAnchor
         │  └─ StepCard G "Кто платил?"      → PayerRowList + LiveTally + payer field-error
         └─ SummaryRail (.ae-rail, desktop) → Card + submit Button + no-math hint
      └─ SubmitBar (.submit-bar, mobile)    → Button btn-primary btn-block
```
**NEW screen-specific components (build these):**
- **`StepCard`** — `.step` wrapper with circular `.step-num` badge, `.step-head` (`.step-q` question + `.step-hint`). Props: `done`, `hidden`, `stepNumber` (renumbered, see State). `.step.done` paints the badge coral.
- **`CategoryGrid`** — `.cat-grid` of `.cat` buttons (`aria-pressed`): Еда `food` / Магазин `store` / Экскурсия `exc`, plus a disabled dashed `.cat-add` ("Своя", `aria-disabled`). Single-select; drives food/alcohol branch reveal.
- **`PersonSwitchList`** — `.card.flat` list of `.person-row`: avatar + name + `.sw` toggle (`role="switch" aria-checked`). Excluded members render `.person-row.excluded` with "не участвует" text instead of a switch.
- **`AlcoholLine`** / **`AlcoholLineList`** — repeater of `.liq-line`: name input, `.segmented` mode (По объёму / Поштучно), `.x-btn` remove. By-volume → price + `Литры` text input; by-item → price + a `.stepper` integer counter (`Количество`). "+ Добавить позицию" `.link-btn`.
- **`TrustAnchor`** — `.anchor` server-confirmed equation `Еда + Алкоголь = Итого` (`.eq` mono) + `.seal` "подтверждено сервером" check.
- **`PayerRow`** / **`PayerRowList`** — `.payer-row`: avatar (synced to selected member), `.select.payer-sel` (included members; payers tagged "(плательщик)"), `.input.payer-amt`, `.x-btn`. "+ Добавить плательщика" `.link-btn`.
- **`LiveTally`** — `.tally` (`role="status" aria-live="polite"`) reading `exact|under|over`. **Client-side echo only** (sum of typed payer amounts vs typed total) — not split math.
- **`SummaryRail`** — desktop `.ae-rail` card echoing category/date/participants/(food/alcohol split when server-confirmed)/total.

Reuse primitives from CLAUDE.md §4: `Money`, `Button`, `Field`/`Input`/`Select`, `Chip`, `Segmented`, `Avatar`, `Banner`, `Toast`, `Skeleton`, `ErrorState`.

## State
**Local UI state** — model the A→H survey as a `useReducer` machine (it's a branching survey, not a wizard — all visible steps render at once, branches reveal/hide):
```ts
type SurveyState = {
  category: 'food'|'store'|'exc';   // A
  date: string; total: string;       // A (strings; RHF/zod own validation)
  included: Record<MemberId, boolean>;        // B (all true by default)
  ate: Record<MemberId, boolean>;             // C (food only)
  alcohol: boolean;                            // D gate
  drank: Record<MemberId, boolean>;           // E (alcohol only)
  alcoholLines: { id; name; mode:'by-volume'|'by-item'; unitPrice; qty }[]; // F
  payers: { memberId; amount }[];             // G
}
```
- **Branch reveal:** steps C, D, E, F are food/alcohol-gated. `food` → C, D show; `alcohol===true` (and category food) → E, F show. Switching off `food` forces `alcohol=false` and hides C–F. Store/Excursion = A, B, G only.
- **Renumber:** the `.step-num` badge counts only **visible** steps so the survey always reads 1..N (food+alcohol = 7 steps; store = 3). Derive from the visible-step list, don't hardcode.
- **Tally echo:** `remaining = total − Σ payer amounts`, rounded to minor units; classes `exact` (|remaining|<half-minor-unit), `under` (>0), `over` (<0). This is the **only** permitted client arithmetic.
- **Server state (TanStack Query):**
  - Mutation `POST /trips/:id/expenses` → returns `SplitResult`. On success **invalidate** `['balances', tripId]`, `['history', tripId]`, `['reports', tripId]`, and (if shown) `['trip', tripId]`; then navigate to balances or expense detail.
  - The screen needs the trip's member roster + `currency`/`minorUnits`; read from `['trip', tripId]` (already cached from the active-trip provider). No other reads at rest.
- **Never derive** shares/components/roll-ups/balances client-side. The TrustAnchor and SummaryRail food/alcohol figures are **server-returned** — shown only after a confirmed compute (in the mockup they're prefill placeholders; in React render them empty until the server responds, or from a re-fetch when editing).

## Interactions
- **Category select (A):** click a `.cat` → set `aria-pressed`, update `category`, reveal/hide C–F, renumber, refresh summary.
- **Date / total edit (A):** typing updates summary echo; total feeds the tally denominator.
- **Participant chip toggle (B):** flips `included[id]`; toggling off cascades — re-renders ate/drank rows (excluded → "не участвует"), removes that member from payer `<select>` options (reassign to first included if currently chosen), re-runs tally.
- **Ate / Drank switch (C/E):** `.sw` toggles `aria-checked` and the boolean. Independent layers.
- **Alcohol gate (D):** `.segmented` Да/Нет sets `alcohol`, reveals/hides E+F, renumbers.
- **Alcohol line (F):** "+ Добавить позицию" appends a line. Mode `.segmented` swaps Литры↔Количество inputs. By-item `.stepper` −/+ clamps integer ≥0; price/litres clamp ≥0 on blur. `.x-btn` removes (keep ≥1 line). qty≥0; by-item ⇒ integer (CLAUDE.md §8).
- **Payer (G):** "+ Добавить плательщика" appends a row starting at amount `0.00` (so tally immediately flags remaining). `<select>` change re-syncs the avatar (initials + `.payer` overlay). Amount `input` re-runs tally live. `.x-btn` removes (keep ≥1).
- **Submit (H):** single button (sticky bar on mobile, rail on desktop). Re-validate tally; if Σpayers ≠ total → reveal payer `.field-error`, `window.scrollTo` the payer step (**never `scrollIntoView`** — CLAUDE.md §5), preserve all typed input, submit nothing. If exact → disable button, swap label to spinner "Сохраняю…" (`.ae-spin`, honors `prefers-reduced-motion`), POST, then success.
- No tabs / infinite-scroll / lightbox / delete on this screen (those live in history/detail).

## API calls
- **`POST /trips/:tripId/expenses`** (CLAUDE.md §9) — request body shaped from survey state:
  ```ts
  { category, date, total: number, participants: MemberId[],
    ate: MemberId[], drank: MemberId[],
    alcoholLines: { mode, unitPrice, qty }[],
    payers: { memberId, amount }[], receiptId? }
  ```
  - **Response (server-computed, all amounts server-owned):** `SplitResult = { foodComponent, alcoholComponent, perPersonShares[], perPayerCharge[], reconciliation }`. The TrustAnchor equation and the SummaryRail split rows render **only** from this — never computed locally.
  - **`422`** field-scoped errors → map each back to its survey step (total→A, participants→B, drinker-missing→E, alcohol line→F, payer sum→G). The **2+-net-owed AND 2+-net-owe ("ambiguous")** case is a `422` that is **recoverable** — show the message and return focus to the **payer step (G)**; do **not** auto-decompose (CLAUDE.md §6, §9).
- **`GET /trips/:tripId`** — member roster + `currency`/`minorUnits` for `Money` formatting and the select/chip lists (cached).
- Receipt upload (`POST` receipt) is optional/attachment-only and not part of the mockup's required steps; if added, it follows the §9 receipt states.

## States to render
- **Loading skeleton:** roster not yet cached → render `Skeleton` for the chip row + payer select while `['trip',tripId]` loads. Form chrome (step cards) can render immediately; member-dependent controls show skeleton rows.
- **Empty:** n/a as a list, but a trip with a single member still renders B/G with one row (valid).
- **Normal (default):** the Taverna prefill in the mockup — Food, 6/6 included, all ate, alcohol Да, two alcohol lines (Графин узо by-volume, Mythos 0.5 by-item), single payer Женя €186.40, tally **exact**.
- **All-settled:** not applicable here (balances-only state).
- **Submit pending:** button disabled + spinner "Сохраняю…".
- **Validation error (in-form):** tally `under`/`over` + payer `.field-error`; nothing submitted, input preserved.
- **Server errors:**
  - `422` → inline field-scoped errors on the offending step (incl. ambiguous-payers → return to G).
  - `5xx`/network → retryable `ErrorState`/`Banner` near the submit, "Попробовать снова"; typed input preserved.
  - `403` → "У вас нет доступа к этой поездке" (`ErrorState`, no retry).
  - `401` → session expired → redirect to `/login`.
- **Success toast:** on confirmed save fire a success `Toast` ("Расход добавлен") and navigate; the mockup's inline "Сохранено" label is the optimistic affordance, the toast is the canonical confirmation.

## Validation
react-hook-form + zod, scoped per step (mirror server; server is authoritative — CLAUDE.md §9):
- **A · total:** required, numeric, `≥ 0`. **`0.00` "comped" is valid** — never an error; renders as a calm normal expense.
- **A · date:** required, valid date.
- **B · participants:** a **positive** bill needs **≥1 participant**. (€0 comped may have all-in with no payer charge.)
- **D/E · alcohol:** if total alcohol `> 0` there must be **≥1 drinker**; `alcohol ≤ total` (equal = alcohol-only bill, OK).
- **F · alcohol lines:** `qty ≥ 0`; by-item ⇒ **integer**; unitPrice `≥ 0`.
- **G · payers:** **Σ(payers) === total exactly** (under/over/empty all flagged); **each payer amount > 0** (a 0-amount payer is invalid once committed, though new rows start at 0 to surface the tally). Mismatch keeps all input and blocks submit.
- Field-scoped `422`s from the server overwrite/confirm the mirrored client errors on their step.

## Design-system classes
Shell: `.app .side-rail .rail-brand/.rail-trip/.rail-nav/.rail-add/.rail-foot/.rail-acct .app-header .icon-btn .trip-switch .trip-name .trip-cur .app-main .page-head .ph-sub .bottom-nav .fab-plus`.
Form & primitives: `.field .label .input .select .input-error .field-error .hint .money (.cur .minor) .money-input .card .card-pad .card.flat .divider .segmented .chip (.is-on/.is-off) .avatar (.payer .sm) .btn .btn-primary .btn-block .btn-lg .t-kicker .t-caption`.
Screen-local (in `<style>`, keep names): `.step (.done) .step-num .step-head .step-q .step-hint .cat-grid .cat (.cat-add) .cat-name .two-col .chip-wrap .person-row (.excluded) .sw .gate .gate-q .reveal .liq-line .liq-top .liq-name .liq-grid .mini-label .input.sm .stepper .link-btn .x-btn .anchor (.eq .op .tot .seal) .payer-row .payer-sel .payer-amt .tally (.exact/.under/.over .dot) .submit-bar .ae-layout .ae-main .ae-rail .sum-row (.total) .ae-spin`.

## Accessibility & motion
- **Targets ≥44px:** `.sw` (44×26 hit area), `.link-btn` (min-height 44), `.stepper` (44 tall), payer rows ≥48; verify `.x-btn` (32) sits inside a ≥44 tappable wrapper or enlarge its hit area.
- **`:focus-visible`** rings on every custom control — `.cat .sw .segmented button .link-btn .x-btn .stepper button .chip` get `box-shadow: 0 0 0 3px var(--accent-ring)` (already in the screen `<style>`); keep for the React port.
- **ARIA:** category group `role="group" aria-label="Категория"`, `.cat` uses `aria-pressed`; ate/drank `role="switch" aria-checked` + `aria-label={name}`; tally `role="status" aria-live="polite"`; icon-only buttons (`back`, `cancel`, `× remove`, `± stepper`) need `aria-label`; disabled `.cat-add` `aria-disabled`.
- **Motion:** transitions 120–220ms ease-out; submit spinner `.ae-spin` is disabled under `prefers-reduced-motion`.
- **No `scrollIntoView`** — scroll to the payer step on error via `window.scrollTo` with an offset (see `safeScrollTo`); breaks embedded preview otherwise.
- **Money:** tabular, right-aligned, subordinate `.cur`/`.minor`; never animated, never in a gradient. Debt sign/direction (where surfaced) colorblind-safe — tally uses dot + text + color, not color alone.

## Gotchas
- **Client does NO money math.** The TrustAnchor `Еда + Алкоголь = Итого` and the SummaryRail food/alcohol rows are **server-returned** (`SplitResult`), not computed. The mockup's prefill numbers are placeholders — in React, render them empty/skeleton until the server confirms (e.g. on edit-refetch), never sum lines locally.
- **The tally is the one exception** — it's a literal sum of the user's own typed payer amounts vs the typed total, for instant "paid/remaining/over" feedback. Server re-validates; the post-submit breakdown is the truth.
- **Alcohol ≠ ate are independent layers.** Who drank is a separate boolean set from who ate; don't couple them. Alcohol is split only among drinkers, food among eaters.
- **Comped €0.00 is valid** — a 0 total must pass validation and render as a calm normal expense, not an error.
- **Ambiguous multi-payer** (2+ net-owed AND 2+ net-owe) is **rejected** with a recoverable `422` that returns the user to the payer step — **do not auto-decompose / minimize transfers** (out of scope, CLAUDE.md §6).
- **Renumbering:** step badges must reflect only visible steps (store hides C–F → reads 1,2,3). Hardcoding "step 7 = payer" breaks the store/excursion branch.
- **Excluded participants cascade:** turning a chip off must drop that member from ate/drank (show "не участвует") and from payer `<select>` options, reassigning a chosen-but-now-excluded payer to a still-included member.
- **New payer rows start at 0.00** intentionally so the tally immediately flags the remaining amount — but a committed 0-amount payer is a validation error (each payer amount > 0).
- **Single submit, no optimistic amounts:** on failure preserve every typed value and surface the error on the correct step; on success show server-confirmed values only.
- **`minorUnits` is data-driven** — format via the trip's currency through `Money`; don't hardcode 2 decimals.
