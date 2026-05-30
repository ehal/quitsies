# Feature Research

**Domain:** Shared-expense / trip-budget tracker (group settlement)
**Researched:** 2026-05-30
**Confidence:** HIGH (competitor behavior verified across Splitwise, Tricount, Settle Up, Splid, Kittysplit, and the Telegram-bot landscape; tailored to PROJECT.md's calculation model)

---

## Orientation: what the market does, and where THIS app diverges

Every mainstream app (Splitwise, Tricount, Settle Up, Splid, Kittysplit) is built on one base entity: **the participant pays for themselves**. They differentiate on currency support, receipt OCR, settlement minimization, and account-free sharing — but they all share three weaknesses that this app's PROJECT.md model is explicitly designed to fix:

1. **No native "payer overlay."** Splitwise's own help docs offer only two manual workarounds for couples (Option A: split equally then record partner-to-partner payments outside the app; Option B: consolidate the couple as one entity with 2 shares — which destroys per-individual participation). Both are clumsy. This app makes "a person participates but settles under another person" a **first-class config**, not a workaround. This is the single biggest differentiator.
2. **No alcohol-vs-food sub-split where drinkers ≠ eaters.** Competitors offer itemized splits (assign line items to people) but not the specific guided "food on eaters, alcohol on a different subset (drinkers), with by-volume or by-item entry" flow. This app encodes a real social pattern as a guided UX.
3. **Weak tamper-evidence.** Splitwise shows deletions in the activity feed (good) but cannot show *what field changed* and offers un-delete (mutable). This app commits to a true **immutable audit log + soft-delete with required reason + actor** as a correctness/trust guarantee.

The recurring market complaint to avoid: **UX friction.** Splitwise reviews cite "15 minutes to split a lunch among four people" and "shares feature has no real-life use." The app's default-all-toggle entry and guided food flow are a direct answer — keep the common case one or two taps.

---

## Feature Landscape

### Table Stakes (Users Expect These)

Missing any of these and the product feels broken or untrustworthy versus Tricount/Splitwise.

| Feature | Why Expected | Complexity | Notes |
|---------|--------------|------------|-------|
| Create a trip/group ("epoch") with named participants | Universal entry point in every app | LOW | Maps to PROJECT "epoch". v1. |
| Single currency per trip (EUR default) | All apps fix or default a currency | LOW | Multi-currency is explicitly out of scope for v1. v1. |
| Add an expense: title, amount, payer, date, category | The core action in every competitor | LOW | v1. Categories: Food, Store/market, Excursions/rentals (extensible). |
| Choose who participates in an expense | Splitwise/Tricount/Settle Up all let you pick a subset | MEDIUM | This app: **default-all toggle buttons + per-individual exclusion**. v1. |
| Equal split among selected participants | The default split everywhere | LOW | v1. Largest-remainder rounding is the implementation guarantee. |
| Running balances "who owes whom" | The reason these apps exist | MEDIUM | This app: **pairwise net** (not global minimization). v1. |
| Expense history list (chronological, who paid, amount) | Every app has a feed | LOW–MEDIUM | This app's history is **detailed** (who ate/drank/paid + breakdown). v1. |
| Edit an expense | Universal | MEDIUM | Must write an audit-log entry (this app's twist). v1. |
| Delete an expense | Universal | MEDIUM | This app: **soft-delete only**, with reason + actor, struck-through display. v1. |
| Per-expense breakdown view ("how was my share computed") | Trust requirement; users contest splits | MEDIUM | Critical given the alcohol sub-split — must show the math. v1. |
| User accounts + login | Expected for a multi-device shared ledger; PROJECT mandates personal accounts in v1 | MEDIUM | Note: Tricount/Splid/Kittysplit famously work *without* accounts — see anti-features. v1 (per PROJECT decision). |
| Invite people to a trip | All multi-user apps have this | MEDIUM | v1: email/link invite to a personal account. Keep it lightweight. |
| Mark a trip settled / record a settle-up payment | Splitwise, Tricount, Settle Up all close balances | LOW–MEDIUM | "Record a payment outside the app" — NOT in-app money movement (anti-feature). v1 or fast-follow. |
| Category assignment per expense | Splitwise/Tricount categorize | LOW | v1. Drives reporting later. |
| Receipt photo attachment | Splitwise/Settle Up support attachments | MEDIUM | This app: **attachment only, no OCR**. v1 (optional per expense). |
| Mobile-responsive web UI | Baseline for any 2026 web app; the group is on phones | MEDIUM | First surface per PROJECT. v1. |

### Differentiators (Competitive Advantage)

These align directly with the Core Value ("provably correct, tamper-evident, handles partial participation / drinkers≠eaters / multi-payer"). Don't dilute them.

| Feature | Value Proposition | Complexity | Notes |
|---------|-------------------|------------|-------|
| **Payer overlay (per-person "settled_by")** | Solves the couples case natively. No competitor does this without manual share hacks. Configurable per trip → covers couples, solos, parent+kids, everyone-for-self. | HIGH | THE flagship feature. Participation stays per-individual; only *settlement* rolls up. v1. Drives the whole data model. |
| **Guided food flow: eaters → alcohol y/n → drinkers → method** | Encodes a real pattern (one person abstains from wine) as a few taps instead of manual itemization. | HIGH | v1. Two methods: **by-volume** (price/L × qty), **by-item** (price × count). Food = bill − alcohol on eaters; alcohol on drinkers. |
| **Multi-payer expense (1..N payers, each an amount)** | Splitwise gates "2+ people paid" and it's awkward; common in supermarket runs where two people tap cards. | MEDIUM–HIGH | v1. Net per-payer contribution feeds balance roll-up. |
| **Immutable audit log + soft-delete (actor + required reason)** | Trust in a shared ledger. Splitwise can't show *what changed* and allows un-delete; this app records create/edit/delete with diffs and forces a deletion reason. | MEDIUM–HIGH | v1 (backend), v1 (basic viewer). "Provably correct + tamper-evident" is the stated fallback value. |
| **Provably-correct money math (largest-remainder rounding + full test coverage)** | Shares sum *exactly* to the bill; no lost/created cents. Differentiator as a trust signal, not a visible feature. | MEDIUM | v1. PROJECT mandates backend test coverage of all scenarios. |
| **Default-all participant toggles** | Directly answers the "Splitwise took 15 min for a 4-person lunch" complaint. Common case = zero extra taps. | LOW–MEDIUM | v1. Pre-select everyone, deselect the no-shows. |
| **Per-category & per-person spend reporting (web)** | Tricount has pie-chart Insights; users like the trip retrospective. | MEDIUM | v1.x. Web-only (matches PROJECT: analytics stays on web, not the bot). |
| **Telegram group bot (entry-focused)** | Splitsheet/SplitFast/Tallycents prove demand; "no extra app to install" wins adoption for the group. | HIGH | v2 surface. Entry + balance read-out only; analytics/history stay on web. |
| **CSV / spreadsheet export** | Splid/Kittysplit export; power users want it | LOW–MEDIUM | v1.x. PDF report is v2. |

### Anti-Features (Commonly Requested, Often Problematic)

| Feature | Why Requested | Why Problematic | Alternative |
|---------|---------------|-----------------|-------------|
| Global debt simplification (minimize transfers) | Kittysplit/Lightsplit advertise it; sounds optimal | Breaks the user's mental model ("Толя owes Женя directly"); harder to trust/verify; PROJECT defers it | **Pairwise net** in v1; simplification as opt-in v2 only |
| In-app money movement / real payments (Venmo/PayPal style) | Splitwise integrates payments | Regulatory, PSP, fraud, KYC burden; out of scope for a pet→public ledger app | Compute balances; record a settle-up payment; transfers happen outside |
| Receipt OCR / auto line-item parsing | Splitwise Pro, SplitEase, Lightsplit do AI scanning | High complexity, error-prone, contradicts "entry stays manual"; the guided food flow is the differentiator instead | Photo as **attachment only**; manual guided entry |
| Multi-currency / FX within one trip | Tricount/Settle Up/Splid headline feature | Adds rate-source, rounding, and historical-rate complexity; one trip = one currency covers the real use case | Single currency per trip (EUR default); revisit per-trip currency choice later |
| Recurring expenses / bills | Splitwise has it (rent, utilities) | This is a *trip* app, not a household-finance app; recurring is roommate-oriented | Out of scope; don't drift into household tooling |
| Hard delete / un-delete | Splitwise offers un-delete | Defeats the tamper-evident guarantee that is this app's promise | Soft-delete + audit log; "restore" = a new audit event, never a silent revert |
| Account-free anonymous sharing (Kittysplit/Splid/Tricount model) | Lowest-friction onboarding; a real market trend | Conflicts with PROJECT's v1 decision for personal accounts + future public product | Keep accounts; minimize invite friction (link invite). Reconsider guest links in v2. |
| "Shares" split (1.5x, 2x weights) as primary UX | Splitwise has it | Reviews call it useless in real life; the payer overlay + per-individual participation already covers the couple case more cleanly | Don't expose generic shares in v1; per-individual participation is the model |
| Comments / chat / reactions on expenses | Splitwise has comments | Social-feature scope creep; not the core value | Defer; the audit log + reason field carries the necessary "why" |
| Push notifications / reminders / nudges to pay | SplitFast markets reminders | Notification infra + opt-in management; not core to correctness | Out of scope v1; the Telegram bot can surface balances on demand later |
| Celery + Redis background jobs | "Scales better" | Not needed at v1 scale (6–9 people/trip); premature infra | Synchronous; keep architecture *ready* for it per PROJECT |

---

## Feature Dependencies

```
Trip/epoch setup (participants)
    └──requires──> Payer overlay config (settled_by per person)
                       └──enables──> Balance roll-up to payers
                                          └──requires──> Pairwise net "who owes whom"

Expense entry (title/amount/category/date)
    └──requires──> Participant selection (default-all toggles)
    └──requires──> Multi-payer entry (1..N payers)
    └──enables──> Food guided flow (eaters → alcohol y/n → drinkers → method)
                       └──requires──> Largest-remainder rounding
                       └──feeds──> Per-expense breakdown view

Every create/edit/delete
    └──writes──> Immutable audit log (actor + diff)
Soft-delete
    └──requires──> Audit log + required reason

Per-category / per-person reporting
    └──requires──> Categories + complete expense history

CSV/PDF export ──requires──> Reporting data + history
Telegram bot (entry) ──requires──> Stable expense-entry API + accounts/membership
Reporting ──conflicts/scopes-against──> Telegram bot (analytics stays on web by decision)
```

### Dependency Notes

- **Payer overlay is foundational, not a feature toggle.** Balance roll-up, pairwise netting, and the worked examples in PROJECT all depend on it. It must land in the earliest data-model phase, before any settlement logic.
- **Audit log is cross-cutting.** Every mutating path (create/edit/soft-delete) must write to it. Build the audit primitive before/with the first write endpoint, not bolted on later — retrofitting tamper-evidence is the classic rewrite trap.
- **Guided food flow depends on participant selection + multi-payer + rounding** being in place; it's the most complex single entry path and should follow the simpler equal-split path.
- **Reporting and export depend on a stable category taxonomy and complete history** — they're naturally v1.x after the ledger is trustworthy.
- **The Telegram bot depends on accounts/membership + a clean entry API.** Building the entry API REST-first (for web) makes the bot a thinner client. Analytics deliberately does NOT go to the bot.

---

## MVP Definition

### Launch With (v1)

The trustworthy correct ledger for the real Greek-island trip. Be ruthless: everything here serves "who owes whom, provably."

- [ ] Trip/epoch setup with participants — entry point for everything
- [ ] **Payer overlay config (settled_by per person, default self)** — the flagship mechanic; the trip can't model couples without it
- [ ] User accounts + login + trip membership/invitation (link/email) — PROJECT v1 decision
- [ ] Single currency per trip (EUR default)
- [ ] Categories: Food, Store/market, Excursions/rentals (extensible model)
- [ ] Expense entry with **default-all participant toggles + per-individual exclusion**
- [ ] Equal split with **largest-remainder rounding**
- [ ] **Multi-payer** support (1..N payers per expense)
- [ ] **Guided food flow**: eaters → alcohol y/n → drinkers → by-volume / by-item method; food = bill − alcohol
- [ ] Optional receipt photo attachment (no OCR)
- [ ] Balance roll-up to payers + **pairwise net "who owes whom"**
- [ ] **Detailed expense history** (who ate/drank/paid + breakdown)
- [ ] **Per-expense breakdown view** (show the math) — essential for trusting the alcohol split
- [ ] **Soft-delete with required reason + actor; struck-through display**
- [ ] **Immutable audit log** (backend) + basic audit viewer
- [ ] Backend test coverage of all calc scenarios (partial participation, alcohol, multi-payer, netting, rounding edges)
- [ ] Record a settle-up payment (mark balances cleared) — *fast-follow within v1 if needed*
- [ ] Mobile-responsive web UI + Docker local deploy

### Add After Validation (v1.x)

Add once the ledger is proven correct on the real trip.

- [ ] Per-category & per-person spend reporting (web, Tricount-style insights) — trigger: trip completed, group wants a retrospective
- [ ] CSV / spreadsheet export — trigger: first request to "give me the numbers"
- [ ] Richer audit-log viewer (field-level diffs, filters) — trigger: a contested edit
- [ ] Settle-up UX polish (suggested payments to clear pairwise balances)

### Future Consideration (v2+)

- [ ] **Telegram group bot (entry-focused)** — defer until web ledger + entry API are stable; analytics stays on web
- [ ] **Global debt simplification (opt-in)** — defer; pairwise net is the v1 mental model
- [ ] **Native mobile (iOS-first)** — backlog; web-first delivery
- [ ] PDF report export — defer behind CSV
- [ ] Per-trip currency choice (still single currency per trip, just selectable) — defer; EUR covers the first case
- [ ] Multi-currency / FX within a trip — explicitly out of scope; only if a real cross-border trip demands it
- [ ] Guest/account-free trip links — reconsider only if onboarding friction blocks the public launch

---

## Feature Prioritization Matrix

| Feature | User Value | Implementation Cost | Priority |
|---------|------------|---------------------|----------|
| Payer overlay (settled_by) | HIGH | HIGH | P1 |
| Default-all participant toggles | HIGH | LOW | P1 |
| Guided food flow (alcohol sub-split) | HIGH | HIGH | P1 |
| Multi-payer expense | HIGH | MEDIUM | P1 |
| Pairwise net balances | HIGH | MEDIUM | P1 |
| Largest-remainder rounding + tests | HIGH | MEDIUM | P1 |
| Immutable audit log + soft-delete | HIGH | MEDIUM | P1 |
| Per-expense breakdown view | HIGH | MEDIUM | P1 |
| Detailed expense history | HIGH | LOW–MEDIUM | P1 |
| Accounts + invitations | MEDIUM | MEDIUM | P1 |
| Receipt photo attachment | MEDIUM | MEDIUM | P1 |
| Record settle-up payment | MEDIUM | LOW | P1/P2 |
| Per-category / per-person reporting | MEDIUM | MEDIUM | P2 |
| CSV export | MEDIUM | LOW–MEDIUM | P2 |
| Telegram entry bot | HIGH | HIGH | P2/P3 |
| Global debt simplification | LOW | MEDIUM | P3 |
| Native mobile | MEDIUM | HIGH | P3 |
| PDF export | LOW | MEDIUM | P3 |
| Multi-currency / FX | LOW (this use case) | HIGH | P3 (out of scope) |

**Priority key:** P1 must-have for launch · P2 should-have, add when possible · P3 future.

---

## Competitor Feature Analysis

| Feature | Splitwise | Tricount | Settle Up | Splid | Kittysplit | Our Approach |
|---------|-----------|----------|-----------|-------|------------|--------------|
| Couple / payer grouping | Manual workaround only (shares or partner-payment) | No native | No native | No native | No native | **Native payer overlay (settled_by per person)** |
| Partial participation per expense | Yes (pick subset) | Yes | Yes | Yes | Yes | Yes, **default-all toggles** to cut friction |
| Alcohol vs food (drinkers≠eaters) | Only via generic itemized | No | No | No | No | **Guided flow**, by-volume / by-item |
| Multi-payer | "2+ paid" (awkward) | Limited | Limited | Limited | Per-amount entry | **1..N payers, each an amount** |
| Settlement model | Simplified debts | Net + simplify | Net + simplify | Simplify | Optimal simplify | **Pairwise net** (simplify = v2) |
| Edit/delete audit | Activity feed, no field diffs, un-delete | Basic | Basic | Change history | Change history | **Immutable log + diffs + required reason, soft-delete** |
| Receipt handling | OCR (Pro) | Attach | Attach | Attach | — | **Attach only, no OCR** |
| Currency | Multi | Multi | Multi | 150+ | Multi | **Single per trip (EUR)** |
| Accounts | Required (criticized) | Account-free | Optional | Account-free | Account-free | **Accounts in v1** (link invite) |
| Reporting | Categories | Pie-chart Insights | Some | PDF/Excel export | Spreadsheet export | **Per-category/per-person (web), CSV** |
| Telegram bot | No (3rd-party bots exist) | No | No | No | No | **Entry-focused bot (v2)** — a real gap |

---

## Sources

- Splitwise — features, itemized/multi-payer, activity log, couples guidance: https://www.splitwise.com/ , https://www.splitwise.com/pro , https://feedback.splitwise.com/knowledgebase/articles/967453-tips-for-splitting-expenses-in-groups-with-couples , https://feedback.splitwise.com/forums/162446-general/suggestions/3083636-allow-multiple-payers-in-expenses-that-span-multip , https://feedback.splitwise.com/knowledgebase/articles/232425-where-can-i-view-a-history-of-recent-changes-to-my , https://feedback.splitwise.com/knowledgebase/articles/298437-how-do-i-restore-un-delete-an-expense
- Tricount — Insights/analytics & categories: https://help.tricount.com/articles/tricount-spending-insights , https://tricount.com/en-us/expense-tracker-features
- Settle Up / Splid / Tricount comparison (split types, offline, currency, export): https://www.lovemoney.com/news/85624/best-free-bill-splitting-apps-tricount-splid-settle-up-acasa-splitwise , https://www.splitterup.app/blog/best-expense-splitting-apps
- Kittysplit — account-free, split-by-amount/shares, settlement optimization, change history, export: https://www.kittysplit.com/en , https://www.kittysplit.com/en/help
- Splitwise user complaints (UX friction, shares feature): https://justuseapp.com/en/app/458023433/splitwise/reviews
- Telegram bill-split bot landscape (Splitsheet, SplitFast, Tallycents, Lightsplit, SplitEase): https://splitsheetbot.com/en/ , https://splitfast.io/ , https://tallycents.com/ , https://lightsplit.com/
- Best Splitwise alternatives for group travel: https://www.squadtrip.com/guides/top-splitwise-alternatives-for-group-travel-expenses/

---
*Feature research for: shared-expense / trip-budget tracker*
*Researched: 2026-05-30*
