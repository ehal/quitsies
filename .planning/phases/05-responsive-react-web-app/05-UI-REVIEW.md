# Phase 5 — UI Review

**Audited:** 2026-05-31
**Baseline:** `05-UI-SPEC.md` design contract + Open Design source-of-truth (`design/SPEC.md`, `design/DESIGN-BUILD-MANUAL.md` §5, `design/balances.html` GOLD, `design/add-expense.html`)
**Mode:** CODE + SPEC audit (Playwright-MCP unavailable; trip-budget SPA not running — port 3000 hosts an unrelated "CryptoOracle Hive" app, NOT this SPA, so no screenshots were captured to avoid misleading evidence). Visual fidelity judged by whether components compose the correct `design-system.css` classes/tokens and match the mockups' structure, copy, and hard rules.
**Test evidence:** `npx vitest run` → **295 passed / 295 (29 files)**, including the a11y sweep (scrollIntoView + dangerouslySetInnerHTML bans, focusability, token parity), Money formatting, integer-cents tally, route guards, and 401/403/5xx error mapping.

> Scores are ADVISORY (non-blocking). The binding design success criterion — **must NOT look AI-generated** (warm Airbnb direction, Apple-HIG ledger restraint) — is **met**: one warm coral accent used sparingly on an explicit element list, role-based radii, weight-driven type, no glassmorphism/glow/neon, no emoji, hand-ported line-SVG icons, and a verbatim port of the gold-standard mockups' structure and copy.

---

## Pillar Scores

| Pillar | Score | Key Finding |
|--------|-------|-------------|
| 1. Copywriting | 4/4 | Real Russian copy verbatim from the contract; CTA/empty/error/destructive/toast all present; «Все в расчёте 🎉» correctly de-emojified to a calm check seal. |
| 2. Visuals | 4/4 | One light source, one coral accent, pill only on `.chip`, line-SVG `Icon` set (no emoji), no glassmorphism/glow/neon; DebtEdge/answer-card reproduce `balances.html` DOM verbatim. |
| 3. Color | 4/4 | Zero hardcoded colors; all semantic OKLCH vars; no `:root`/token redefinition in any module; money status = sign+label+color (colorblind-safe); danger reserved for destructive/error. |
| 4. Typography | 3/4 | One family (Plus Jakarta Sans), tabular lining money. BUT many screen-local CSS modules introduce bespoke `font-size` values (11/13/14/15/17/18/19/21/22/30/38px) outside the `.t-*` weight-driven scale — faithful to the mockups' own ad-hoc sizes, but dilutes the strict "weight-driven scale" claim. |
| 5. Spacing | 4/4 | Layout spacing is `var(--sp-N)` throughout; raw-px are component-internals (icon/switch/stepper geometry, 6px micro-gaps) — exactly the sanctioned exceptions, ported verbatim. No `:root` spacing redefinition. |
| 6. Experience Design | 4/4 | Responsive 3-chrome shell; ≥44px targets; `:focus-visible` rings on DS + custom controls; `prefers-reduced-motion` honored; no `scrollIntoView` (statically enforced + `window.scrollTo`/`preventScroll` used); 6 distinct states per data route; debt direction explicit; money never animated. |

**Overall: 23/24**

---

## Top 3 Priority Fixes

All are WARNING-class (quality polish); there are **no BLOCKERs**. The implementation faithfully realizes the contract.

1. **WARNING — Typography scale leakage into screen CSS** — The `.t-*` classes encode a weight-driven scale (44/32/24/19/16/14/12), but the 9 feature `*.module.css` files declare ~30 distinct one-off `font-size` values (e.g. `AuthPage.module.css:241` 38px, `:71` 30px; `CreateTripPage.module.css:27` 21px; `ExpenseDetailPage.module.css:38` 22px) plus inline `fontSize:13/14/17/18` in 4 components (e.g. `ExpenseDetailPage.tsx:252`, `DeleteExpenseSheet.tsx:103`). *Impact:* a strict reading of the contract's "hierarchy by weight + size, not arbitrary sizes" is diluted; a future token-scale change won't reach these. *Fix:* promote the recurrent screen sizes (15/17/22/30px already appear in the mockups + `design-system.css` `.page-head`) into a small set of named type tokens or `.t-*` extensions, and reference those instead of raw px. Note: this is a fidelity-preserving deviation (the mockups themselves use these exact sizes), so it is polish, not a regression.

2. **WARNING — `ExpenseDetailPage` renders the category name twice** (`ExpenseDetailPage.tsx:219` Tag `{categoryName}` + `:224` `<h2 class="ttl">{categoryName}`). Because the live GET-detail contract carries no category *name* (only id), both render the stable placeholder «Категория #id», so the header shows the same string twice (tag + title). *Impact:* a visibly redundant header until the backend exposes a category name (tracked as HUMAN-UAT FOLLOW-UP). *Fix:* until a real name/expense title exists, drop the duplicate — keep the Tag for category and use the expense's own label (or a generic «Расход») for the `<h2>`, so the two lines aren't identical.

