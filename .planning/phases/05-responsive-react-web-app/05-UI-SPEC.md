---
phase: 5
slug: responsive-react-web-app
status: approved
shadcn_initialized: false
preset: none
created: 2026-05-31
source: Open Design handoff (staged in design/) — tokens.json (W3C DTCG) + design-system.css + 11 mockups + per-screen specs
---

# Phase 5 — UI Design Contract

> Visual and interaction contract for the responsive React web app. **Authored from the complete Open Design handoff** (staged into `design/`), not generated from scratch. The design system is externally produced and pre-validated; this contract locks it in for the planner/executor and the retroactive UI audit. The **single binding success criterion of the design is: it must NOT look AI-generated** — warm Airbnb-flavoured direction, Apple-HIG restraint on the ledger.

---

## Design System

| Property | Value |
|----------|-------|
| Tool | none (hand-tuned token system — `design/tokens.json` W3C DTCG → Style Dictionary → CSS vars) |
| Preset | not applicable |
| Component library | **none** (no Tailwind/MUI/Chakra/shadcn — design manual §3 forbids them; thin React wrappers over `design-system.css` classes) |
| Icon library | none as a dependency — **inline line-SVGs hand-ported from the mockups** (single 1.75 stroke, Lucide/Feather style, no emoji) |
| Font | **Plus Jakarta Sans** (one warm humanist sans; hierarchy by weight+size, not a second face) + system fallbacks; `ui-monospace` for IDs/hashes |
| Token pipeline | `design/tokens.json` → custom Style Dictionary config (flat-name transform) → `frontend/src/styles/tokens.css` (`:root`), then `design-system.css` component classes |

---

## Spacing Scale

Single **4px-based** scale (from `tokens.json` `space`). CSS vars `--sp-N`. No one-off values.

| Token | Value | Usage |
|-------|-------|-------|
| --sp-1 | 4px | Icon gaps, inline padding, hairline rhythm |
| --sp-2 | 8px | Compact element spacing, chip/avatar gaps |
| --sp-3 | 12px | Default control gaps, row padding |
| --sp-4 | 16px | Card padding, default element spacing, `.app-main` (mobile) |
| --sp-5 | 20px | — |
| --sp-6 | 24px | Section padding, card-pad-lg, dash gaps |
| --sp-8 | 32px | Layout gaps, page-head margin |
| --sp-10 | 40px | Desktop `.app-main` vertical padding, sticky rail top |
| --sp-12 | 48px | Desktop `.app-main` horizontal padding, empty-state padding |
| --sp-16 | 64px | Page-level spacing |

Exceptions: a handful of sub-4px values are intentional design primitives in `design-system.css` (segmented inner 3px, sheet-grip 4px height, focus-ring 3px) — these are **component internals**, not layout spacing, and are kept verbatim from the handoff.

---

## Typography

One family, weight-driven hierarchy. CSS classes `.t-display-lg .t-display .t-title .t-heading .t-body .t-caption .t-micro .t-kicker`.

| Role | Size | Weight | Line Height |
|------|------|--------|-------------|
| Display-lg (balance answer, hero amounts) | 44px | 800 | 1.05 |
| Display | 32px | 800 | 1.1 |
| Title | 24px | 700 | 1.2 |
| Heading | 19px | 700 | 1.3 |
| Body | 16px | 400 | 1.55 |
| Caption | 14px | 400 (muted) | 1.45 |
| Micro | 12px | 600 | 1.35 |
| Kicker | 12px | 700 (uppercase, tracked, subtle) | 1.35 |
| Money | tabular lining nums (`tnum`,`lnum`), 600/700/800 by size | right-aligned | — |

---

## Color

Warm-neutral ramp + **one** coral accent. All semantic, OKLCH. Components consume CSS vars only — never raw values.

| Role | Value (CSS var → token) | Usage |
|------|-------|-------|
| Dominant (60%) | `--bg` (warmgray.0, paper) / `--surface` (white) | App canvas, cards, sheets |
| Secondary (30%) | `--surface-sunken` (warmgray.50) · `--fg`/`--fg-muted`/`--fg-subtle` · `--border`/`--border-strong` | Inset wells, side-rail bg, ink hierarchy, hairlines |
| Accent (10%) | `--accent` (sunset coral, oklch ~64% 0.170 34) + `-hover/-press/-weak/-ring` | **ONLY:** primary buttons, active nav/tab, selected chip, focus rings, brand glyph, FAB, payer-avatar ring, edge arrow |
| Credit | `--credit` (teal) + `--credit-weak` | "you are owed" — paired with `+` and label (never color-only) |
| Debit | `--debit` (amber) + `--debit-weak` | "you owe" — paired with `−` and label (never color-only) |
| Settled | `--fg-subtle` on `--surface-sunken` | settled = calm grey, **not** an error |
| Destructive | `--danger` + `--danger-weak` | destructive actions / error banners only (NOT money status) |

