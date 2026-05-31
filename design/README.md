# Trip Budget Planner — design deliverables

A money/ledger web app that answers one question for a group on a trip: **"who owes whom, and how much."**
This folder is the **design handoff**: a W3C DTCG token system, a shared stylesheet, and 10 high-fidelity,
responsive HTML mockups (mobile-first → desktop), plus the engineering manual to build it in React.

## What to download

**Download the whole folder — every file is part of one system.** Nothing here is throwaway:

```
trip-budget-planner/
├── CLAUDE.md            ← START HERE if you're implementing. The build manual for Claude Code.
├── README.md            ← this file (human orientation)
├── SPEC.md              ← design-system contract + verbatim sample data + art-direction rules
├── tokens.json          ← W3C DTCG design tokens (primitive → semantic, light theme)
├── design-system.css    ← tokens as CSS variables + the component class system (KEEP THIS)
├── index.html           ← launcher: open this first to browse all screens
├── login.html           ← 01 · Login / Register
├── trips.html           ← 02 · Trip list ("My Trips") + first-run empty
├── create-trip.html     ← 03 · Create trip + guided setup
├── balances.html        ← 04 · Balances — who owes whom (the home / gold-standard reference)
├── add-expense.html     ← 05 · Guided expense entry (the hero branching flow)
├── expense-detail.html  ← 06 · Expense detail / "show the math" + receipt states
├── history.html         ← 07 · History — chronological ledger
├── reports.html         ← 08 · Reports (by category / by person)
├── settle-up.html       ← 09 · Settle-up entry
├── states.html          ← 10 · System states gallery (loading / empty / all-settled / error / 403)
└── docs/
    └── screens/         ← per-screen React implementation specs (component tree, state, API, states)
```

## Preview the design

Open **`index.html`** in any browser — it's the launcher that links every screen. Each screen is
responsive: resize the window past ~1024px to see the desktop layout (left side-rail), narrow it to
see the mobile layout (top bar + bottom tabs). `balances.html` is the gold-standard reference.

## Hand it to Claude Code

This repo is structured so an AI coding agent can build it directly:

1. Point Claude Code at this folder. It will read **`CLAUDE.md`** automatically — that's the operating
   manual (recommended stack, the design pipeline, the hard product rules, data model, API contract,
   routes, and a phased build order).
2. **`docs/screens/*.md`** gives a per-screen implementation spec (what components to build, local vs
   server state, which API calls, which states to render, and the validation rules).
3. `tokens.json` + `design-system.css` are the visual foundation — port them into the React app rather
   than restyling from scratch, so the hand-tuned look survives the build.

A good first prompt to Claude Code:
> "Read CLAUDE.md, then scaffold the Vite + React + TypeScript app and build the primitives layer
> (step 2 of the build order). Use design-system.css as the styling foundation and the Greek-trip
> sample data from SPEC.md for fixtures."

## The one binding success criterion

It must **not** look like generic AI-generated UI. The visual direction is **Airbnb-flavoured** (one warm
humanist sans, weight-driven hierarchy, one confident **sunset-coral** accent, calm 12px cards, soft
one-light-source shadows, generous whitespace) with **Apple-HIG restraint governing the ledger** (the
numbers and the answer lead; chrome recedes). All the binding rules — and the DON'T blocklist — live in
`SPEC.md` and `CLAUDE.md` §5. The accent is reversible to a deep teal-green via one token swap.