3. **WARNING — History soft-deleted who/reason + expense-detail audit line are placeholder-only.** `HistoryRow.tsx:113-126` and `ExpenseDetailPage.tsx:194-207` correctly read `deleted_by_name`/`delete_reason` defensively, but the live API doesn't yet return them, so the contract's "soft-deleted rows show who + reason" degrades to the generic «причина записана в историю правок». *Impact:* the accountability copy the design promises isn't fully visible end-to-end yet. *Fix:* wire the audit fields when the backend exposes them (already structured for it); no UI rework needed — this is a backend-availability gap, not a UI defect.

---

## Detailed Findings

### Pillar 1: Copywriting (4/4)

Real Russian copy is present and matches the Copywriting Contract line-for-line; no lorem, no AI-generic phrasing.

- **CTAs:** «Добавить расход» / «Сохраняю…» pending (`AddExpensePage.tsx:546,556`); «Создать поездку» (`TripsPage.tsx`, `EMPTY_NO_TRIPS.cta`); «Записать оплату» (`SettlePage.tsx:274`, `DebtEdge.tsx:80`).
- **Nav:** «Балансы · История · Добавить · Отчёты · Поездки» (`AppShell.tsx:66-72`); brand subtitle «кто кому должен» (`AppShell.tsx:124`).
- **Empties:** `EMPTY_NO_TRIPS` / `EMPTY_NO_EXPENSES` presets (`EmptyState.tsx:41-52`) are verbatim from the contract.
- **All-settled:** «Никто никому не должен» + «Все балансы сведены к нулю» (`AllSettled.tsx:59-60`) — and the contract's «Все в расчёте 🎉» is **explicitly de-emojified** to a calm teal check seal (`AllSettled.tsx:36-58`), exactly as the spec requires ("no emoji; use a calm check seal").
- **Tally states:** exact/under/over with «осталось …»/«превышение …» (`steps.tsx:436-443`, `tally.ts`).
- **Errors:** 403 «У вас нет доступа к этой поездке» no-retry (`ErrorState.tsx:52`); 5xx «Что-то пошло не так» + «Попробовать снова» (`:72-79`); 401 calm «Время сессии вышло» card, not a red banner (`:88-118`); invalid creds «Неверный email или пароль» inline (`AuthPage.tsx:32,170`).
- **Destructive:** «Удалить расход» with a **required reason** (`DeleteExpenseSheet.tsx`), «Расход скрыт» on success, soft-deleted rows offer «Восстановить».
- **Toasts:** «Расход добавлен» / «Платёж записан» / «Расход скрыт»/«восстановлен» (`AddExpensePage.tsx:63`, `SettlePage.tsx:33`, `ExpenseDetailPage.tsx:48-49`).
- Minor copy beyond the contract (trust-anchor placeholder, settle-up reassurance bands) is on-brand and specific.

### Pillar 2: Visuals (4/4)

Matches the mockups' structure and obeys every art-direction hard rule.

- **One coral accent, sparingly:** `Avatar.payer` ring, active nav/tab/segmented, selected chip, focus rings, FAB/rail-add, the directed-edge arrow, the reports lead-bar — the exact element list in the contract. No accent on money at rest, no accent gradient.
- **Role-based radii:** pill (`--r-pill`) appears ONLY on `.chip` (`design-system.css:307`) and the tiny `.sw` switch track (a component internal, ported from the mockup). Buttons/inputs `--r-sm`, cards `--r-md`, dialogs `--r-lg` — `Button.tsx`, `Card.tsx`, `Sheet.tsx` all honor this.
- **Line-SVG icons, no emoji:** `Icon.tsx` is a hand-ported 1.75-stroke Lucide/Feather set with zero icon dependency; every glyph cites its mockup source line. Grep for emoji/pictographs across `src` found **zero** in rendered code (the only `🎉`/`✕` hits are inside comments documenting their *absence*).
- **One light source / no glassmorphism-glow-neon:** shadows are the top-lit `--e1/e2/e3` tokens only. No `linear-gradient` in any module CSS; the sole gradient in the system is the skeleton shimmer (loading chrome). The one `backdrop-filter` in `HistoryPage.module.css:37` is on the sticky day-head (mirrors the DS `.app-header` frosted sticky pattern), not glass on content.
- **Gold-standard fidelity:** `DebtEdge.tsx` reproduces the `balances.html` `.edge-row` DOM verbatim (debtor → arrow → creditor.payer + amount + claim + secondary settle button); `BalanceAnswerCard.tsx` reproduces the `.bal-answer → .answer-grid → .hero + .payer-net + .net-foot` structure; `AddExpensePage`/`steps.tsx` reproduce the numbered survey + trust anchor + live tally markup.

