# Market & Competitive Analysis — Trip Budget Planner

**Domain:** Shared-expense / bill-splitting / trip-budget apps
**Researched:** 2026-05-30
**Overall confidence:** MEDIUM–HIGH (most facts verified against official help docs / app-store listings; a few inferences flagged inline)

This document maps the competitive landscape for group-expense splitters, evaluates whether
the project's three distinctive mechanics — (1) a configurable **payer overlay** (couples/families
settle as a unit while staying per-individual underneath), (2) the **alcohol sub-split** on food
bills (drinkers ≠ eaters), and (3) a **tamper-evident immutable audit log** with soft-delete — are
genuinely underserved, and recommends UX patterns to borrow and anti-patterns to avoid.

---

## 1. The Competitive Field

The space splits into three tiers:

- **Incumbent / category leader:** Splitwise (the reference everyone is "an alternative to").
- **Mainstream challengers:** Tricount (now owned by bunq), Settle Up, Splid, Kittysplit, Splittr.
- **Emerging niches:** receipt-scanning / AI itemizers (SplitMyExpenses, splitty, Nowa), Telegram-native
  bots (SplitFast, Splitsheet, Debty, Splitty), and the household-aware Cashinator.

The most strategically important competitor for *this* project is not Splitwise — it is **Cashinator**,
the only app found that ships an explicit "household" aggregation concept (see §3 and §5).

---

## 2. Capability Comparison Matrix

Legend: ✅ native · 🟡 partial / workaround / paid · ❌ absent · ❔ unconfirmed

| Capability | Splitwise | Tricount | Settle Up | Splid | Kittysplit | Cashinator | Telegram bots (SplitFast/Debty) | SplitMyExpenses |
|---|---|---|---|---|---|---|---|---|
| Equal split | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Unequal by amount | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Split by shares | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | 🟡 (portions) | 🟡 |
| Split by % | ✅ | ✅ | ✅ | 🟡 | ❔ | ❔ | 🟡 | ✅ |
| Itemized / by-item | 🟡 (Pro, coarse 0/50/100%) | ❌ | 🟡 | 🟡 | ❌ | ❔ | ✅ (AI) | ✅ (AI, +tax/tip) |
| **Alcohol/consumption sub-split on one bill** | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ (item-level only) | 🟡 (only if scanned as line items) |
| Multi-payer (several payers, one expense) | ❌ (one payer/expense) | 🟡 (mostly one payer) | 🟡 | ✅ | ✅ (set amounts) | ❔ | 🟡 | ❔ |
| **Persistent payer overlay (couple/family settles as unit, per-person underneath)** | ❌ (manual workaround) | ❌ | ❌ (weighted shares only) | ❌ | ❌ | 🟡 (households aggregate, but no per-bill opt-out underneath) | ❌ | ❌ |
| Pairwise "who owes whom" | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Minimized/simplified transfers | ✅ (toggle) | ✅ | ✅ | ✅ | ✅ (always on) | ✅ (per-household) | ✅ | ✅ |
| Can DISABLE simplification | ✅ (buried in advanced) | ❔ | ❔ | ❔ | ❌ | ❔ | ❌ | ❔ |
| **Tamper-evident / immutable audit log** | ❌ (wiki-style; latest change only) | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Soft-delete (recoverable, with reason) | ❌ (hard delete) | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Edit/change history visible | 🟡 (recent activity, latest only) | 🟡 | 🟡 | 🟡 | 🟡 | ❔ | 🟡 | 🟡 |
| Multi-currency in one trip | ✅ | ✅ (per-expense + manual rate) | ✅ | ✅ (150+) | 🟡 | ❔ | ✅ (Debty 30+) | ✅ (150+) |
| Receipt photo attach | 🟡 (Pro) | ✅ | 🟡 (Pro) | ✅ | ✅ | ❔ | 🟡 | ✅ |
| Platforms | iOS/Android/Web | iOS/Android/Web | iOS/Android/Web/Windows | iOS/Android | Web/iOS/Android | iOS/Android | Telegram (iOS/Android/Web/Desktop) | iOS/Android/Web |
| No-account / link-share | ❌ | 🟡 | 🟡 | ✅ | ✅ | ❔ | ✅ (Telegram identity) | ❌ |
| Pricing | Freemium, aggressive paywall ($4.99/mo, $49.99/yr) | Free, ad-supported | Freemium (one-time per group) | Free + optional premium | Free (basic) | One-time per trip | Mostly free/freemium | Freemium (10 friends free) |

