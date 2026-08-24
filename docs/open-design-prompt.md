# Open Design — Prompt (Trip Budget Planner)

> Paste this into the AI design tool. It is a focused lead-in; the full spec lives in `open-design-brief.md` (use that for exhaustive detail). Where this prompt and the brief agree, follow either; where the brief adds detail, defer to the brief.

---

## Your task

Design a **mobile-responsive web app** (a React single-page app), **mobile-first**, scaling up cleanly to tablet/desktop. Deliver two things:

1. A **design-token system as W3C DTCG JSON** — `color`, `space`, `size`, `radius`, `border`, `elevation/shadow`, `type` (family/size/weight/line-height), `motion` (duration/easing). Use a **primitive → semantic** layering with `$value` / `$type` / `$description` on every token and references as aliases (e.g. `{color.primitive.accent.500}`). **Light theme only** for v1.
2. **High-fidelity mockups** of the screens listed below, in all the states noted.

**The single hard success criterion:** this must **not** look like generic AI-generated UI. The "Art direction" section below — especially its DON'T list — is binding, not advisory.

---

## The product (context you must respect)

**Trip Budget Planner** answers one question for a group on a trip: **"who owes whom, and how much."** A group sets up a trip (participants, who pays for whom, one currency), then logs shared expenses (restaurant bills, store/market runs, excursions). For each expense the app splits the cost across **only the people who took part**, handles a **separate alcohol split** (drinkers ≠ eaters), supports **multiple payers** on one bill, rolls each person's share up to their **responsible payer**, and shows the netted **who-owes-whom**.

It is a **money/ledger product**: numbers must read as **exact and trustworthy**. The competitive bar we beat: *"Splitwise took 15 minutes to log a 4-person lunch."* The common case (everyone present, everyone ate, one person paid) must be **1–2 taps**.

**Use this real sample data in mockups** so screens feel real — a 6-person Greek-island trip, three couples where **one spouse settles for the pair** (this is a configurable "payer overlay", NOT a hardcoded "couple" concept):

| Person | Settles via (payer node) |
|---|---|
| Женя | self (payer) |
| Галя | Женя |
| Толя | self (payer) |
| Вика | Толя |
| Тимофей | self (payer) |
| Юля | Тимофей |

Balances roll up to the **three payers** (Женя / Толя / Тимофей), not all six people. Currency **EUR**.

---

## Art direction (the most important section — read it twice)

**Intended feel:** a crafted, premium financial instrument **with travel warmth** — confident, calm, exact. Never cute, never generic. Two references, each load-bearing:

- **Apple (HIG spirit) governs the ledger** — clarity, restraint, deference to content (the numbers and the answer lead, chrome recedes), a precise typographic hierarchy, physically-plausible depth with **one consistent light source**. When in doubt, remove an element rather than style it.
- **Aviasales governs everything around the ledger** — one bold, ownable accent; warmth and a little character in the *non-financial* surfaces (empty states, onboarding, the entry flow); quick, purposeful micro-interactions. Personality, but grown-up.

**Concrete, binding constraints:**

- **Accent — exactly ONE, and its hue is a constraint:** warm — **amber / coral / sunset-orange, or a deep confident green/teal.** It **must NOT** sit in the blue–violet–indigo "AI-default" band (~220–280°), and must NOT be a timid pastel. Use it decisively for primary actions, active states, brand moments — never spread across everything.
- **Palette:** a **warm-neutral** gray ramp (not blue-gray "slate") + near-black ink + off-white surface carries ~90% of the UI.
- **Type:** a real modular scale (~1.2–1.25 ratio: Display / Title / Heading / Body / Caption / Micro). A **distinct display face is required** — a system sans at a bigger size on every level *is* the generic look. **All money uses tabular/lining numerals** (`tabular-nums lining-nums`) so digits align in columns; currency symbol and minor units are visually subordinate to the magnitude.
- **Spacing:** one disciplined **4px-based scale** (4/8/12/16/24/32/48/64). No one-off `13px`. The balance answer and per-person rows get generous breathing room; the history list may be denser.
- **Radius:** small, **by role** — cards/inputs ~**8–10px** (calm, document-like); **full pill ONLY on the participant toggle chips.** Do **not** pill-ify buttons/cards/inputs.
- **Depth:** a small elevation ladder with **one light source**; soft, low-opacity shadows. **No glassmorphism, no glow, no neon edges, no frosted-blur-as-default.**
- **Icons:** a **single coherent set** (Lucide / Phosphor / SF-Symbols-style) at one stroke weight; pair with labels for money-affecting actions. **No emoji as icons**, no mixed families.
- **Money (trust dimension, overrides aesthetic preference):** amounts **right-aligned** and tabular; debtor → creditor direction **explicit** ("Толя owes Женя **€100.00**"), reinforced by an arrow/layout, never by color alone; status (owe vs owed) **colorblind-safe** (sign + label + direction, not red/green alone); settled/zero reads calm and resolved, not as an error. Money never sits in a gradient/glow and **never animates at rest**.
- **Motion:** functional, 120–220ms, ease-out in / ease-in out; spring only for a physical action (a sheet sliding up). Respect `prefers-reduced-motion`.
- **Illustration / empty states** (where warmth lives): pick **one** style — warm flat spot illustration, single line weight, drawn from **accent + 2 neutrals only**, original (not stock). Confine it to non-financial surfaces.