### Pillar 3: Color (4/4)

- **Zero hardcoded colors:** grep for `#hex`/`rgb()`/`rgba()`/`hsl()` across non-test `src` returned **no matches**. Every color is a semantic CSS var.
- **No token redefinition:** grep for `:root`/`--accent:`/`--sp-N:`/`--bg:`/`--fg:` in `*.module.css` returned **no matches** — the generated `tokens.css` (`styles/tokens.css`, OKLCH, SD-generated) is the single source; `design-system.css` had its `:root` block removed and consumes the vars (confirmed `design-system.css:18-24` port note + `tokens.parity.test.ts`).
- **Accent ≤10% / explicit list:** of 48 `var(--accent*)` hits in modules, the majority are `--accent-ring` (focus, sanctioned); `background: var(--accent)` appears only on auth brand mark, FAB/rail-add, expense-detail active/transfer accents, and the reports lead-bar/swatch — all on the contract's allowed list.
- **Money status colorblind-safe:** credit `+` teal / debit `−` amber / settled grey — sign + label + color, never color alone (`BalanceAnswerCard.signKind`, `Money.tsx` sign glyph via `lib/money.ts` U+2212 minus, `Status.tsx` always renders a label, `ReportsPage.NetCell` wraps a signed Money in a labelled Status pill). `.tally` over-state uses `--danger` (echo validation), under uses `--debit`, exact uses `--credit` — each with a dot + text.
- **Danger reserved:** `--danger`/`--danger-weak` appear only on the delete button (`Button.danger`), error banners, the over-tally, and input-error borders — never on money at rest.
- **Accent reversibility preserved:** components reference `--accent*` only; flipping the token to teal-green in one place would re-skin the app (no per-component hardcoding).

### Pillar 4: Typography (3/4)

- **One family:** `--font-display`/`--font-body` both Plus Jakarta Sans (`tokens.css:48-49`); `--font-mono` reserved for the trust-anchor equation and IDs. No second face.
- **Weight-driven `.t-*` scale** present and used (`design-system.css:45-52`).
- **Tabular lining money:** `.money { font-variant-numeric: tabular-nums lining-nums; "tnum"/"lnum" }`, right-aligned, subordinate `.cur`/`.minor` (`design-system.css:59-74`); `Money.tsx` is the sole renderer, data-driven minor units via `deriveMinorUnits` (EUR→2, JPY→0), never hardcoded 2.
- **Deduction (−1):** the screen-local CSS modules and a handful of inline styles introduce ~30 bespoke `font-size` values outside the `.t-*` ladder — `AuthPage.module.css:241` (38px), `:71` (30px), `:110` (22px); `CreateTripPage.module.css:27` (21px), `:52` (22px); `ExpenseDetailPage.module.css:38` (22px); inline `fontSize:17/18` in `ExpenseDetailPage.tsx:252`, `ReceiptPanel.tsx:73`, `DeleteExpenseSheet.tsx:103`. These faithfully mirror the mockups' own ad-hoc sizes (e.g. `balances.html` hero-label 15px, settled-hero 26px), so it is a fidelity-preserving deviation rather than AI-generic drift — but it means the system is not a closed weight-driven scale in practice. See Top Fix #1.

### Pillar 5: Spacing (4/4)

- **Single 4px scale:** layout spacing uses `var(--sp-1..16)` throughout the components and modules; no `:root`/`--sp-*` redefinition anywhere (grep-confirmed).
- **Raw-px are component internals, not layout:** the px values found (`step-num` 26px, `.sw` 44×26/20×20/3px, `.stepper` 40/44px, icon 14/16/22px, `gap: 6px`, `padding: 6px 0` sum-rows, avatar overlap `-10px`) are exactly the "component-internal sub-4px / fixed-geometry exceptions" the contract sanctions, and they are ported verbatim from the mockups' `<style>` blocks. A few one-off `max-width` constraints in Auth (320/408px) are screen-local layout, acceptable.
- Desktop padding (`--sp-10 --sp-12`), page-head margin (`--sp-8`), card padding (`--sp-4`/`--sp-6`) all match the contract's scale-usage table.

### Pillar 6: Experience Design (4/4)

