# Design Brief — Trip Budget Planner (Open Design Handoff)

**Document type:** Design brief — input to Phase 5 (responsive React web app)
**Audience:** Product designer (Open Design)
**Deliverable expected back:** (1) a Style-Dictionary-ready design-token system in **W3C DTCG JSON**, and (2) mockups for the v1 mobile-responsive web screens listed in Section 5.
**Status of one item below is a hard blocker — see Section 4.**

---

## 1. Product context

**Trip Budget Planner** is a shared-expense tracker for group trips. A group configures a trip (internally an "epoch") — its participants, who pays for whom, and the trip's single currency — then logs shared expenses (restaurant bills, store/market purchases, excursions/rentals). For each expense the app splits the cost across only the people who actually took part, rolls each person's share up to their responsible payer, nets the balances pairwise, and shows **who owes whom and how much**.

**The core value — the one sentence the whole product serves:** accurately answer **"who owes whom, and how much"** for a group's shared trip spending, with correct handling of partial participation (only those who took part pay), separate alcohol splits (drinkers ≠ eaters), and multi-payer bills — so the group never argues over receipts. The headline competitive complaint we are beating: *"Splitwise took 15 minutes to log a 4-person lunch."* The common case must be **1–2 taps**.

**The first real economic subject.** A 6-person trip to a Greek island: three married couples, where within each couple **one spouse settles for the pair**:

| Person | Settles via (payer node) |
|---|---|
| Женя (payer) | self |
| Галя | Женя |
| Толя (payer) | self |
| Вика | Толя |
| Тимофей (payer) | self |
| Юля | Тимофей |

**Critical: this is NOT a hardcoded "couple" feature.** It is a configurable **payer overlay** — every Person has a `settled_by` target that defaults to *self*. The same mechanism expresses solos, couples, a family of four, or everyone-for-themselves, and must scale to **4 / 6 / 7 / 8 / 9** people in different shapes. There is no "Couple" widget anywhere. Use these six names (and Юля often opting out of a meal) as realistic sample data in mockups, and roll balances up to the **three payers** (the economic subjects), not all six individuals.

A second, equally important property of the product: if everything else fails, the money math must be **provably correct** and the ledger **tamper-evident**. That shapes several screens (audit trail, soft-delete, "show the math" breakdown) and several display rules below — treat them as load-bearing, not decorative.

---

## 2. Surface & platform

- **v1 surface = mobile-responsive web ONLY** — a React single-page app. Design it **mobile-first / thumb-reachable** (expense entry happens at the restaurant table, on phones), then scale up responsively to tablet/desktop.
- **Do NOT design** Telegram-bot screens or native-mobile (iOS) screens, navigation, or platform chrome. Those are later, separately-staged surfaces (responsive web → Telegram group bot → native iOS).
- **Tokens must stay portable.** Name tokens semantically (no web-only assumptions baked into names) so the later surfaces can reuse the same token system. But again — design only the web surface now.

---

## 3. Visual & Art Direction

### Intended Feel

Trip Budget Planner should feel like a **crafted, premium financial instrument with travel warmth** — confident, calm, and exact, never cute or generic. The product holds people's money math between friends, so the visual language must earn trust first and delight second. Two reference languages anchor the work, and each is referenced for a specific, load-bearing reason:

- **Apple (Human Interface Guidelines spirit) — for the trust and craft.** We borrow Apple's *deference to content* (chrome recedes, the numbers and the "who owes whom" answer lead), its *precise, confident typographic hierarchy*, its *restraint* (nothing decorative that doesn't carry information), and its *physically-plausible depth and motion* (a single consistent light source, layers that feel real rather than stickered on). This is what makes a ledger read as authoritative rather than as a toy. When in doubt, remove an element rather than style it.
- **Aviasales — for the personality and warmth.** Apple alone risks reading cold and clinical for a *trip-with-friends* product. Aviasales contributes a **warm, confident travel personality**: one bold, ownable accent used decisively (not a timid pastel), a measured amount of playfulness and character in the *non-financial* surfaces (empty states, onboarding, the expense-entry flow), and purposeful micro-interactions that feel friendly without undermining seriousness. The rule that reconciles the two: **Apple governs the ledger; Aviasales governs everything around it.**

### Actionable Principles

**Type.** One real, restrained type scale — not arbitrary sizes. Use a system UI sans for body/UI (San Francisco / Segoe / Roboto via the system stack, or a single licensed grotesque such as Inter). **A distinctive display/headline treatment is required, not optional** — one undifferentiated system sans dropped on every size *is* the generic-template look and is not acceptable. Concretely: pair the body sans with a display face that has real character (a humanist/editorial sans, or a confident geometric) explicitly **distinct** from the body face for **Display + Title** in the scale, the **trip-name in the app header**, and the **headline figures on empty/onboarding states**; OR, if a single family is used throughout, the display tier must be a *tuned* setting (tighter tracking, heavier weight, an optical-size axis) so Display never reads as "just bigger body text." Define a modular scale (suggested ~1.2–1.25 ratio): Display, Title, Heading, Body, Caption, Micro. Hierarchy comes from **size + weight + color**, not from decoration. Critically: **all monetary figures use tabular/lining numerals** (`font-variant-numeric: tabular-nums lining-nums`) so digits align in vertical columns and amounts never "wiggle" between rows. Currency symbols and minor units are visually subordinate (slightly smaller/lighter) so the magnitude reads first.

**Color / accent.** A **neutral, content-first palette** (a true neutral gray ramp — warm-tinted, not blue-gray "AI" slate — plus near-black ink and an off-white surface) carries 90% of the UI. **Exactly ONE confident brand accent**, used decisively for primary actions, active states, and brand moments — never spread across every element.

The single accent's **hue is itself a constraint, not just an adjective.** It should read as warm travel personality (Aviasales energy) — an **amber / coral / sunset-orange, or a deep confident green/teal** that pairs with the warm-neutral gray ramp. It **MUST NOT** sit in the blue-violet-indigo "AI-default" band (≈220–280°), and **MUST NOT** be a timid pastel. (Note: the indigo/violet band is already banned for gradients elsewhere in this section — it is equally banned as the accent hue.) Deliver **2–3 named candidate accents** with a one-line rationale each and a colorblind-safe contrast check against ink and surface; the chosen hue is then bound to the single accent primitive token so it is reproducible by construction.

Semantic colors are **reserved and unambiguous**: one "you are owed / positive" hue and one "you owe / negative" hue, chosen to be colorblind-safe (do not rely on red/green alone — pair with sign, label, and direction). Accent is *not* a status color; status colors are *not* the accent. No gradients on text or money.

**Accessibility acceptance criteria (measurable, not aspirational).** Body/ink and **all money-role text** must meet **WCAG 2.1 AA — ≥ 4.5:1** contrast against their surface tokens. Non-text UI (focus-ring, borders, chips, control outlines) must meet **≥ 3:1**. The two balance hues (positive / negative) must be distinguishable under **deuteranopia and protanopia** AND must never be the sole signal (always paired with sign + label + direction, as above). Supply the measured contrast values in each color token's `$description` or an accompanying note so they are verifiable at handoff.