**DON'T — the binding blocklist of generic-AI tells (avoid every one):**

| Avoid | |
|---|---|
| Purple/violet/indigo "AI" gradient backgrounds **or accent** | Glassmorphism / frosted blur everywhere |
| The default SaaS hero (centered headline + gradient blob + two pill buttons) | "Bento grid" cliché with no real hierarchy |
| Emoji-as-icons; mismatched icon families | Over-rounding everything; pill-ifying every control |
| A single undifferentiated system sans at every size | Generic font dropped on a gradient (Inter-on-purple) |
| Lifeless stock 3D blobs / generic illustration | Arbitrary one-off spacing values |
| Fake depth (shadows disagreeing on light direction) | Money inside gradients/glows; status by red/green alone |

---

## Screens to design

Information architecture: an **unauthenticated** zone (Login ⇄ Register) and an **authenticated** app with a persistent active-trip context (header shows trip name + currency; a switcher returns to the trip list). Inside a trip: bottom tabs on mobile / sidebar on desktop. **Balances is the trip home.**

1. **Login / Register** — email + password, minimal and confident. Invalid-credentials inline error. *(No forgot-password / email-verify in v1.)*
2. **Trip list ("My Trips")** — trip cards (name, currency, your net position). Primary "Create trip" action. **Empty/first-run state** with an inviting CTA + one-line explainer (not an empty table, not an error).
3. **Create trip + guided setup** — name; currency select (default EUR); then a guided survey to add people (managed person or invited user), set each person's **"settled by → [person / self]"**, and group people under their payer. Reassure that reconfiguring later affects **future** expenses only.
4. **Balances — "Who owes whom"** (the headline view / home):
   - per-payer signed position ("you are owed €X" / "you owe €X"; the set sums to zero),
   - the **pairwise edge list** — one directed row per transacting pair ("Толя owes Женя €100.00"), each with a "Record payment" shortcut,
   - an explicit, **celebrated "all settled"** state (when nobody owes anyone — render the *absence* of debt, never "€0.00 owed").