- **Responsive 3-chrome shell:** `AppShell.tsx` renders side-rail + app-header + bottom-nav; `design-system.css` media queries show exactly one per breakpoint (mobile chrome <1024px, `[280px rail][content]` grid ≥1024px, `--shell-max` 1320px centered, tablet 600–1023px keeps mobile chrome). The "no horizontal scroll 1024–1920 / mobile column at 360/390/430" remains a Manual-Only check (HUMAN-UAT) since no live render is available — but the grid/width-helper structure that delivers it is correctly composed.
- **Hit targets ≥44px:** `.btn` 48px, `.icon-btn` 44×44, `.chip` 44px, `.bottom-nav a` 48px, rail-nav 44px, `.sw`/`.input.sm`/`link-btn`/stepper all ≥44px (DS + module CSS). `a11y.sweep.test.tsx` asserts Button/Chip render real focusable elements with accessible names.
- **`:focus-visible` rings:** present on DS controls (`design-system.css:265,294`) AND on every custom control (`AddExpensePage.module.css:460-469` covers `.cat/.sw/.segmented button/.link-btn/.x-btn/.stepper button/.chip`; per-screen modules repeat for their custom controls).
- **`prefers-reduced-motion`:** the global DS rule (`design-system.css:434`) kills animations/transitions; the add-expense spinner and submit explicitly opt out too.
- **No `scrollIntoView`:** statically **enforced** — `a11y.sweep.test.tsx` fails the build if any `src` file contains the `.scrollIntoView(` call form; grep confirms only comments + the test mention it. Scrolling uses `window.scrollTo` with a header offset (`AddExpensePage.safeScrollToStep`), and `Sheet`/lightbox/CreateTrip use `element.focus({ preventScroll: true })` and refs.
- **Six visually-distinct states per data route** (loading ≠ empty ≠ all-settled ≠ error-5xx ≠ 403 ≠ session): every screen (`Balances/History/Reports/Trips/ExpenseDetail`) branches the query into a shaped Skeleton, a warm EmptyState, distinct ErrorState variants (forbidden no-retry / retry / calm 401 line), and Balances adds the celebrated AllSettled success — all mutually exclusive.
- **Debt direction explicit & money never animated:** DebtEdge/Status/Money encode direction by arrow + sign + label + position; `.money` has no transition and never sits in a gradient.
- **Destructive integrity:** soft-delete requires a reason (client guard + server `REASON_REQUIRED` mirrored), writes audit, offers restore, and handles `ALREADY_DISABLED` 409 as a calm conflict — matching the data-integrity constraint.
- **Correctness contract honored client-side:** no client money math anywhere except the sanctioned integer-minor-unit tally echo (`tally.ts`), which is documented and re-validated server-side; a guard test scans `lib/money.ts` for any summation. Composite POST carries a stable per-attempt `Idempotency-Key`; ambiguous-multi-payer routes to step G (never auto-decomposed).

---

## Registry Safety

`05-UI-SPEC.md` Registry Safety table declares **no shadcn and no third-party registries** (`shadcn_initialized: false`; `components.json` absent). The only third-party visual asset is Plus Jakarta Sans via a Google Fonts `@import` (a documented, non-blocking self-hosting follow-up). **Registry audit: not applicable — 0 third-party blocks, no flags.**

---

## Files Audited

**Contract / source-of-truth:** `.planning/phases/05-responsive-react-web-app/05-UI-SPEC.md`, `05-CONTEXT.md`; `design/SPEC.md`, `design/DESIGN-BUILD-MANUAL.md`, `design/balances.html`, `design/add-expense.html`.

**Token system:** `frontend/src/styles/tokens.css`, `frontend/src/styles/design-system.css`.

**Primitives:** `Money.tsx`, `Button.tsx`, `Card.tsx`, `Chip.tsx`, `Avatar.tsx`, `DebtEdge.tsx`, `Icon.tsx`, `AppShell.tsx`, `EmptyState.tsx`, `ErrorState.tsx`, `Status.tsx`, `Banner.tsx`, `Toast.tsx`, `Segmented.tsx`, `Sheet.tsx`, `Reconcile.tsx`, `Field.tsx`, `components/index.ts`; `lib/money.ts`.

**Screens:** `balances/BalancesPage.tsx` + `BalanceAnswerCard.tsx` + `AllSettled.tsx` + `BalancesPage.module.css`; `add-expense/AddExpensePage.tsx` + `steps.tsx` + `tally.ts` + `AddExpensePage.module.css`; `auth/AuthPage.tsx`; `trips/TripsPage.tsx`; `history/HistoryPage.tsx` + `HistoryRow.tsx`; `reports/ReportsPage.tsx`; `settle/SettlePage.tsx`; `expense-detail/ExpenseDetailPage.tsx` + `DeleteExpenseSheet.tsx` + `ReceiptPanel.tsx`.

**Evidence:** `a11y.sweep.test.tsx`; full suite `npx vitest run` → 295/295 passing (29 files).

**Grep sweeps:** hardcoded colors (0), emoji/pictographs in rendered code (0), `scrollIntoView` calls (0), `dangerouslySetInnerHTML` (0), `:root`/token redefinition in modules (0), `linear-gradient` in modules (0), accent-on-background usages (on the allowed element list only).