**Spacing.** A single disciplined spacing scale (suggested 4px base: 4, 8, 12, 16, 24, 32, 48, 64) — every margin, pad, and gap is a token from this scale, never a one-off `13px`. Generous, intentional whitespace around the balance summary and per-person rows; density is allowed in the expense *history*, but the *answer* ("who owes whom") always gets breathing room. Whitespace is a feature, not empty space to fill.

**Shape / radius.** A small radius scale, **applied by role**, with concrete values so "small scale" is reproducible rather than drifting into the soft, bubbly generic-AI look. Suggested bindings: `radius.none = 0`; `radius.input` / `radius.card = 8–10px` (calm, document-like — reinforces "the ledger reads as authoritative"); `radius.sheet =` top-corners only; **full-pill radius is reserved for the participant toggle chips ONLY** (Section 4 "Toggle/chip states", Section 6 Step B) — buttons, cards, and inputs are **not** pill-ified. The principle: *cards and the ledger read crisp and document-like, not bubbly.*

**Depth / elevation.** A small, fixed elevation ladder (e.g. 0 / 1 / 2 / 3) with **one agreed light source** (top, slightly forward) so every shadow casts the same direction and softness. Cards lift subtly; modals and the active expense-entry sheet sit higher. Shadows are soft and low-opacity — depth communicates layering, never draws attention to itself. No glow, no neon edges, no frosted blur as a default surface. **If dark mode is in scope** (see Section 10), elevation in dark must be achieved by **surface-tint / contrast steps, NOT by glow** — shadows barely read on dark surfaces, and "elevation-by-glow" is exactly where the generic look re-enters. The no-glassmorphism / no-glow / single-light-source rules apply identically in both modes.

**Iconography.** A **single coherent icon set** (e.g. one of: SF Symbols-style, Lucide, Phosphor) at a consistent stroke weight and grid. Icons are functional wayfinding, paired with labels for any money-affecting action. **No emoji as iconography**, no mixing icon families, no decorative icons that mean nothing.

