# What is left — as of 2026-08-21

The app is **live at https://REDACTED-PROD-DOMAIN** and the money math is verified correct against
hand calculations, including the alcohol layer, the payer roll-up, and penny distribution
(€10 across three people → 3.34/3.33/3.33, summing to exactly zero). Backups run, the offsite
copy to Cloudflare R2 is proven end to end, and §10 restores it.

Everything below is what is NOT done. Ordered by what actually matters before the trip
(departure ~26 Aug), not by how interesting it is.

---

## 1. Before the trip — needs the author, not code

### 1.1 Monitoring is not wired — this is the real gap

`BACKUP_HEARTBEAT_URL`, `BACKUP_ERROR_URL`, `GC_HEARTBEAT_URL` and `SENTRY_DSN` are all empty in
`/opt/tbp/.env`. A backup job that quietly **stops running** produces no logs to look wrong, so
today nothing would notice.

This is not hypothetical: on the first production boot `db-backup` archived an **empty database**
into the daily, weekly and monthly slots at once while logging `SQL backup created successfully`.
That was caught by hand. The next one will not be.

- Sign up at healthchecks.io (free, no card), create three checks, paste the ping URLs into
  those three variables, then `docker compose … up -d db-backup gc offsite-backup`.

### 1.2 Then, and only then: lock the R2 token to the server IP

The token `tbp-offsite-backup` has no client-IP filter. Adding one (Cloudflare → R2 → API tokens →
edit → Client IP Address Filtering → `REDACTED-VPS-IP`) makes a leaked token useless anywhere else.

**Do this only after 1.1.** Without a heartbeat, an IP filter that breaks takes the backups down
silently — a worse failure than the one it prevents.

### 1.3 Invite the other five people

`/trips/:id/members` → create an invitation. The token travels in a POST body, never a URL, so it
does not land in an access log. Each person opens `/invite/:token` and claims their person.

### 1.4 Everyone installs the PWA from `REDACTED-PROD-DOMAIN`

An installed PWA is bound to its install origin. Installing from the old ngrok tunnel gives a
**different app** that will point at a laptop that is not running. Send the real link.

### 1.5 Re-run the restore rehearsal once there is real trip data

`ssh root@REDACTED-VPS-IP 'cd /opt/tbp && bash docker/restore-rehearsal.sh'`

It passes today against a small ledger. Re-run it a day or two into the trip, when there are real
expenses and receipts — that is the run that proves content rather than mechanism.

### 1.6 Housekeeping

- Delete the test trip **«Тест Клод»** (trip id 2) — it was created during the UX pass and has two
  expenses and a settlement in it.

---

## 2. UX found during the 2026-08-21 pass and deliberately NOT fixed

The pass fixed wrong labels, data loss, Russian grammar, leaked implementation text, the 40px step
gutter, contrast and touch targets (commits `81652cc`, `a888d75`). These are the ones left.

### 2.1 No dark mode — the biggest one

`prefers-color-scheme` appears in **none** of the app's CSS rules. A phone on dark mode gets a
full-brightness white screen. The concrete scenario this app was built for is entering a dinner
bill in a taverna at night.

Not a fix — a piece of work. The palette is already tokenised (`frontend/tokens.build.json` →
Style Dictionary → `src/styles/tokens.css`), so the shape is: add a dark set of the same token
names under `@media (prefers-color-scheme: dark)`, and audit the hand-written colours in
`design-system.css` that bypass tokens.

### 2.2 Only two of four person chips fit per row at 390px

Reclaiming the 40px step gutter helped but did not solve it: a chip is `avatar + full name`, which
is simply wide. Fitting three would mean a more compact chip (initials-only until selected, or a
two-column list). That is a redesign of the component, not a tweak.

### 2.3 The add-expense form is 2.8 screens tall

Seven sections when alcohol is on, with the same four people listed three times (участвует / ел /
пил). Correct per the domain model, heavy on a phone. Worth considering: collapse «Кто ел?» when it
equals «Кто участвует?» (the common case) and reveal it on demand.

### 2.4 Smaller, unambiguous

| Where | What |
|---|---|
| Balances | The heading says «Участники» but lists only **payers** — someone who settles through a partner is absent. Rename to «Плательщики» or show dependents folded under their payer. |
| Reports | The same two rows render twice: chart legend, then table. Pick one. |
| Settle dialog | Says "this is only a ledger entry, not a transfer" **twice**, in two different sentences, back to back. |
| Trip creation | A 48px `€` badge sits next to a select whose own text already reads «EUR — Евро (€)» — 60px of a 343px row for a duplicate. |
| Trip creation | Copy says a person "встанет под своим плательщиком **справа**" — there is no right-hand column on a phone. |
| Trips list | «Создать поездку» is right-aligned and floats between the heading and the list; the primary action on an empty screen should not be the hardest thing to hit. |
| `/trips/new` | All five bottom-nav links point at `/trips`, including «Добавить расход» — the bar looks functional and is not. Hide or disable it where there is no trip context. |
| Add-person button | Its accessible name is «Добавить человекабез аккаунта» (label + hint concatenate). Visually fine; add an `aria-label`. |
| Forms | Field errors carry `role="alert"` (announced on appearance) but no `aria-describedby`, so tabbing back to a field does not re-read why it is invalid. |
| Alcohol lines | The «По объёму» / «Поштучно» segmented control has no `aria-pressed`, so which mode is active is invisible to assistive tech. |

---