**Confidence:** HIGH for Splitwise, Tricount, Settle Up, Splid, Kittysplit (official docs / store listings).
MEDIUM for Cashinator, Telegram bots, SplitMyExpenses (single-source or marketing-page derived). Cells
marked ❔ were not verifiable in the time available and should be treated as unknown, not "absent."

---

## 3. Per-App Notes

### Splitwise — incumbent, increasingly disliked
- **Splits:** equal, unequal by exact amount, by %, by shares, and "adjustment." Itemized receipt
  splitting exists (Pro/scan) but is coarse — each item can only be assigned **0% / 50% / 100%**
  responsibility, which users explicitly complain about for restaurant scenarios.
- **One payer per expense** — multi-payer is a long-standing gap (no native "two people each paid part").
- **Couples/families:** **no native support.** Splitwise's *own* help article tells groups to either
  (a) add everyone individually and lean on simplified debts, or (b) **manually consolidate each couple
  into one representative and assign 2 shares.** This is exactly the workaround the project's payer
  overlay replaces — but the workaround loses per-individual participation (a wife can't opt out of one
  meal without re-deriving the couple's share by hand).
- **Settle-up algorithm:** pairwise balances with optional **debt simplification** (minimize transfers),
  toggleable per group but buried in *Advanced settings*. Splitwise itself notes it hid the toggle because
  flipping it confused other members' balances — a strong signal that **defaulting to plain pairwise
  (the project's v1 choice) matches users' mental models better.**
- **Audit/history:** explicitly **wiki-style** — anyone in a group can edit or delete anyone's expense,
  with **no permissions**. "Recent activity" shows only the *most recent* change, not full history;
  Splitwise has publicly said it's "still considering how to preserve full edit history." **Deletes are
  hard.** Users repeatedly request who-edited-what auditing and restore. → Directly validates the project's
  tamper-evident soft-delete differentiator.
- **Multi-currency:** yes.
- **Pricing/monetization:** the cautionary tale. In late 2024–2025 Splitwise paywalled previously-free
  behavior — a **~3 expenses/day** free cap (some report 5), a forced ~10-second delay between entries,
  and Pro-gated search/receipt-scan. Pro is **$4.99/mo or $49.99/yr.** Backlash was severe ("useless without
  Pro," users "leaving in droves"). This is the single biggest positioning gift to every competitor.

### Tricount (bunq) — simple, free, clean
- Equal / by amount / by % / custom shares. **No itemized per-item receipt splitting** (a noted gap vs Splitwise).
- Largely **one payer per expense**; multi-payer support is weak.
- **No couple/household concept; no alcohol sub-split; no audit/soft-delete.**
- Multi-currency with per-expense currency + editable manual FX rate.
- **Free, unlimited, ad-supported, no subscription** — the anti-Splitwise. Some former premium features
  (e.g. CSV export) reportedly missing in the current bunq-era version.

### Settle Up — the "fairness" power tool
- Equal, %, fixed amounts, itemized, and **weighted contributions** (assign a couple a weight of 2, a single
  person 1) so an equal-looking bill auto-splits proportionally. **This is the closest mainstream analogue
  to the payer overlay — but it is a static weight on equal splits, not a per-person ledger that rolls up to
  a designated payer, and it does not give per-individual opt-out on a specific bill.**
- Supports **"paid by" + "paid for"** (who paid; for whom) — i.e. per-expense participation. Useful pattern,
  but still individual-to-individual, not couple-as-settlement-unit.
- **Minimized-transfer** settlement algorithm (fewest transfers).
- Multi-currency native; works offline; Android/iOS/Web/Windows.
- Freemium with a **one-time per-group** premium (ad-free, receipt photos, custom categories, recurring) —
  groups can be reset and reused. **No alcohol sub-split, no audit/soft-delete.**

### Splid — best free traveler tool
- Handles **multiple payees** and unequal splits; **no account required**, link-share, works offline.
- **150+ currencies** with auto-conversion; PDF/Excel export.
- **No couple overlay, no alcohol sub-split, no audit/soft-delete.** Free, no ads, optional premium.

### Kittysplit — zero-friction web-first
- **No account**, secret "Kitty" link to invite. Split by set amount or by shares.
- **Always-on transfer minimization** (cannot disable) with "mark as settled."
- Free for basic events; web + recent mobile apps. **No couple overlay, no alcohol sub-split, no audit/soft-delete.**

### Splittr — niche traveler app
- iOS-centric trip splitter; equal/unequal/shares, multi-currency, offline. Feature set comparable to
  Splid/Kittysplit. (Confidence MEDIUM — lighter sourcing.) **No distinctive overlay/alcohol/audit features.**

### Cashinator — the one real "household" competitor ⚠️
- Explicit **household mode:** "balances computed **per person first, then aggregated by household**,"
  guaranteeing **one payment between any two households.** This is conceptually the **same shape as the
  payer overlay** and is the project's most direct prior art.
- **However:** there is **no evidence it supports per-individual opt-out of a specific expense** underneath
  the household (the project's per-bill participation toggles), **no alcohol sub-split, and no tamper-evident
  audit/soft-delete.** It also lacks the multi-payer + by-volume/by-item alcohol entry richness.
- iOS/Android; **one-time-per-trip** pricing, first trip free. (Confidence MEDIUM — marketing-page derived.)

### Telegram-native bots — SplitFast, Splitsheet, Debty, Splitty
- Run **inside Telegram group chats** (no separate install) — exactly the project's planned phase-2 surface.
- SplitFast does **AI receipt scan → split by exact items.** Debty: 30+ currencies, settle/mark-paid in chat.
- Split equal / by portions / by exact amount; minimized settlement; mark-as-paid.
- **None implements a payer overlay, alcohol sub-split, or audit/soft-delete.** These validate the
  Telegram-bot surface as proven and expected, and set the entry-flow bar the project must meet.

### Receipt-scanner / AI itemizers — SplitMyExpenses, splitty, Nowa
- **SplitMyExpenses:** AI itemization with **automatic tax & tip** allocation, 150+ currencies, Venmo/PayPal/
  Zelle links; free tier capped at 10 friends.
- **Nowa / splitty / "the tapas problem" content:** an entire content ecosystem exists around the *pain* of
  splitting **alcohol and shared plates fairly** ("alcohol creates the widest variance at any table; ~71%
  price gap between drinkers and non-drinkers"). The pain is real and widely written about — but the apps
  solve it only via **full receipt itemization** (assign each line to people), **not** a lightweight
  "this bill has €X of alcohol, split it among the drinkers" toggle. The project's by-volume/by-item alcohol
  sub-split is a **simpler, faster expression of the same fairness need.**

---

## 4. Where Competitors Hurt Users (gaps the project addresses)

Evidence-based pain points pulled from help-desk feature requests, reviews, and comparison content:

1. **Couples/families are a manual hack everywhere.** Splitwise's official answer is "merge the couple into
   one person and use 2 shares" — which destroys per-individual participation. Only Cashinator productizes
   households, and even it lacks per-bill opt-out beneath the household. **(HIGH confidence — Splitwise's own docs.)**
2. **No real audit trail / hard deletes.** Splitwise is wiki-style: anyone edits/deletes anyone's expense,
   history shows only the latest change, deletes are unrecoverable, and users repeatedly ask for who-changed-what
   logging and restore. No competitor offers tamper-evident soft-delete. **(HIGH confidence.)**
3. **Alcohol/shared-plate fairness is a documented, emotionally charged pain** that today requires full
   line-item itemization to solve. **(MEDIUM–HIGH confidence.)**
4. **Multi-payer is missing or weak** in the biggest apps (Splitwise = strictly one payer/expense). **(HIGH.)**
5. **Simplified-debt confusion:** users dislike "owing someone they never borrowed from." Plain pairwise
   (the project's v1) is the friendlier default. **(MEDIUM–HIGH — Splitwise help threads.)**
6. **Splitwise's paywall fatigue** (3 expenses/day, entry delays, Pro-gated search) is actively pushing users
   to alternatives. **(HIGH.)**

---

## 5. Differentiation Thesis — is the gap genuine?

**Yes, the combination is genuinely underserved — though no single mechanic is wholly unprecedented.**

- **Payer overlay (couple/family settles as a unit, per-individual underneath, configurable 1 payer + N
  dependents):** *Partially precedented.* Cashinator's household aggregation and Settle Up's weighted shares
  gesture at it, but **neither delivers the full shape** — Settle Up's weights are static multipliers on equal
  splits (no roll-up-to-a-payer ledger, no per-bill opt-out), and Cashinator aggregates households without
  evidence of per-individual participation toggles on a given expense. The project's "individuals are the
  base, each has a `settled_by` payer, balances roll up, but participation stays per-bill" is **the most
  complete expression found**, and crucially it is **generic to any group shape** (couples, solos, parent+kids,
  everyone-for-themselves) rather than a fixed "household." Confidence the precise model is rare: **HIGH.**
- **Alcohol sub-split (by-volume OR by-item, food = total − alcohol, on drinkers vs eaters):** *Effectively a
  blank space.* The fairness need is widely documented, but every existing solution requires **full receipt
  itemization** to address it. A dedicated, lightweight alcohol toggle on a food expense is **not offered by
  any mainstream competitor.** Confidence: **HIGH.**
- **Tamper-evident immutable audit log + soft-delete (actor + required reason):** *A clear blank space.*
  **No competitor** offers this; the category leader is explicitly the opposite (wiki edits, hard deletes).
  Confidence: **HIGH.**

**The defensible wedge is the *intersection*:** a per-individual ledger with a configurable payer overlay,
plus a first-class alcohol/consumption sub-split, plus an accountable immutable ledger. Each closes a real
documented gap; together they describe a product no incumbent currently is. The realistic risk is **Cashinator
on the overlay axis** and **AI itemizers on the alcohol axis** — so the project should lean on the *combination*
and on **provable money-math correctness + accountability** as the brand, not any one feature in isolation.

---

## 6. UX Patterns to Borrow (and Anti-Patterns to Avoid)

**Borrow:**
- **Pre-selected "everyone, toggle to exclude" participation chips** (the project already plans this) — matches
  the fastest entry flows; reduces taps for the common "everyone except one" case.
- **"Paid by" + "paid for" as distinct, explicit selectors** (Settle Up) — clear mental model for multi-payer.
- **Live "who owes whom" recompute** shown immediately after each expense (Kittysplit, Telegram bots) — the
  instant payoff that keeps groups entering data.
- **No-friction onboarding / link-share to add people** (Splid, Kittysplit) — even with accounts in v1, make
  *joining a trip* a one-tap invite; don't force every dependent to fully register before being added.
- **"Mark as settled" recorded as a ledger entry**, not a silent balance reset (Kittysplit) — fits the
  audit-log philosophy perfectly.
- **One-time-per-trip / per-group pricing** (Settle Up, Cashinator) — well-received monetization that avoids
  Splitwise's subscription resentment (see §7).
- **PDF/Excel export of the final settlement** (Splid) — high-value, low-effort trust feature for group trips.
- **Telegram-native entry in the group chat** (SplitFast/Debty) — validates the phase-2 plan; keep analytics/
  history on web as planned.

**Avoid:**
- **Wiki-style "anyone edits/deletes anything" with no trail** (Splitwise) — the project's soft-delete +
  audit log is the deliberate opposite; make the audit log a *visible feature*, not a hidden table.
- **Burying or defaulting-on debt simplification** (Splitwise) — keep plain pairwise as the default and only
  visible model in v1; simplification confused users and changed balances behind their backs.
- **Coarse 0/50/100% item assignment** (Splitwise itemize) — the alcohol sub-split must allow real quantities
  (price/L × qty, price × count), not three buckets.
- **Aggressive freemium gating of core entry** (Splitwise's 3/day cap + entry delay) — never throttle the core
  "add an expense" action; that is precisely what is driving Splitwise's churn.
- **Forcing a couple to be merged into one fake person to get unit-settlement** (Splitwise workaround) — the
  payer overlay exists exactly so users never have to do this.

---

## 7. Monetization & Positioning Implications (for the eventual public release)

- **Positioning:** "The fair, *provably correct, accountable* group-trip splitter — couples settle as one,
  drinkers pay for the drinks, and nothing ever silently disappears from the ledger." Lead with **correctness +
  accountability + couple/alcohol fairness**, explicitly as the **trustworthy anti-Splitwise** for trips.
- **Monetization model:** the market has loudly rejected Splitwise's subscription-with-throttling. The
  well-tolerated patterns are **(a) free + ad-free with optional premium** (Tricount/Splid) and **(b) one-time
  per-trip / per-group unlock** (Settle Up/Cashinator). **Never gate the core add-expense flow.** A one-time
  per-trip unlock aligns naturally with the "epoch" model and with the pet-project→product trajectory.
- **Wedge audiences:** multi-couple / multi-family trips (the founding use case), bachelor/-ette and
  bar-heavy group trips (alcohol sub-split), and anyone burned by Splitwise's paywall — a large, currently
  unhappy, easily-reachable migration pool.
- **Sequencing:** ship web with the differentiators first; the Telegram bot is a proven, *expected* second
  surface (multiple competitors already there) and a strong distribution channel for group adoption.

---

## Sources

- Splitwise help / feedback (splitting, couples advice, debt simplification, history/audit, hard delete):
  feedback.splitwise.com knowledgebase & forums; splitwise.com
- Splitwise paywall/pricing 2024–2026: technofino.org; splittyapp.com; areweeven.com; getcino.com
- Tricount: play.google.com & apps.apple.com listings; help.tricount.com; getcino.com
- Settle Up: apps.apple.com & play.google.com listings; squadtrip.com; tetras-ltd.com
- Splid: splid.app; apps.apple.com / play.google.com; splittyapp.com; squadtrip.com
- Kittysplit: kittysplit.com/en/help; store listings; saashub.com
- Cashinator (household mode): cashinator.net/families
- Settle Up "paid by / paid for" pattern: help.travel-spend.com; joinspark.app
- Alcohol/itemized fairness: nowa.one; splittyapp.com (sober-dining, tapas, steakhouse); apartmenttherapy.com
- Telegram bots: splitfast.io; splitsheetbot.com; debty.cc; github.com/novikk/splitbot
- Receipt-scan/AI itemizers: splitmyexpenses.com; opentools.ai

*Confidence is HIGH for the incumbent and mainstream-challenger facts (verified against official docs/listings),
and MEDIUM for Cashinator, Splittr, the Telegram bots, and AI itemizers (single-source or marketing-derived).
Cells marked ❔ in the matrix are genuinely unknown, not confirmed absences.*