5. **Guided expense entry** — the hero flow (detailed below). Make the common path feel 1–2 taps.
6. **Expense detail / "show the math"** (the trust view) — category, date, total, active/disabled; who **ate** / who **drank** / who **paid** (each payer's amount); food vs alcohol split; **per-person shares**; **roll-up to per-payer charge**; a visible reconciliation ("shares sum to total"; "payer balances net to zero"). Actions: Edit, Delete (with reason), View receipt, View audit.
7. **History — chronological ledger** — cursor-paginated feed (infinite scroll), grouped by the **user-chosen date** (day 1 / day 2). **Soft-deleted rows shown struck-through/greyed**, still visible, with who deleted + reason, and a **Restore** action. **Settle-up rows visually distinct** (a transfer, not a shared cost). Empty state.
8. **Reports** — by **category** (category → total, chart + table) and by **person/payer** (per-payer total). Two tabs, one screen. Empty states.
9. **Settle-up entry** — "X paid Y, amount Z" recorded as a ledger entry (a claim that money moved **outside** the app — no real payment). Always **single from-payer → single to-payer**. Pre-filled when launched from a Balances edge. Show as the distinct transfer row in history.
10. **Receipt view/attach** (on expense detail) — states: no-receipt, uploading, attached thumbnail, full/lightbox view, upload error. Attachment only — **no OCR / no scan-to-fill.**

**Cross-cutting states for every data screen:** loading skeleton; empty; error (retryable network/5xx; session-expired → login; **403 "you don't have access to this trip"**); success toasts on create/edit/delete/settle. Keep **loading ≠ empty ≠ "all settled" ≠ error** clearly distinct.

---

## The guided expense-entry flow (design this as a branching survey, not a wall of fields)

Later steps are revealed by earlier answers. Submitted as one action; the server computes and returns the split (the UI shows server-confirmed running tallies — **the client does no money math**).

- **A — Category + date + total.** Category: Food / Store / Excursion (design as an **extensible** list, not exactly three). Date = a user-chosen calendar date. Total = a money input (EUR for mockups; don't hardcode "2 decimals" as a rule — minor-units are data-driven). **Only "Food" unlocks the alcohol sub-flow.**
- **B — Participants (default-all chips).** Every trip member is a toggle **chip, all pre-selected ON**; the user deselects no-shows. Per-individual (one chip per person), no "couple" control here. A deselected person is fully excluded (€0).
  - *Non-food expenses* keep this step as a simple in/out toggle per person (an equal split), then skip straight to payers — no ate/drank, no alcohol.
- **C — "Ate?" per selected person (Food)** — a boolean per person, default ON.
- **D — "Alcohol on this bill?" yes/no (Food)** — the branch gate. NO (default): food = total over the eaters. YES: reveal steps E–F.
- **E — "Drank?" per person (only if alcohol = yes)** — **independent** from "ate". A person can eat-only, drink-only, both, or neither. Show these as two clearly distinct layers, not one "participated" check.
- **F — Alcohol lines (only if alcohol = yes)** — an add/remove **repeater**. Each line toggles **by-volume** (unit price × quantity in litres, a decimal) or **by-item** (unit price × a **whole-number** count — integer stepper, no fractional bottles). **All fields ≥ 0** (no negative entry in either mode). Show two **server-confirmed trust anchors:** the alcohol component and the derived food component, so the user sees **food + alcohol = total**.
- **G — Payers (1..N rows).** A repeater; each row = one payer + an amount. **Default to a single row = one payer pays the full total.** Σ(payments) must equal the total exactly — show a live **"paid so far vs total / remaining / over by"** indicator. A payer need not be a participant (someone can pay without eating).
- **H — Submit → result.** One submit: pending (disable button, progress) → success (show the server-computed breakdown, refresh balances) → failure (restore the form with all input intact, show the error against the step it belongs to). No optimistic fake amounts.

**Inline validations (show each against its step, keep the user's input):** total can't be negative; payments must sum to total (under/over/empty all flagged); each payer amount > 0; if alcohol > 0 there must be a drinker; alcohol can't exceed total (equal is OK = alcohol-only bill); a positive bill needs at least one participant. **A €0.00 "comped" expense is valid** (free walking tour) — render it as a normal calm row, not an error. An eater who didn't drink on an alcohol-only bill resolves to a **calm €0.00**, distinct from an excluded person.

> One uncommon edge: a single expense where **2+ people are net-owed AND 2+ people net-owe** is **rejected** in v1 (it has no unambiguous who-paid-whom). Treat it as a clear, recoverable blocking message that sends the user back to the payer step — **not** a primary flow, and **do not** invent an "auto-split" for it.

---

## Out of scope — do NOT design

- **Debt-simplification / "minimize transfers" / "simplified settlement"** — v1 shows only the pairwise edges. No simplify toggle/view/button.
- **Auto-resolving the multi-payer-multi-debtor case** — it is rejected (above), not auto-decomposed.
- **Multi-currency / FX** — one trip = one currency. No per-expense currency, no conversion UI.
- **OCR / receipt scanning / scan-to-fill** — a receipt is an attachment only.
- **In-app real payments ("Pay now", Venmo/PayPal-style)** — settle-up is a recorded claim, not a transfer.
- **Telegram-bot or native-mobile screens / platform chrome** — web only for now.
- **Generic shares/percentages/weights split UI**, recurring expenses, comments/chat on expenses, push-notification management, a trip-wide activity feed (only a per-expense audit trail), CSV/PDF export, forgot-password / email-verification screens, any "paste your token" / "remember me" auth surface.

---

## Decisions already made (don't ask — follow these)

- **Light theme only** for v1 (author tokens semantically so a dark mode could be added later without restructuring).
- **Balances is the trip home / post-login landing inside a trip.**
- **Accent:** your choice **within** the warm band above (amber/coral/orange or deep green/teal) — deliver 2–3 candidates with a contrast check; never the blue-violet-indigo band.
- **Categories:** Food / Store / Excursion, shown as an extensible list; only Food triggers the alcohol sub-flow.
- **Currency in mockups:** EUR. Money is right-aligned and tabular; the token/format layer stays scale-agnostic (any `.00` is a EUR illustration, not a fixed mask).
- **Member management:** any member can add/invite people (not owner-gated).

---

## Output expected

1. **`*.tokens.json`** — W3C DTCG, primitive → semantic, light theme, encoding the art direction above (one accent primitive, one 4px spacing base, one elevation light-source, a closed set of money/status colors — so the generic-AI patterns are literally unexpressible).
2. **Mockups** for the screens in "Screens to design", in their loading / empty / normal / all-settled / error states, using the Greek-trip sample data.