Accent reserved for: primary CTAs, active states (nav/tab/segmented), selected participant chip, `:focus-visible` rings, brand moments (rail glyph, FAB), directed-edge arrow, payer-avatar ring. **Never** "all interactive elements," never on money at rest, never in a gradient/glow. The accent is **reversible to deep teal-green** via the `--accent*` tokens in one place.

---

## Copywriting Contract

UI copy is **Russian** (the product's audience; sample data is Cyrillic). Real copy only — no lorem, no invented metrics.

| Element | Copy |
|---------|------|
| Primary CTA (expense entry) | «Добавить расход» / submit «Сохранить расход» (pending → «Сохраняю…») |
| Nav (mobile/desktop) | Балансы · История · Добавить · Отчёты · Поездки |
| Brand subtitle | «кто кому должен» |
| Empty — no trips | h: «Пока нет поездок» · b: «Создайте первую поездку, чтобы начать считать общие расходы.» → CTA «Создать поездку» |
| Empty — no expenses | h: «Расходов пока нет» · b: «Добавьте первый общий расход — приложение посчитает, кто кому должен.» → CTA «Добавить расход» |
| All-settled (balances) | h: «Все в расчёте 🎉 → (no emoji; use a calm check seal)» «Никто никому не должен» · b: «Все балансы сведены к нулю.» |
| Trust anchor (add-expense) | «Еда + Алкоголь = Итого» + seal «подтверждено сервером» |
| Excluded participant | «не участвует» |
| Tally states | exact: «Сходится» · under: «Осталось распределить …» · over: «Превышение на …» |
| Error — network/5xx | «Что-то пошло не так. Попробовать снова» (retry) |
| Error — 403 | «У вас нет доступа к этой поездке» (no retry) |
| Error — 401 | (silent) session expired → redirect to `/login` |
| Error — invalid creds | «Неверный email или пароль» (inline on the login form) |
| Destructive — delete expense | «Удалить расход» → requires a **reason**; «Расход скрыт» on success; soft-deleted rows show who + reason + «Восстановить» |
| Success toasts | «Расход добавлен» · «Изменения сохранены» · «Платёж записан» · «Поездка создана» |

---

## Screen Inventory & Routes

| Route | Screen | Mockup / spec | Key states |
|---|---|---|---|
| `/login` ⇄ `/register` | Auth (email+password) | `login.html` / `login.md` | idle · submitting · invalid-creds (401) · 5xx · success→balances |
| `/trips` | Trip list + first-run empty | `trips.html` / `trips.md` | loading · empty · normal · 403 · 401→login |
| `/trips/new` | Create trip + guided setup (live payer preview) | `create-trip.html` / `create-trip.md` | normal · per-step invalid (400) · 5xx (draft kept) · success toast |
| `/trips/:id` | redirect → `…/balances` | — | — |
| `/trips/:id/balances` ⭐ | **Home** — per-payer net + directed edge list | `balances.html` (GOLD) / `balances.md` | loading · normal · **all-settled** · 403 · 401 |
| `/trips/:id/expenses/new` ⭐ | Guided survey A→H, single submit | `add-expense.html` / `add-expense.md` | loading · normal · pending · in-form invalid · server-error→step · 5xx · success |
| `/trips/:id/expenses/:id` | Show-the-math + reconciliation + receipt | `expense-detail.html` / `expense-detail.md` | loading · normal · soft-deleted · receipt sub-states · 403 · 401 |
| `/trips/:id/history` | Chronological ledger, infinite scroll | `history.html` / `history.md` | loading · empty · day-groups · soft-deleted+restore · settle-up rows |
| `/trips/:id/reports` | By-category / by-person tabs (chart + table) | `reports.html` / `reports.md` | loading · empty · normal (both tabs) · error |
| `/trips/:id/settle` | Recorded transfer claim, pre-filled from an edge | `settle-up.html` / `settle-up.md` | normal · pending · validation · success toast |
| (cross-cutting) | States gallery | `states.html` / `states.md` | loading ≠ empty ≠ all-settled ≠ error ≠ 403 ≠ session-expired |

⭐ = hero screens — build most carefully. `balances.html` is the gold-standard for layout, money formatting, and the directed-debt row pattern; `add-expense` is the hardest logic (the survey state machine + the no-client-math submit→server-breakdown contract).

---

## Primitives (thin wrappers over `design-system.css`)

`AppShell` (side-rail + bottom-nav + header + page-head; variants incl. `form-back`), `Money` (the **only** money renderer — tabular, right-aligned, subordinate `.cur`/`.minor`, `Intl.NumberFormat`, trip-driven minor units, **no math**), `Button` (`primary/secondary/ghost/danger`, `block/sm/lg`), `Card` (`pad/pad-lg/flat/sunken/link`), `Field`/`Input`/`Select` (+ `input-error`/`field-error`/`hint`/`input-affix`), `Chip` (the only pill; `is-on`/`is-off`), `Avatar` (`payer`/`sm`/`lg`, initials), `DebtEdge` (debtor→arrow→creditor + sign + label), `Row`/`Edge`, `Sheet` (mobile bottom-sheet → desktop dialog) + `Scrim`, `Toast`, `Skeleton`, `EmptyState`, `ErrorState` (403 / session / 5xx variants), `Banner` (`error`/`info`), `Segmented`, `Status` (credit/debit/settled), `Tag`, `Reconcile`, `Icon` (inline line-SVG set).

---

## Hard Interaction Contracts (non-negotiable — design manual §5)

- **Client does NO money math.** Server computes every split, share, food/alcohol component, per-payer roll-up, balance, reconciliation; UI displays/formats only. **Sole exception:** the add-expense **tally** sums the user's *own typed payer amounts vs typed total* for live "paid/remaining/over" feedback (input echo, re-validated server-side).
- **Debt direction explicit:** debtor → arrow → creditor + **sign + label**, colorblind-safe (credit teal `+`, debit amber `−`, settled grey) — never red/green alone.
- **Money:** tabular lining nums, right-aligned, subordinate symbol/minor units; **never animated at rest, never in a gradient**; minor units **data-driven** (not hardcoded 2).
- **Radius by role:** pill **only** on participant `.chip`; buttons/inputs `--r-sm` (8px); cards `--r-md` (12px); dialogs `--r-lg` (16px). Do not pill-ify buttons/cards/inputs.
- **One light source** (shadows top), **one accent**, no glassmorphism/glow/neon.
- **A11y/motion:** hit targets ≥44px; visible `:focus-visible` rings on every control; honor `prefers-reduced-motion`; motion 120–220ms ease-out; **never `scrollIntoView`** (scroll via refs / `window.scrollTo`).
- **€0.00 "comped" is valid** — render as a calm normal row, not an error.
- **Soft-deleted expenses** shown struck-through/greyed with who-deleted + reason + restore.
- **Ambiguous multi-payer** (2+ net-owed AND 2+ net-owe) → recoverable server error returns user to the payer step; **never auto-decompose**.

---

## Responsive Contract

- **Mobile-first.** `<div class="app">` wraps every screen; include all three chromes (the shared CSS shows the right one): mobile `.app-header` + `.bottom-nav` (<1024px); desktop `.side-rail` (≥1024px).
- **Desktop ≥1024px is the priority:** `[280px side-rail][content]` grid, `--shell-max` 1320px centered, generous `.app-main` padding (`--sp-10 --sp-12`); use width helpers `.page-narrow`(560) / `.page-read`(720) / `.page-wide`(1040) / `.dash-2col.aside`(content+360) / `.dash-2col.even`; `.page-head` h1+subtitle per screen (desktop-only). Hover/focus states for pointer use. **No horizontal scroll at 1024/1280/1440/1920; mobile column reads at 360/390/430.**
- Tablet 600–1023px keeps mobile chrome, slightly wider column.

---

## Registry Safety

| Registry | Blocks Used | Safety Gate |
|----------|-------------|-------------|
| shadcn official | none | not applicable (no shadcn) |
| third-party | none | not applicable |

No external component registry is used. The only third-party visual asset is **Plus Jakarta Sans via Google Fonts `@import`** (already in `design-system.css`) — consider self-hosting the woff2 for offline/perf in a follow-up (non-blocking).

---

## Checker Sign-Off

- [x] Dimension 1 Copywriting: PASS — real Russian copy per screen; CTA/empty/error/destructive/toast all specified above and in `design/docs/screens/*.md`.
- [x] Dimension 2 Visuals: PASS — 11 high-fidelity mockups are the visual source of truth; one light source, one accent, role-based radii, no glassmorphism/neon; line-SVG icons, no emoji.
- [x] Dimension 3 Color: PASS — semantic OKLCH token system; accent ≤10% on an explicit element list; money status is sign+label+color (colorblind-safe), never red/green alone; danger reserved for destructive/error.
- [x] Dimension 4 Typography: PASS — one family (Plus Jakarta Sans), weight-driven scale; tabular lining nums for money.
- [x] Dimension 5 Spacing: PASS — single 4px scale (`--sp-*`); documented component-internal sub-4px exceptions.
- [x] Dimension 6 Registry Safety: PASS — no registry/component library; tokens + hand-tuned CSS only.

**Approval:** approved 2026-05-31 (design contract derived from the externally-produced, pre-validated Open Design handoff; gaps were grey areas resolved autonomously in `05-CONTEXT.md`)