**Illustration / empty states (the warmth surface — needs a positive spec, not just a "don't").** This is the primary place Aviasales warmth is expressed and therefore the primary place generic stock art creeps in. Define **one** illustration style and hold to it: e.g. *warm flat spot illustrations, a single confident line weight, drawn from the **accent + 2 neutrals only** — no gradients, no photoreal 3D blobs.* Tie the illustration palette to the **same token ramps** as the rest of the UI so it can never introduce an off-palette purple. Name a small motif vocabulary (travel / island / receipt / coins). Art must be **original / brand-led, not stock**, and confined to the **non-financial** surfaces (empty states, onboarding, first-run) — consistent with "Apple governs the ledger." (Whether any brand assets exist to anchor this is Open Question #21.)

**Motion.** Functional and quick: 120–220ms for state changes, gentle standard easing (ease-out for enter, ease-in for exit), spring only where it reinforces a physical action (a sheet sliding up, a balance settling). Motion confirms cause and effect (add expense → balances update with a brief, legible transition). **Balance and ledger figures never animate decoratively** — a recomputed balance may cross-fade or count *once* to its final value, then sit still. Respect `prefers-reduced-motion`.

**Numbers / money (the trust dimension).** This is non-negotiable and overrides aesthetic preference. Amounts are **right-aligned** in any column or list. Tabular figures throughout. Debtor → creditor direction is **explicit and unidirectional** ("Anna owes Boris **€42.50**"), reinforced by an arrow or directional layout, never left to color alone. Settled/zero balances read as calm and resolved (muted, a check), not as an error. Money is never inside a gradient, glow, or animated counter at rest. The ledger should be *boring in the best way*: exact, scannable, and impossible to misread. **Minor-units are data-driven, never a hardcoded mask** — the tabular-numerals token and the column-alignment rule must accommodate a **variable** minor-unit count (0 / 2 / 3) driven by the trip currency: align on the decimal separator where present, on the last digit where absent. Any `.00` shown in this brief is **a EUR illustration only, not a format mask** (see Section 8 and Open Question #12).

### DO / DON'T

| Dimension | DO | DON'T (named generic-AI anti-patterns to avoid) |
|---|---|---|
| Background / color | One confident accent (warm — amber/coral/orange or deep green/teal) over a warm-neutral, content-first palette | Purple/violet/indigo "AI gradient" backgrounds **or accent**; neon glows; glow-on-everything |
| Surfaces / depth | Soft, single-light-source elevation ladder (0–3); in dark, elevation by surface-tint not glow | Glassmorphism / frosted blur used everywhere as a crutch; fake depth with shadows disagreeing on light direction; elevation-by-glow on dark |
| Landing / layout | Real information hierarchy driven by the task (the balance answer leads) | The default SaaS hero: centered headline + gradient blob + two pill buttons; "bento grid" cliché with no real hierarchy |
| Iconography | One coherent icon set, consistent stroke, paired with labels | Emoji as icons; mismatched/inconsistent icon families; meaningless decorative icons |
| Shape / radius | A small radius scale by role (card/input 8–10px); full pill ONLY on participant chips | Over-rounding everything; pill-ifying every control (buttons/cards/inputs) |
| Type | A genuine modular scale + a REQUIRED distinctive display face; tabular numerals for money | One undifferentiated system sans at every size; generic font default dropped on a gradient (Inter-on-purple) with no type system |
| Illustration / empty states | One defined warm style (flat spot, single line weight, accent + 2 neutrals, original art) | Lifeless stock 3D blobs / generic illustration library with no brand voice; off-palette colors |
| Spacing | Every value from one 4px-based scale | Arbitrary one-off values; inconsistent, eyeballed spacing |
| Motion | Quick, functional, single-purpose; static money at rest | Decorative looping animation; balances that bounce/animate continuously |
| Money display | Right-aligned, tabular, explicit debtor→creditor, colorblind-safe, variable minor-units | Money inside gradients/glows; status conveyed by red/green color alone; a hardcoded two-decimal mask |

### Encoding the Direction in Tokens

This art direction must be **reproducible by construction**, not re-derived per screen — so it lives in the design-token system (W3C DTCG JSON → Style Dictionary → CSS variables + a TS theme), which is the single source of truth consumed by both Figma and code. Tokens are layered: **primitive** tokens (the raw ramps — the neutral gray scale, the single accent ramp, the two semantic money hues, the type-size scale, the 4px spacing scale, the radius scale, the elevation ladder, the motion durations/easings) feed **semantic/alias** tokens that bind them to meaning (`color.surface`, `color.ink`, `color.accent`, `color.balance.positive`, `color.balance.negative`, `radius.card` vs `radius.pill`, `elevation.card` vs `elevation.sheet`, `font.numeric` carrying `tabular-nums lining-nums`, `motion.state` vs `motion.sheet`). Because there is exactly *one* accent primitive, *one* spacing base, *one* light source encoded in the elevation tokens, and a *closed* set of semantic money colors, the generic-AI anti-patterns become literally unexpressible — there is no "extra purple," no one-off `13px`, and no second icon weight to reach for. Components reference only semantic tokens; designers and engineers compose from the same closed vocabulary, and the crafted, trustworthy feel is guaranteed rather than hoped for. (The exact DTCG `$type` each category must carry, the composite-token shape, and the canonical group namespaces are pinned in Section 4 — that is what makes this token set actually *compile* on first try.)

---

## 4. Design-token handoff contract  ⚠️ THE BLOCKER

> **Phase 5 is blocked until the token output format is confirmed.** Everything else in this brief can proceed in parallel, but the styling layer of every screen depends on this single decision. Read this section first.

### Required deliverable format: **W3C DTCG JSON** (not a proprietary / Figma-only export)

The token files **must** be returned as **W3C DTCG (Design Tokens Community Group) JSON** — one or more `*.tokens.json` files — using:

- `$value`, `$type`, and `$description` keys on every token;
- token references expressed as **aliases**, e.g. `"{color.primitive.accent.500}"`, so the pipeline resolves the primitive → semantic chain rather than receiving flattened literals;
- a clear **primitive → semantic/alias** layering (see Section 3, "Encoding the Direction in Tokens").

A proprietary or Figma-only export is the explicit failure mode: it forces an additional converter layer and **re-blocks Phase 5**. There are no tokens in the repo today — this is a clean input, not a reconciliation of existing files.

### Scope of the designer's deliverable (what is and is NOT handed back)

The designer's deliverable is **only** the DTCG `*.tokens.json` files (plus the Figma mockups). The compiled CSS custom properties **and** the optional TypeScript theme object are **engineer-side build artifacts** generated *from* those tokens by Style Dictionary — they are **not** an additional designer output. Do not produce them.

### Pin these before authoring (acceptance criteria for closing the blocker)

These three decisions decide whether the returned JSON compiles on the first run versus silently re-blocking Phase 5:

1. **DTCG draft version + dimension format.** DTCG is a moving draft and the `dimension` format **changed** between drafts: older usage is a bare string (`"16px"`); the current draft requires an object (`{"value": 16, "unit": "px"}`). Pin the target explicitly — **DTCG 2024+ draft, object-form dimension `{value, unit}`** — or, equivalently, *"whatever Style Dictionary 5.4.x + the Tokens Studio plugin round-trips."* Confirm the designer's export tool **and version**, and treat a conformant-but-wrong-draft delivery as not closing the blocker.
2. **`$type` per category (DTCG type vocabulary — Style Dictionary keys off this).** Set `$type` on group nodes (inherited by children) and ensure every alias points to a **same-typed** token:

   | Category | Required DTCG `$type` |
   |---|---|
   | Color (all) | `color` |
   | Spacing, radius, border-width, type-size, line-height | `dimension` |
   | Font family | `fontFamily` |
   | Font weight | `fontWeight` |
   | Motion duration | `duration` |
   | Motion easing | `cubicBezier` |
   | Elevation / shadow | `shadow` (composite) |

3. **Composite-token shape (the single most likely thing to silently break `var(--…)` output).** Elevation/shadow, motion, and the type scale each map to a DTCG **composite** concept and are a known sharp edge in Style Dictionary 5 / DTCG (they need a custom transform/format or the Tokens Studio preprocessor to expand into CSS `box-shadow` / `transition` shorthands and Tailwind `@theme` entries). **Decide and state the shape:**
   - **Elevation:** either (a) deliver DTCG composite `shadow` tokens *and* note the build needs a shadow-composite transform/format, or (b) deliver **exploded primitives** (`elevation.card.color/.offsetX/.offsetY/.blur/.spread/.opacity`) that compose into one `--shadow-card` variable. Pick one and say which.
   - **Motion:** deliver `duration` and `cubicBezier` as **separate primitives** feeding a semantic `motion.state` / `motion.sheet`, not one transition composite (unless the composite path is explicitly chosen).
   - **Type:** deliver `size` / `lineHeight` / `weight` / `family` as **separate tokens**, not one typography composite (unless the composite path is explicitly chosen).

### Canonical group namespaces (the names become the `--token` and the Tailwind `@theme` key)

Because the alias example hardcodes a path (`{color.primitive.accent.500}`) and components reference stable semantic names, an inconsistent group tree means the generated CSS var names won't match what engineers wire into Tailwind `@theme` — causing churn even after a valid compile. Fix the top-level namespaces (one file or many is fine, as long as the group paths are these):

`color.primitive.*` / `color.semantic.*`, `space.*`, `size.*`, `radius.*`, `border.*`, `elevation.*`, `motion.duration.*` / `motion.easing.*`, `z.*`, `type.size.*` / `type.weight.*` / `type.family.*` / `type.leading.*`.

### The pipeline these tokens feed (one-directional, fixed)

1. Open Design returns **DTCG JSON** token files.
2. **Style Dictionary 5.x** compiles them into CSS custom properties under `:root { --color-…; --space-…; }` (and optionally a TS theme object — engineer-side, see above).
3. The app consumes **only** those CSS variables.
4. **Tailwind CSS 4** maps its theme via `@theme` referencing `var(--…)`, so the tokens remain the single source of truth while keeping Tailwind's developer experience.

**Implication for the designer:** do **not** hand-author CSS, Tailwind classes, or hex/px literals in component specs. **Every visual value you specify must exist as a named token** so it survives the Style-Dictionary compile. Component styling decisions must be expressible purely as token references.

### Token categories the app needs (minimum)

These tokens must also *encode the art direction from Section 3* — the closed vocabulary is what makes the generic-AI anti-patterns unexpressible.

| Category | `$type` | What it must cover (app-specific notes) |
|---|---|---|
| **Color — primitive** | `color` | A warm-neutral gray ramp; a single accent ramp (warm hue — see §3); the two semantic money hues. |
| **Color — semantic roles** | `color` | `surface`/background, `ink`/foreground, `border`, **focus-ring**; the brand `accent`; **money roles: `balance.positive` ("is owed"/creditor), `balance.negative` ("owes"/debtor), `balance.settled` (net-zero/resolved)**; status: `success` / `warning` / `error` / `info` (entry-validation rejections need a clear error treatment). All must meet the §3 contrast criteria. |
| **Disabled / soft-delete treatment** | `color` (+ a decoration flag) | A **first-class** semantic need: a muted/greyed foreground **and** a strikethrough decoration, because soft-deleted expenses are shown struck-through/greyed in history and audit. |
| **Toggle / chip states** | `color` | A **selected vs unselected** pair — default-all participant chips are the core entry interaction; also the ate?/drank? toggle states. |
| **Spacing** | `dimension` | One 4px-based scale (chip padding, form-row rhythm, list density). |
| **Typography** | `dimension` (size/leading), `fontFamily`, `fontWeight` | Family / size / weight / line-height scale, **plus a tabular-numerals treatment** for money columns so decimal points align; **plus the required distinctive display tier** (§3). |
| **Radius** | `dimension` | By role — chips (pill) vs cards vs inputs vs buttons; concrete values per §3. |
| **Elevation / shadow** | `shadow` (composite — see shape decision above) | A small ladder (0–3) with one light source — cards, modals/sheets, the active entry sheet. |
| **Border width** | `dimension` | — |
| **Z-index** | `number` | Layering for sheets, modals, toasts. |
| **Motion / duration & easing** | `duration` / `cubicBezier` | State changes vs sheet transitions; respect reduced-motion. |

---

## 5. Screen inventory

v1 information architecture: an **unauthenticated** zone (Login ⇄ Register) and an **authenticated** app shell with a persistent **active-trip context** (header shows trip name + currency; a Trip Switcher returns to the trip list). All trip data is scoped to the selected trip. Inside a trip, the nav cluster is bottom tabs on mobile / sidebar on desktop.

> **Phase note:** every screen below is a **Phase 5** surface (Phase 5 is the only UI phase). The requirement IDs and any "Phase N" tags in the rows mark the **backend phase that delivers the capability the screen consumes** — they do **not** mean the UI ships earlier. v1 auth is **register / login / logout only** (AUTH-01..04); email verification is configured to **"none"**, and password-reset is **not** a v1 flow (see Open Question on auth scope).

| # | Screen | Purpose | Key content | Requirement / capability (backend phase) |
|---|---|---|---|---|
| 1 | **Login** | The only entry besides Register; a 401 anywhere routes here | Email + password; invalid-credentials error; link to Register. **No forgot-password / email-verify affordance in v1** (out of scope — see Open Questions) | AUTH-02 (login, stay logged in via httpOnly JWT cookie; survives session restart) — backend P2 |
| 2 | **Register** | Create an account (email + password) | Email + password; link back to Login; on success → trip list. No email-verification step (verification = "none" in v1) | AUTH-01 (register with email + password) — backend P2 |
| 3 | **Logout** (action, not a full screen) | End session | Account-menu item / confirm; returns to Login | AUTH-03 (user can log out) — backend P2 |
| 4 | **Trip List ("My Trips")** | Landing after auth; doubles as Trip Switcher | Trip cards (name, currency code, maybe participant count / your net position); "Create trip" primary action; **empty/first-run state** | TRIP-04 (list trips, fully isolated) — backend P2; Phase 2 SC2 |
| 5 | **Create Trip** | Choose name + single currency | Name; ISO-4217 currency select (default EUR; minor-units data-driven); flows into Trip Setup | TRIP-01 (create trip, name + single currency, default EUR) — backend P2 |
| 6 | **Trip Setup — guided survey** | Configure participants + payer overlay + currency; **reused for reconfigure** | Add managed (login-less) persons and/or invite registered users; per-person **"settled by → [person / self]"**; group persons under their payer; reassurance that **past balances are frozen** on reconfigure | TRIP-02 (guided setup, backend P3), TRIP-03 (reconfigure without altering recorded expenses, backend P2), MEMBER-01..04 |
| 7 | **Members** (sub-screen of Trip Setup; possibly a standalone tab — see §10) | Add managed person OR invite/attach a registered user | Managed-person vs linked-user distinction; pending-invite state; email/link invite affordance; **any member can add/invite (not owner-gated)** | MEMBER-01/02 |
| 8 | **Balances — "Who owes whom"** (likely trip home) | The headline view | (a) Per-payer signed balance ("you are owed X" / "you owe X", Σ=0); (b) the **pairwise edge list** — one directed edge per transacting pair ("Толя owes Женя €100.00"); explicit **"all settled"** state; per-edge "Record payment" shortcut (see §10) | CALC-02 / HIST balances; Phase 5 SC (display server-computed results only) |
| 9 | **Guided Expense Entry** | The most complex screen — log a shared expense | Multi-step branching survey + multi-payer rows + all inline validations (see Section 6) | **EXP-02 is the Phase 5 requirement** (pre-selected toggle chips / per-individual participation). EXP-01/03/04, FOOD-01..04, PAY-01/02 are Phase 3 **API capabilities the form consumes**. Phase 5 SC1; Phase 3 SC1 |
| 10 | **Expense Detail / Breakdown** | "Show the math" — the trust view | Header (category, date, total, active/disabled); who **ate** / who **drank** / who **paid** (each payer's amount); food vs alcohol split (lines with mode/qty/unit price); **per-individual shares**; **roll-up to per-payer charge**; **per-payer balance** for this expense (Σ=0); a visible reconciliation line (shares Σ = total; payer balances Σ = 0 — see §8); actions: Edit, Soft-delete (reason), View receipt, View audit | HIST-02; Phase 5 SC2 |
| 11 | **History — chronological ledger** | Full audit-visible feed | Cursor-paginated list (infinite scroll, not numbered pages); rows grouped by **user-chosen calendar date** (day 1 / day 2); **disabled rows shown struck-through/greyed with deleter + reason**; settle-up rows visually distinct; empty state | HIST-01, AUDIT-01; Phase 5 SC2 |
| 12 | **Edit Expense** | Change any field of an existing expense | Reuses the entry form **prefilled, in "edit" mode**; can change participant set or total; possibly a required reason (see §10) | EXP-04 (backend P3); Phase 3 SC3 |
| 13 | **Soft-delete (Disable) flow** | Remove an expense from balances without destroying it | **Mandatory non-blank reason** dialog; actor auto-recorded; result is struck-through/greyed everywhere, contributes 0, **reversible** (Restore); no hard-delete anywhere | AUDIT-01/02; Phase 3 SC3 |
| 14 | **Audit trail** (tab/section on Expense Detail) | Tamper-evident per-expense history | Append-only entries: actor, timestamp, action (create/edit/disable/enable), before/after, reason; **no edit/delete affordances on audit rows**; v1 is a **basic** viewer | AUDIT-03 (backend P2) |
| 15 | **Reports — by category** | Trip retrospective | Category → total (+ share of trip); chart + table; active expenses only; empty state | RPT-01; Phase 5 SC3 |
| 16 | **Reports — by person/payer** | Spend per economic subject | Payer/person → total; **clarify "spend/charge" vs "paid"** (see §10); often same screen, two tabs | RPT-02; Phase 5 SC3 |
| 17 | **Settle-up entry** | Record "X paid Y amount Z" as a ledger entry | From-payer, to-payer, amount, (date); **pre-filled when launched from a Balances edge**; reduces the pair's balance; appears in History; **NOT real money movement**. **A settle-up is exactly ONE from-payer and ONE to-payer (a single directed transfer)** — it never has multiple payers/recipients, so by construction it can never trigger `AMBIGUOUS_MULTI_PAYER_NETTING`; do not design a multi-party settle-up form | SETTLE-01/02 (backend P3); Phase 3 SC4 |
| 18 | **Receipt view + attach** (on Expense Detail) | Optional receipt photo | States: no-receipt (default), uploading, attached-thumbnail, full view/lightbox, upload error; uploaded via a **separate** step after the expense exists; auth-gated URL; **no OCR** | RCPT-01/02 (depends on Phase 4) |
| 19 | **Cross-cutting states** (every data screen) | — | Loading skeletons, error+retry, empty, **forbidden/not-a-member (403)**, 401→login redirect; success toasts for create/edit/delete/settle | AUTH-04; see Section 7 |

---

## 6. The guided expense-entry flow (the most complex screen)

Lay this out as a **guided, conditionally-branching survey, not a flat wall of fields**. Later steps are revealed by earlier answers, mirroring the backend's decision tree. **The common case — everyone pre-selected, everyone ate, no alcohol, one payer covering the full total — must stay 1–2 taps.** The branching UI must never tax that path. Everything is submitted as **one composite POST** in a single atomic transaction; the server returns the freshly computed split + balances, which the form then displays. **The SPA does zero money math** — no client-side splitting, rounding, or summing; show server-confirmed running tallies, not client-computed ones.

### Step-by-step

**Step A — Category + date + total amount.**
- Category selector: Food/restaurant, Store/market, Excursion/rental — **design as an open/extensible list, not exactly three** hardcoded items.
- Date picker = the **user-chosen calendar date** (history groups by this stable date so all viewers agree across timezones), not a server timestamp.
- Total-amount money input: a decimal field formatted to the trip currency's minor units. **Do not hardcode "€" or "2 decimals"** — minor-units are data-driven per trip (EUR=2, but a trip could be 0-dp like JPY or 3-dp).
- **Only Category = Food unlocks the alcohol sub-flow.** Non-food categories skip the ate/drank distinction and the entire alcohol path — see the non-food mini-spec below.

**Non-food mini-spec (Store/market, Excursion/rental).** A non-food expense is a **plain equal split over the selected participants** (CC-39), but it **still has a participation step**: keep the same **default-all participant chips**, reduced to a single **in/out toggle per person** (no ate/drank layer, no alcohol step). The same empty-set rejection applies — deselecting **everyone** on a positive non-food total is still rejected (`NO_PARTICIPANTS` / `FOOD_REQUIRES_EATER`, CC-34/CC-72). The **payer step is identical** to the food path. Do not model non-food as "no participation step."

**Step B — Participants (default-all toggle chips).**
- Every trip participant is a toggle **chip, ALL pre-selected ON**. The user deselects no-shows. Selection is **per-individual** (one chip per person) — there is **no "Couple" control here**; the payer overlay is a trip-setup concern.
- A deselected person is excluded entirely → 0 share. The roster scales to 4/6/7/8/9 people — never hardcode 6.
- Make "who is in this expense at all" **visually distinct** from the later "ate / drank" refinement.

**Step C — Per-individual "ate?" (Food only).**
- Each selected participant carries an **ate?** boolean, defaulting ON (the common case is everyone at the table ate).

**Step D — "Alcohol on this bill?" y/n toggle (Food only — the branch gate).**
- **NO (default):** food = total, split over eaters; no drinker UI, no alcohol lines.
- **YES:** reveals the drinker selection (Step E) and the alcohol lines (Step F).

**Step E — Per-individual "drank?" (only when alcohol = yes).**
- **drank?** is an **independent** boolean from ate?. The two sets are orthogonal: a person may eat-only, drink-only, both, or **neither** (present, consumed nothing → 0 share, counts toward neither denominator). Design these as clearly distinct selection layers, **not** one "participated" checkmark.

**Step F — Alcohol lines (one or more; only when alcohol = yes).**
- A **repeater** (add-line / remove-line). The backend aggregates all lines into one component before splitting.
- Each line has a **by-volume / by-item** method toggle:
  - **By-volume:** `unit_price` per L (or per 0.5L carafe) × **qty in litres (a Decimal, e.g. 1.5)**.
  - **By-item:** `unit_price` × **count (a non-negative whole number** — the UI must enforce integer count; no fractional bottles).
- **Every alcohol-line field, in BOTH modes, must be constrained to `>= 0` at the field level** — there is no negative spinner and no minus key for `unit_price` or for qty (litres) on by-volume, nor for `unit_price` or count on by-item; and by-item count is an **integer stepper** (whole numbers only). This is the full `ALCOHOL_LINE_INVALID` guard — the engine rejects a negative unit price OR negative qty on either mode, and a non-whole by-item count. A server rejection still maps back to the **specific offending line**.
- The same resolved amount entered either way must produce identical output — entry mode is a pure UI affordance.
- **Show two server-confirmable running tallies as trust anchors:** the **alcohol component** and the derived **food component**, so the user sees **food + alcohol = total**. (The per-line product is computed server-side, rounded once — the client does not compute it.)

**Step G — Payers (1..N rows).**
- A repeater of payer rows; each = one payer (chosen from trip participants) + an amount. **Default to a single row** = one payer covering the full total.
- **Σ(payments) must equal the total exactly.** Show a **live "paid so far vs total / remaining / over by" indicator** as the second trust anchor.
- The **same payer may appear in two rows** (two card taps) — the backend aggregates duplicate lines, so the UI need not block duplicates. A payer **need not be a participant** (someone can pay without eating — a pure creditor).
- **Proactive multi-payer-multi-debtor warning (structural, not amount-based).** The ambiguous-netting rejection (below) fires **only** when this one expense resolves to **≥2 net-creditor payer nodes AND ≥2 net-debtor payer nodes**. The SPA can't compute the net amounts (no client money math), but it **can** detect the *structural shape* — how many distinct payer nodes are paying vs. how many distinct debtor nodes there are — well enough to surface a **proactive inline warning on this payer step** before submit. Single-payer (any number of debtors) and single-debtor (any number of payers) are always unique and accepted, so most multi-payer cases are fine; the warning should not nag those. The server rejection is the hard backstop.

**Step H — Confirm / submit → result.**
- Single submit with a consolidated error surface that maps each backend error code to the relevant step. On success, show the server-computed breakdown + updated balances (or route to Expense Detail / Balances; both refetch).

### Inline validations & rejection states (each keyed to a stable backend error code)

Pre-validate client-side where possible (to avoid round-trips), and **always preserve the user's input on a server rejection.** Render each error against the step it belongs to — not as one generic toast.

| Error code | Trigger | Where to surface | CC ref |
|---|---|---|---|
| `NEGATIVE_TOTAL` | Total < 0 | Total field (prevent negative input; **no refund/minus control in v1** — note: this rejection is pinned-pending-confirmation, see §10) | CC-46 |
| `PAYMENTS_SUM_MISMATCH` | Σ(payments) ≠ total — **under** (e.g. 90 on 100), **over** (120 on 100, surplus not clamped), or **empty** payments on a positive total | Payer step; drive the live "assigned vs total / remaining / over by" indicator | CC-17 / CC-51 / CC-52 |
| `PAYMENT_AMOUNT_NOT_POSITIVE` | Any payer row ≤ 0 (even if rows still sum to total, e.g. 120 + −20) | Payer step (block negative entry; strip/reject a 0 row) | CC-53 |
| `ALCOHOL_REQUIRES_DRINKER` | Resolved alcohol component > 0 but **no drinker** selected | Drinker sub-step, **not** the amount field (a line that resolves to 0 is benign — don't false-error) | CC-09 / CC-49 |
| `ALCOHOL_EXCEEDS_TOTAL` | Resolved alcohol > total (food would go negative). **alcohol == total is allowed** (food=0, alcohol-only bill); total+1 is the first rejected value | Alcohol lines / total (show the derived food component live) | CC-11 / CC-10 |
| `ALCOHOL_LINE_INVALID` | Negative unit price/qty (either mode), or a non-whole by-item count | Make impossible to enter (no negatives in either mode; integer stepper for count); a server rejection maps to the offending line | CR-03 / WR-02 |
| `NO_PARTICIPANTS` | Positive total but zero participation rows at all | Participant/ate step | CC-34 |
| `FOOD_REQUIRES_EATER` | Rows exist but every one is ate=false while food > 0 | Participant/ate step | CC-72 |
| `AMBIGUOUS_MULTI_PAYER_NETTING` | A single expense resolving to **≥2 net creditors AND ≥2 net debtors** | Proactive inline warning on the payer step **plus** a **submit-time blocking error** backstop — see below | CR-01 / CC-50 |

**Accepted (not errors), design accordingly:**
- A **€0.00 "comped" expense is VALID** (free walking tour, comped dish) — a normal active row with all-zero shares and a 0 payment. Do **not** force a payer row when total is 0, do **not** gray it out, do **not** show an "invalid" badge (CC-55).
- `food == 0` is OK and comes in two valid shapes: an alcohol-only bill over an **empty** eater set (drinkers only, CC-40), **and** an alcohol-only bill over a **non-empty** eater set (CC-10 / CC-46b) — in the latter, eaters who did not drink correctly resolve to **0** and must render as a **calm zero** (present, owes nothing), visually distinct from a deselected/excluded participant and never as an error.

**The one a normal user can stumble into — `AMBIGUOUS_MULTI_PAYER_NETTING`.** The rule is precise: it fires **iff this one expense's per-payer balance has ≥2 net creditors AND ≥2 net debtors**. Because `per_payer_balance = paid − rolled-up-charge`, the SPA cannot compute the exact net amounts (no client money math) but **can** know the structural shape and should warn proactively on the payer step (Step G). **Single-payer (any number of debtors) and single-debtor (any number of payers) are always unique and accepted** — this ambiguous shape is only reachable from a multi-payer split where the payments don't net to a single creditor/debtor, and is **uncommon in practice**. Treat it as a **clear, recoverable blocking error, not a primary flow**: v1 **rejects** it rather than inventing an obligation between payers who never directly transacted, explains *"this combination of payers and shares can't be split unambiguously,"* and **routes the user back to the payer step** with a concrete remedy (the exact remedy copy is an open question — see §10). Do not build heavy recovery UI for this edge case, and do not under-weight the far more common single-creditor / single-debtor multi-payer happy paths.

### Submission model

One composite payload (category + date + total + participations[ate/drank] + alcohol_lines[mode/price/qty] + payments[payer/amount]), validated and persisted atomically — no partial saves. Because the SPA can't compute the split locally, design the submit as **submit → pending (disable the button, show progress) → success (render server-computed breakdown, refetch balances + history) → failure (restore the form with all entered values intact, surface the keyed error)**. Avoid an optimistic fake row showing amounts — the amounts aren't known until the server responds; if a placeholder is shown at all, it must read as "pending" and be replaced or rolled back. (Idempotency-key handling on double-tap is an open backend question — see §10.)

---

## 7. States to design

Draw **five clearly distinguishable** treatments for every data-backed screen and never let them collapse into one another: **(1) Loading**, **(2) Empty/first-run**, **(3) Normal/data**, **(4) the positive "all settled" result**, **(5) Error**.

| Screen | State | Grounded behavior (CC ref) |
|---|---|---|
| **Trip List** | Empty / first-run | Zero trips → inviting CTA to create the first trip, a one-line explainer of what a trip/"epoch" is; **no empty tables, no zeros, not an error**. Distinct from loading and error. |
| **History** | Empty | Trip with no expenses → "No expenses yet — add the first one" + add CTA; **not** a struck row, **not** an error. |
| **Balances** | All-zero on first open | Empty edges + all-zero per-payer balances → show "all settled / nobody owes anyone", not a blank or spinner (INV-4). |
| **Balances** | **"All settled" with expenses present** | `net_balances()` returns `[]` even though expenses exist (self-expenses, fully-even splits, or two legs that cancel). **CRITICAL: a pair that nets to 0 emits NO edge — render its absence, never "€0.00 owed" and never two opposing edges.** This is a *celebrated* good state, not an error (CC-02, CC-30). |
| **Balances** | Normal | One row per surviving pair, "X owes Y €Z.ZZ", amount always > 0, sorted by (debtor, creditor). A pure creditor has only incoming edges (CC-65). A partially-netted pair shows ONE residual edge with the larger original debtor still the debtor (CC-66). Edges are between **payer nodes** ("Женя"), not individuals ("Галя"). |
| **Any expense** | **€0.00 accepted** (special display) | A legitimate active row showing €0.00, all-zero breakdown, contributes 0 edges. Must be visually different from a soft-deleted row and from a rejected entry (CC-55). |
| **History / Detail** | **Soft-deleted (disabled)** | Struck-through/greyed, **still fully visible**, shows deleter (actor) + required reason, contributes exactly 0 to balances (INV-8), breakdown still openable, **reversible**. A normal lifecycle state, not an error. Offer **Restore** (not "delete") on a disabled row (CC-25, CC-71). |
| **Delete flow** | Reason-required confirm | Mandatory non-blank reason; communicate that delete is **soft and reversible**; blank reason blocked client- and server-side (CC-36). |
| **Settle-up** | History + balances effect | A distinct row type (a transfer, not a shared cost — has from/to/amount, no participation/food/alcohol breakdown). **A settle-up nets against the pair exactly like any other ledger leg:** it can **partially reduce** the pair (one residual edge remains, the larger original debtor stays the debtor — CC-66) or **fully cancel** the pair (edge disappears, the pair joins the "all settled" set — CC-02/CC-30 display rule). History shows it as the distinct transfer row regardless. Note: **no real money moves** (SETTLE-01/02). |
| **Overlay reconfigure** | Mixed-regime explainer | After a mid-trip overlay change, balances reflect a **mix** of overlay regimes — old expenses keep their snapshot. Surface a small note: *"Changing this affects future expenses only; past expenses keep their original payer setup."* Not a bug (CC-23). |
| **Expense Detail** | Edge-aware breakdown | Render: a participant who neither ate nor drank → €0.00 (present, owes nothing, CC-49b); a drinker who didn't eat → owes only alcohol (CC-13); an eater who didn't drink on an alcohol-only / food=0 bill → calm €0.00, not an error (CC-10/CC-46b); a non-participating payer → pure creditor, €0 share but credited their payment (CC-18); a payer node = the **sum** of its members' shares, where two cents can stack (CC-24/CC-56); a `settled_by` payer that materializes purely via a dependent's rolled-up share (CC-57). |
| **All data screens** | Loading | Skeleton/spinner; **History also needs a "loading more" tail** (cursor pagination); Balances recompute on every read, so expect a brief compute/fetch each time. Never confuse loading with empty or "all settled". |
| **All data screens** | Error | (1) network/5xx → retryable panel; (2) 401 → session-expired / login redirect (cookie auto-refresh on 401; if refresh fails, log out); (3) **403 not-a-member → "you don't have access to this trip"**; (4) 404 not-found/deleted-from-under-you; (5) 400 domain validation → field-level/inline messages keyed to the stable error code. Error ≠ empty ≠ loading. |
| **Mutations** | Pending / optimistic | Expense POST, disable, settle-up: show "saving…", then render server-computed results; on failure restore input. No optimistic amount math. |

---

## 8. Money & data display rules

These rules are **load-bearing** — they are how the product earns trust. Build the number displays around them.

- **Every money value on the wire is a decimal STRING** (e.g. `'52.50'`, `'33.33'`, `'0.01'`, `'250.00'` — *EUR illustrations only, not a format mask*), never a number. **Never** show a raw numeric field, never imply addition/subtraction, never round in the client.
- **Display formatting is the only client transformation allowed:** `Intl.NumberFormat(locale, { style: 'currency', currency: tripCurrency })`. The reconstructed sum of share-strings equals the total **by construction** — but that is a server guarantee, never something the client recomputes.
- **One currency per trip**, stored on the Trip as an ISO-4217 code + its minor-units exponent. **No amount, share, edge, or row carries its own currency.** Source the currency once from a trip context and apply it everywhere. **Do not hardcode "€" or a two-decimal `.00` mask** — minor-units are data-driven (EUR=2, but JPY=0, a 3-dp currency=3). The tabular-numerals token and column alignment must accommodate a **variable** minor-unit count (0/2/3): align on the decimal separator where present, on the last digit where absent (cross-ref Open Question #12 on locale/symbol position). v1 ships EUR only, but the token/format layer must stay scale-agnostic.
- **No client money math, no client re-rounding** — ever. Do not sum shares to "verify" a total, do not compute a payer's net from rows, do not derive food = total − alcohol, do not do percentage math on money. If a screen needs a derived figure (a report subtotal), it must arrive **as its own server-computed string**. Report bars/donuts may use a ratio for **pixel width only**, never to recompute a displayed amount.

### The exact "who owes whom" Edge data the UI renders

The Balances view renders a list of **Edge** objects. The engine's `Edge` carries `debtor_payer_id`, `creditor_payer_id`, and `amount_minor` as an **integer in minor units**; the **API (Phase 3 DRF boundary) serializes `amount_minor` to a decimal money string** (CC-38), which is what the UI renders. Honor these rules verbatim:

1. **Antisymmetric, one-per-pair** — at most ONE edge per unordered payer pair; **never** two opposing edges for the same pair.
2. **Positive amount only** — every emitted edge has amount > 0; a pair that nets to zero emits **NO edge** (so "settled" pairs simply do not appear → design the explicit "all settled" state).
3. **Fixed direction** — amount always flows debtor → creditor; the larger original debtor stays the debtor after netting (CC-66).
4. **Deterministic order** — edges arrive sorted by (debtor_id, creditor_id); list order is stable across reloads.
5. **Pairwise-from-ledger — never invent an edge between non-transacting payers (CC-50).** In a chained-debt case (B owes A €50; C owes B €50; A and C never co-spent), the UI shows **two** edges — "B owes A €50" AND "C owes B €50" — and **no A↔C edge**, even though naive netting would collapse it to "C owes A €50". A payer like B can be a debtor on one edge and a creditor on another simultaneously. **Do NOT add a "simplify debts / minimize transfers" affordance** (see §9).
6. Edges are between **payer nodes** (economic subjects = distinct `settled_by` targets), not individuals.

### The exact per-expense breakdown the UI renders

The "show the math" view (Expense Detail) is backed by **ExpenseBreakdown**, three parallel `id → amount-string` layers (each sorted by id):

1. **`per_individual`** — each **participant's** own share (Σ == expense total — INV-1).
2. **`per_payer_charge`** — each **payer node's** rolled-up charge (sum of its dependents' shares; e.g. Женя node = his share + Галя's share).
3. **`per_payer_balance`** — each payer's signed balance for this expense = paid − charge (**positive = is owed, negative = owes, Σ == 0** — INV-4).

**Surface the conservation facts as visible trust anchors.** Because the product's headline promise is provable correctness, the breakdown screen should **visibly reconcile**: *per-individual shares sum to the displayed total*, and *per-payer balances net to zero* — shown as **server-provided strings** (no client summing). This makes INV-1 / INV-4 legible and reinforces the "boring in the best way" trust dimension.

Plus the input facts to surface: per-person **ate?/drank?** as **independent** booleans (design four states — neither / ate-only / drank-only / both — not one "participated" check); the food vs alcohol split (alcohol lines listed with mode/qty/unit price; food = total − alcohol, server-computed); and **payments aggregated per payer** (the same payer's two card-tap rows show as one "paid" figure, CC-63).

> **Identity caution:** `per_individual` keys are **PERSON** ids; `per_payer_charge`/`per_payer_balance` keys are **PAYER-NODE** ids. They share the integer id space but mean different things — distinguish them visually, and label payer nodes as economic subjects (e.g. "Женя (+Галя)" — exact label convention is an open question, §10).

---

## 9. Scope guardrails — do NOT design

Do not produce UI for any of the following. Several are *anti-features* — shipping them would ship a different product than the one specified.

- **Global debt-simplification / "minimize transfers" / "simplified settlement."** v1 shows ONLY pairwise net edges. The simplify path is a v2 stub that raises `NotImplementedError`. **No simplify view, no toggle, no button** — it would invent edges between non-transacting payers (the CC-50 anti-feature).
- **The multi-payer-multi-debtor case is REJECTED in v1, not auto-resolved.** Do not design a "we'll figure it out for you" auto-decomposition. The current v1 behavior is the explicit `AMBIGUOUS_MULTI_PAYER_NETTING` rejection (Section 6) with a guide-the-user-to-a-resolvable-shape message. True multi/multi netting is deferred to v2.
- **One root cause links the two bullets above:** the **same CC-50 prohibition — never invent an obligation between payers who did not directly transact — is what both bans global simplify (across the whole ledger) AND rejects the in-expense multi-creditor/multi-debtor case (the same rule applied inside one expense).** Treat them as one principle so neither half is quietly re-introduced.
- **Multi-currency / FX.** One trip = one currency (default EUR). No per-expense currency picker, no FX-rate UI, no conversion display.
- **OCR / receipt auto-parsing / scan-to-fill / line-item extraction.** A receipt photo is an **attachment only** (view/attach).
- **In-app money movement / real transfers ("Pay now", Venmo/PayPal-style).** Settlement is a **recorded ledger claim** that a transfer happened outside the app — nothing more. (And a settle-up is always single-from → single-to; no multi-party settlement form — §5 row 17.)
- **Telegram-bot screens and native-mobile-specific screens / navigation / platform chrome.**
- **Generic "shares / percentages / weights" split UI** — explicitly an anti-feature. The model is per-individual participation + the payer overlay.
- **Recurring expenses; comments/chat/reactions on expenses; push-notification management.**
- **No trip-wide / global activity feed in v1.** Only the **per-expense** append-only audit trail (AUDIT-03) is exposed. Do not build a global activity log — that would exceed AUDIT-03's per-expense contract.
- **CSV / PDF export; rich per-field audit-diff visualization or advanced filters** — a **basic** chronological audit/history viewer (actor, action, reason, timestamp) is in scope; the rich diff/export is v1.x / v2. Do not over-build the audit screen.
- **Forgot-password / password-reset / email-verification screens.** v1 auth is **register / login / logout only**; email verification is configured to "none." Do not produce these screens (their status is an Open Question, §10 — they are not soft requirements).
- **Any UI that displays, copies, or manages a raw token / API key.** Auth uses an httpOnly cookie JWT (not reachable by JS, never in localStorage). Auth screens are simple login / logout / register — **no "paste your token" surfaces, and no "remember me" token store** (the cookie handles persistence).

---

## 10. Open questions to confirm

Each is a genuine TBD the team must resolve; resolving them changes concrete design decisions.

1. **Token output format — the standing Phase-5 BLOCKER.** Confirm Open Design will deliver **W3C DTCG JSON** (`$value`/`$type`/`$description`, `{group.token}` aliases), **and** the specifics that decide whether it compiles on first try: (a) **which DTCG draft** — target the 2024+ draft with **object-form `dimension` `{value, unit}`**, or explicitly "whatever Style Dictionary 5.4.x + the Tokens Studio plugin round-trips," and confirm the designer's export **tool + version**; (b) the **`$type` per category** mapping in Section 4; (c) the **composite-token shape** decision (shadow/motion/typography) in Section 4. *Why it matters:* the Style-Dictionary → CSS-variables → Tailwind `@theme` pipeline — and thus the concrete token names every screen references — cannot be finalized until this is agreed. Everything else can proceed in parallel; this cannot.
2. **Theming scope — light only, or light + dark (+ high-contrast)?** **Resolve this BEFORE token authoring** — it is structural, not cosmetic: dark mode in the DTCG → Style Dictionary → Tailwind pipeline needs either a `$modes`/theme dimension or parallel semantic token sets, which changes the file/group structure authored up front. No source mandates dark mode, so **light-only is the recommended v1 default**. Regardless: author **semantic** tokens mode-agnostically (components reference `color.surface`, never a primitive) so a dark ramp can be added later as a second mode without restructuring; and if dark is even possibly v1.x, the dark elevation strategy must be surface-tint/contrast steps, not glow (§3).
3. **`AMBIGUOUS_MULTI_PAYER_NETTING` recovery copy.** The engine hard-rejects ≥2-creditor-AND-≥2-debtor expenses, but no prescribed user remedy exists. Confirm the guidance — split into separate expenses? force a single payer? a guided "who actually paid whom" helper? *Why it matters:* the rejection message must point somewhere actionable rather than dead-ending the user.
4. **Settle-up entry UX and its data shape.** Confirm the input shape (pick debtor/creditor/amount; pre-filled from a Balances edge?) and how a settle-up row is visually distinguished from an expense, given no real money moves. A settle-up is always **single from-payer → single to-payer** (never multi-party — §5 row 17). Also confirm the **API shape** (reuses the expense shape with no participation, or a separate "transfer" shape — a Phase-3 decision still TBD), and whether v1 surfaces a settle-up *entry* flow at all vs only its history representation. *Why it matters:* the History row treatment and the entry affordance both depend on it.
5. **Date handling.** Confirm the entry date control's default (today vs last-used) and that History groups/labels by the **user-chosen calendar date** (day 1 / day 2), not server insertion time. *Why it matters:* the grouping UI must be designed against the right field so all viewers agree across timezones.
6. **Default trip-home tab — Balances or History?** Both are plausible "home" (Balances = the headline answer; History = the entry-friendly feed). *Why it matters:* sets the primary tab and the post-login landing inside a trip.
7. **Member-management placement.** Embedded in the Trip Setup survey only, or also a standalone "Members" tab? Any member can invite/attach (not owner-gated). *Why it matters:* affects prominence and IA.
8. **Auth scope beyond register/login/logout.** v1 auth is register/login/logout only; email verification is "none" and password-reset is not a v1 flow. Confirm whether **password-reset** and/or **email-verification** are wanted in v1.x and, if so, where they live — so the designer does not pre-build unscoped auth screens now. *Why it matters:* keeps Login/Register minimal in v1 while flagging the forward path.
9. **Does an EDIT require a reason like a delete does?** Edit is modeled as supersede + audit entry, but the required-reason rule is stated only for soft-delete. *Why it matters:* determines whether the edit form must collect a reason field. **Related: edit-as-supersede presentation** — should History render an edit as a struck-through old row + a new row, or a single row with revision history?
10. **Re-disable semantics.** Does a second "disable" on an already-disabled expense **reject** ("already disabled") or append a benign no-op audit entry? *Why it matters:* decides whether a disabled row ever shows a delete control (recommendation: show "Restore", not "Delete") and whether the audit viewer can show duplicate disable rows.
11. **Restore / un-delete UX.** The engine fully supports reversible un-delete, but no screen specifies the affordance. Confirm whether v1 exposes Restore in the UI and whether restore also requires a reason/actor like disable. *Why it matters:* completes the soft-delete lifecycle on the History/Detail screens.
12. **Currency formatting / locale.** The first trip is Greek, EUR. Confirm display locale/format (e.g. `250,00 €` EU style vs `€250.00`) and symbol position. *Why it matters:* drives the money-column typography token and alignment spec — though the token/format layer must remain scale-agnostic regardless (0-dp and 3-dp currencies exist; minor-units are data-driven, never a fixed mask).
13. **Currency lock after creation.** Confirm currency is locked once a trip exists (single-currency-per-trip). *Why it matters:* if editable, Create Trip / Trip Settings need an edit affordance and a "this changes historical money" warning.
14. **Receipt timing.** Is the photo attached as a step **within** the entry flow (after the composite POST returns an expense id) or only afterward from Expense Detail? The receipts endpoint is intentionally separate/multipart. Also confirm whether Phase-5 mockups should include the attach/view affordance now (attachment-only, no OCR) or treat it as a later additive layer. *Why it matters:* affects the entry submit sequence and the Expense-Detail layout (depends on Phase 4).
15. **Reports labeling — "spend" vs "paid".** For RPT-02 by person/payer, does the summary report a payer's **rolled-up charge** (what they/their dependents consumed) or what they **paid** (aggregated payments)? These differ. *Why it matters:* the report header label and the underlying API field.
16. **Display names for ids.** Edges and breakdown layers key on integer ids. Confirm the API enriches them with person/payer **display names** (and a way to label couple/family nodes, e.g. "Женя (+Галя)") and whether avatars/initials are available. *Why it matters:* the Balances and Breakdown views need human-readable, distinguishable labels.
17. **Categories — fixed three or data-driven list?** Categories are "extensible." Confirm whether v1 entry shows a fixed three-item selector or a data-driven list, and whether only "Food" (vs a per-category flag) triggers the alcohol sub-flow so future categories can opt in. *Why it matters:* the Category control and the branch gate in entry.
18. **By-volume unit affordance.** The spec mentions both "per L" and "per 0.5L carafe." The engine only sees `unit_price × qty(Decimal)`, so the UI owns this. Confirm whether by-volume exposes a unit selector (L vs 0.5L) or expects qty in the priced unit. *Why it matters:* the by-volume input layout.
19. **Multiple alcohol lines in v1.** The engine supports N aggregated lines. Confirm whether v1 entry exposes the full add/remove-line repeater or simplifies to a single line for first release. *Why it matters:* the alcohol step's complexity.
20. **By-volume rounding mode.** Pinned to `ROUND_HALF_UP` but listed as a decision to confirm. *Why it matters:* before any by-volume input UX implies a particular rounding to the user.
21. **Negative-total handling.** v1 rejects a negative total (`NEGATIVE_TOTAL`, CC-46), but this is **pinned-pending-confirmation** alongside the zero-total and rounding-mode decisions. Confirm that v1 has **no refund / no minus control** (signed refunds are v2). *Why it matters:* whether the total field ever permits a negative and whether a "refund" affordance is precluded.
22. **Idempotency on submit.** Confirm whether the UI generates/sends an idempotency key so a double-tap can't create a duplicate expense. *Why it matters:* the submit-button state machine and the pending/rollback policy.
23. **Brand inputs.** Is there an existing logo / product name styling to honor, or is the designer free to originate the identity? (No brand assets exist in the repo.) *Why it matters:* sets the starting point for the accent hue, the required display face, and the empty-state illustration style in Section 3.
24. **Trip-level audit/activity feed.** Confirmed out of scope for v1 (per-expense audit only — §9). Logged here only to record the decision: do **not** build a trip-wide activity log; the v1 viewer is per-expense and "basic."