## 3. Open registration has no email verification — close it before the app is public

**State today, verified in the code:** `ACCOUNT_EMAIL_VERIFICATION = "none"`
(`backend/config/settings/base.py`). Anyone who reaches `/register` gets an account immediately,
with an address nobody proved they own. The only brake is the DRF throttle
`"register": "20/hour"` per IP.

For the trip itself this is fine — the URL is not published and an account with no invitation sees
nothing. It stops being fine the moment the address is shared anywhere: junk accounts accumulate in
the ledger database, addresses that belong to other people get bound to accounts, and there is no
way to reach a user (no password reset that means anything) because no address is confirmed.

**The dependency that makes this more than a one-line change:** production has **no e-mail sender
at all**. `backend/config/settings/prod.py` sets no `EMAIL_BACKEND`, `EMAIL_HOST` or
`DEFAULT_FROM_EMAIL`, so Django falls back to SMTP on `localhost:25`, which does not exist in the
`web` container. Flipping the allauth setting today would not add a confirmation step — it would
**break registration outright**, because the confirmation mail can never be sent. Dev is unaffected
(`EMAIL_BACKEND = console` in `settings/dev.py`).

### Two ways to close it — pick one

**Option A — invitation-only (no e-mail infrastructure needed).**
Disable self-service registration and make `/invite/:token` the only way an account comes into
existence. This matches what the product actually is: a private ledger for a group that already
knows each other. It removes the spam vector completely, costs no third-party dependency, and is
the smaller change. Sketch:

- remove/guard the `register` endpoint (dj-rest-auth `RegisterView`) behind a valid invitation
  token, so an account can only be created while redeeming one;
- the register tab in `AuthPage.tsx` goes away, or explains that you need an invitation link.

**Option B — real e-mail verification (needed anyway if the app goes public).**
In this order, or it breaks:

1. Add a transactional sender (Resend / Postmark / SES / Mailgun — all have a free tier at this
   volume) and wire `EMAIL_BACKEND`, `EMAIL_HOST`, `EMAIL_HOST_USER`, `EMAIL_HOST_PASSWORD`,
   `EMAIL_PORT`, `EMAIL_USE_TLS`, `DEFAULT_FROM_EMAIL` into `settings/prod.py` from `.env`.
   Add SPF/DKIM records on `REDACTED-PROD-DOMAIN` or the mail lands in spam and the whole thing is theatre.
2. Verify a send actually works from the container **before** touching allauth.
3. Then set `ACCOUNT_EMAIL_VERIFICATION = "mandatory"` and confirm the login path still behaves
   for an unverified account (allauth blocks login until confirmation — check the SPA surfaces that
   as a readable state, not a bare 400).
4. Tighten `"register"` from `20/hour` while you are there; with verification in place the rate can
   be much lower.

**Recommendation:** Option A now — it is smaller, needs nothing external, and fits a private trip
ledger. Option B when the app is genuinely public, at which point verification, password reset and
invitation delivery all want the same sender anyway.

**Do not do either before the trip.** Both touch the authentication path, five of the six people
have not signed in yet, and a registration flow that breaks abroad has no workaround.

---

## 4. Product / backend follow-ups (not trip-blocking)

- **Alcohol line names are not stored.** The input was removed because `AlcoholLine` is
  `kind/unit_price/qty` with no name column. If line names are wanted («Ouzo, графин»), it is an
  additive nullable column + serializer field + a place to render it. `line.name` still exists in
  the reducer, ready.
- **An expense that includes a since-removed participant cannot be edited.**
  `ExpenseWriteSerializer` builds its allow-list from `trip.persons` (active only). Mostly closed
  by the `PERSON_IN_LEDGER` guard; the honest fix widens the allow-list on the EDIT path to the
  union of active persons and the persons already on that expense. See
  `docs/reviews/2026-08-20-full-project.md`.
- **`Category.supports_alcohol` is read live by the engine, not snapshotted per expense.** Turning
  it off once expenses exist is refused (`CATEGORY_ALCOHOL_LOCKED`) rather than made safe. The
  CC-23-consistent fix is an `is_food` column on Expense, backfilled.
- **Editing an expense re-freezes the payer overlay as of now** (a locked CONTEXT decision). With
  UX-05 making the overlay editable, fixing a typo really can re-key a bill's roll-up. The edit
  confirm sheet says so in one sentence.

---

## 5. Done — do not redo

- Server, domain, TLS for three hostnames, one origin with apex/www redirecting into it.
- HSTS raised to a year (`31536000`) after real browser use — this is a one-way door, already
  walked through.
- Backups: nightly dump, encrypted offsite copy to R2, rehearsed restore, `$5` Cloudflare budget
  alert on account-wide spend.
- Two startup races fixed: `gc` and `db-backup` each waited only on Postgres, which is healthy long
  before `web` has migrated (`0861eda`, `0d1015c`).

### Two traps worth remembering

- **`frontend/src/styles/tokens.css` is a build artefact.** The frontend Dockerfile runs
  `npm run tokens && npm run build`, so Style Dictionary regenerates it from
  `frontend/tokens.build.json` before every build. Editing the generated file is a no-op in
  production — a contrast fix shipped that way and had to be redone at the source.
- **Verify a deploy by grepping the built bundle inside the container**, not by reloading the page.
- **Never `docker compose down -v`** — `caddy_data` holds the three Let's Encrypt certificates, and
  losing it means re-issuing against a rate limit.
