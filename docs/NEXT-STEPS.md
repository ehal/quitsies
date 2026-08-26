# What is left — as of 2026-08-21

The app is **live at https://REDACTED-PROD-DOMAIN** and the money math is verified correct against
hand calculations, including the alcohol layer, the payer roll-up, and penny distribution
(€10 across three people → 3.34/3.33/3.33, summing to exactly zero). Backups run, the offsite
copy to Cloudflare R2 is proven end to end, and §10 restores it.

Everything below is what is NOT done. Ordered by what actually matters before the trip
(departure ~26 Aug), not by how interesting it is.

---

## 1. Before the trip — needs the author, not code

### 1.1 Monitoring — DONE 2026-08-25 (heartbeats), Sentry still open

`BACKUP_HEARTBEAT_URL`, `BACKUP_ERROR_URL`, `GC_HEARTBEAT_URL` and the fourth variable this list
never mentioned, `BACKUP_NOTIFICATION_URL` (the offsite copy's shoutrrr sink), are now wired to
three healthchecks.io checks and the three services were recreated. Proven by doing rather than
by reading: the recreated `db-backup` fired its post-backup webhook and logged `OK`, `gc`'s silent
`urlopen` ping landed, and a deliberate `/fail` turned the offsite check red and sent the mail.
See `docs/DEPLOY.md` §11 for what each check does **not** catch — the offsite one is a failure
alarm only, and that is deliberate, not an oversight.

**`SENTRY_DSN` is still empty**, so an unhandled 500 still reaches nobody.

The reason this mattered is not hypothetical: on the first production boot `db-backup` archived an
**empty database** into the daily, weekly and monthly slots at once while logging `SQL backup
created successfully`. That was caught by hand. The next one would not have been.

### 1.2 R2 token locked to the server IP — DONE 2026-08-25

`tbp-offsite-backup` carries an include filter of `REDACTED-VPS-IP/32`. Done AFTER 1.1, which was
the whole point of the ordering: without a heartbeat a broken filter takes the backups down
silently, and with one it fails loudly.

Two checks before saving, because this failure mode hides: the egress IP was read from inside the
`offsite-backup` CONTAINER as well as from the host (both `REDACTED-VPS-IP` — it is the container
that talks to R2), and a real `backup` run afterwards uploaded and listed the existing archives.
If the VPS ever changes address, this filter has to move with it. See `docs/DEPLOY.md`.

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

### 1.6 Housekeeping — DONE 2026-08-25

Two test trips were disabled, not one: **«Test trip»** (id 1) and **«Тест Клод»** (id 2). Both
were solo — the owner was their only member — which is what distinguished them from the two live
trips, **«Гомель бичез»** (id 3, four members) and **«Corfu trip»** (id 4, three members), which
were left alone.

Done through `apps.audit.services.disable` rather than the ORM, so each one is an ordinary audited
soft-delete with an actor and a reason and can be restored: audit rows 75 and 76,
`disable | trips.trip | actor 1`.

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

> **Superseded by `docs/EMAIL-PLAN.md` (2026-08-26).** The shape below (Option A / Option B, and
> "do not do either before the trip") still holds; the plan adds the three traps that make Option B
> a week rather than a settings flip — the flip alone signs every existing account out — and
> corrects one detail: `POST /api/auth/password/reset/` does not 500 because of the missing SMTP
> sender. It 500s earlier, on `NoReverseMatch` for `password_reset_confirm`, so adding an
> `EMAIL_BACKEND` does not fix it. Measured, not inferred.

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

## 4. Phase 2 backend — what landed, the wire contract, and the two holes left open on purpose

Ф2 («отдельные блюда» + the rewritten expense form) split into a backend half and a frontend half.
The backend half is done and lives on `phase-2-expense-form-v2`, **not yet merged**. It closed one
thing the app could not express at all before:

**A participant can now have their own dish on a shared bill.** Clearing someone's «ел» used to
mean "she pays nothing" — the only two options were *split with everyone* or *nothing*. There was
no third answer for the real taverna case: she did not share the table's food, she ordered her own
plate. That third layer now exists end to end:

- the engine takes `personal_items` and charges each one **whole** to its owner. The bill
  partitions into three layers (`food + alcohol + personal == total`), and the dish is the one
  thing that never goes through the Hamilton allocator — see `ENGINE.md` and CC-73..CC-78. The
  flagship arithmetic the brief names, `108.00/5 + 24.40 + 54.00/2 == 186.40`, is a pinned test;
- `PersonalItem` is the 4th child relation on an expense, added by migration `0008` alongside
  `Expense.hidden_from_feed` (it was authored as `0007` and renumbered when Ф6 landed its own `0007`
  in the same app — two heads that git merges silently, see PHASE-2-NOTES §6). Purely additive: existing expenses have zero dish rows, which the
  service maps to an empty tuple, so **every historical bill re-splits to byte-identical shares**;
- the service bridge threads dishes through create, edit (full replace), the audit before/after
  snapshot, and the idempotency payload hash — that last one deliberately, because a same-key
  resubmit that only corrects a dish must be a 409, not a silent replay of the original bill.
  That exact bug has shipped in this codebase once before, for `title`;
- `hidden_from_feed` supports the undo toast. `DELETE /api/expenses/{id}/` takes an optional
  `hide_from_feed: true` alongside the reason, so a record un-done one second after writing it is
  soft-deleted with a system reason **and** dropped from the history feed — it is noise, not
  history. Its audit row is written as usual, and restoring the expense clears the flag in the
  same save. An ordinary soft-delete leaves the flag false and keeps appearing struck-through
  with its restore button, exactly as today. One additive boolean, no join, no N+1.

  **The flag is a request, not a command**, and the service is what decides. `disable_expense`
  honours it only when the actor **wrote** the expense *and* it was created inside
  `UNDO_HIDE_WINDOW` (2 minutes — generous against the 5-second toast, a slow network and a
  retry). Anything else is silently downgraded to an ordinary *visible* tombstone; the DELETE
  still returns 204, because a client asking for something it may not have should still get its
  delete. The rule lives in the service, not the view, so no future caller can route around it.

  This is a tamper-evidence rule, not a permissions nicety. There is no audit read API (below),
  so the struck-through row **is** the group's only evidence that a bill was deleted. An
  unrestricted flag would have let any member erase any member's expense from every surface the
  app has, which is precisely what "soft-delete only, with actor + reason" exists to prevent.

- **An undone bill stays reachable to the person who undid it.** `GET /api/expenses/?…&include_hidden=1`
  re-admits the requester's **own** hidden rows and nobody else's; the default and every other
  member's view are untouched. Without it the undo would be permanently destructive the moment the
  toast unmounts — `list` excludes the row, `retrieve` 404s because it is disabled, and no audit
  read API exists, so the only way back was Django admin. No UI consumes the parameter yet; it
  exists so the data is recoverable rather than orphaned.

### 4.1 The dish wire key is `person`, not `member_id` — read this before writing `dto.ts`

The Ф2 brief writes the dish owner as `member_id`. The implementation deliberately does not, and
until now that decision lived in one field docstring in `backend/apps/expenses/serializers.py` —
the right place to record it and the wrong place to discover it. The frontend half is written
against the brief, so the contract belongs here, in full:

```
request    personal_items?: [ { person: number, title?: string, amount: string } ]
response   breakdown.personal_component: string            // ALWAYS present, "0.00" when no dishes
response   personal_items: [ { person, title, amount } ]   // ALWAYS present, [] when no dishes
```

**`person` is the key.** Not a matter of taste: the composite payload already spells "a person on
this bill" exactly one way — `participations[].person` — and `payments[].payer` differs only
because a payer is a different *role* on the same bill, not a different kind of id. A third
spelling for the same number in the same body would be its own trap. `member_id` is
design-document shorthand for "one of the trip's members"; no endpoint in this API has ever had a
field by that name. `title` is display-only (max 120 chars, optional, blank allowed, defaults to
`""`) and never enters the money path. Both `amount` fields are decimal **strings**, like every
other money field on the wire.

What makes this worth a section rather than a footnote is that the two halves fail differently,
and one of them fails silently:

- **Emitting `member_id` on the request** is caught — `person` is a required serializer field — but
  it comes back as a *DRF field-shaped* 400 (`{"personal_items": [{"person": ["This field is
  required."]}]}`), not the uniform `{code, detail}` the form knows how to route. `fieldToStep`
  has cases for `total`, `participations`, `alcohol` and `payments` and nothing else, so the user
  gets the generic banner «Не удалось сохранить расход» on a bill that looks perfectly valid on
  screen, with nothing pointing at the dish.
- **Reading it back under the wrong name is invisible.** `frontend/src/api/dto.ts` has no dish
  types at all yet — `ExpenseDetail` declares neither `personal_items` nor
  `breakdown.personal_component` — and zod **strips every key it was not told about** (dto.ts says
  so itself). There is no OpenAPI snapshot test comparing the two sides. So right now every dish
  the backend returns is thrown away at the parse boundary without a warning, and a schema that
  declares `member_id` would throw away the owner id exactly the same way: the money would still
  be right, the total would still reconcile, and the screen would simply not know whose plate it
  was.

So: `person`, three keys, money as strings. Add the two response fields to `ExpenseDetail` in the
same change that adds the request rows — a detail screen that parses one half of the contract
shows a total that does not match the parts it renders.

### 4.1.1 LIVE MISMATCH with Ф3 — the dish row will silently never render until this is settled

Ф3 shipped the expense-card row «Отдельно: Юля — €24.40» and declared the field it feeds from as
**`ExpenseDetail.personal_line_items`** in `frontend/src/api/dto.ts`. The backend built here emits
**`personal_items`**. The owner key is already agreed — Ф3's schema accepts both `person` and
`member_id` — so *only the array's name* differs.

That one word is enough to lose the feature with no signal at all. zod strips unknown keys silently and
Ф3 declared the field `.optional()`, so a server sending `personal_items` produces a card with no dish
row, no console error and no failing test. This is precisely the failure mode §4.1 above warns about,
except it is now between two branches rather than between the brief and the code.

**Recommended resolution: rename on the Ф3 side to `personal_items`.** Not a matter of taste — it is
four occurrences there (`dto.ts`, `ExpenseDetailPage.tsx`, two in its test) against 101 here (18
production, 83 test), and Ф3's own handover notes say «канонической формой владеет Ф2». The Ф2 branch
deliberately does not touch `dto.ts`: that file arrives from master, and editing another phase's file
from a feature branch is how two sessions overwrite each other.

Whoever performs the final merge owns this decision. Until it is made, treat the dish row as unshipped
regardless of what either branch's tests say — both are green, and both are green about different things.

### 4.2 Every pre-deploy `Idempotency-Key` now hashes differently — retire them at deploy time

`personal_items` was added to the idempotency canonical blob **unconditionally**, so the sha256 of
every payload changed — including bills with no dishes, whose canonical dict now simply carries an
empty `personal_items` member. The inclusion is deliberate and stays: a same-key resubmit that
corrects only a dish must be a 409, not a silent replay of the original bill, and that exact bug
has already shipped in this codebase once, for `title`. What was not written down is the
deploy-day edge it creates.

An `IdempotencyKey` row reserved **before** the deploy stores a hash computed by the old code. A
client that retries that same submit **after** the deploy sends a byte-identical payload, the new
code hashes it differently, and the mismatch branch fires: a **409
`IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`** where that client is entitled to a 200 replay. It stays that
way until the row ages out — the `gc` service sweeps at `GC_RETENTION_DAYS`, default **30 days**.

The blast radius is genuinely small. `AddExpensePage` mints a key per submit *attempt* and clears
it on success, so the only client holding a stale key is a form left open across the deploy after
a failed submit — one person, one screen, and a page reload mints a fresh key. It is recorded
because it is unreadable from the outside: a 409 on a payload that really is identical looks like
a bug in the dedupe rather than version skew, and whoever debugs it will not think of the hash.

**Mitigation — sweep the reservations as part of the deploy,** once the new image is up (the `gc`
container's entrypoint is the sweep loop, so override it exactly as `DEPLOY.md` does for the
dry run):

```bash
# cutoff = now, so every reservation that exists is retired
$COMPOSE run --rm --entrypoint sh gc -c \
  'python manage.py cleanup_idempotency_keys --days 0'
```

It touches nothing but the dedupe table — the FK runs `key -> expense` with `PROTECT`, so deleting
a key can never reach the ledger. One caveat that decides *when* to run it: a key deleted out from
under a client whose create actually succeeded turns that client's retry into a **second expense**
instead of a replay — the opposite failure, and the worse one. Run it while nobody is mid-entry.
Before the trip that is trivially arranged; during it, `--dry-run` first and pick a quiet hour.

### 4.3 There is no audit read API — the edit trace exists and nobody can see it

Every create, edit and disable writes an append-only `AuditLogEntry` with the actor, the reason,
and a full before/after of the expense and its children. That has been true since v1 and phase 2
extended it to cover dishes. What has never existed is any way to **read** it: `backend/apps/audit/`
has `models.py`, `managers.py` and `services.py` and no `serializers.py`, no `views.py`, no
`urls.py`. Nothing is routed. The trace is real, tamper-evident, and invisible.

This matters most for the thing phase 2 just built. The brief asks that an undone record "leave a
trace in the edit history" — the trace is written, but the app has no screen that could show it, so
from the user's side the row simply disappears. Same for an edit: the confirm sheet demands a
reason, stores it faithfully, and then nobody can ever read it back without opening Django admin.

The work is a read-only viewset scoped by trip membership plus a screen. The one design decision
worth making before writing code: the audit rows are keyed by target type + id, so a per-expense
history is a cheap query, but a **trip-wide** feed of "who changed what" wants either a
denormalized trip column or a join — and `HistoryRow.tsx` already optimistically reads
`deleted_by_name` / `delete_reason`, fields the backend has never emitted, which would be an N+1
across the 50-row cursor page if answered naively.

### 4.4 `AMBIGUOUS_MULTI_PAYER_NETTING` is newly reachable — bills that used to net fine can now reject

The engine refuses to decompose a single expense whose per-payer balances have **two or more
creditors AND two or more debtors** at the same time: with both sides plural there is no unique
debtor→creditor assignment, and any choice invents an edge between two people who never directly
transacted (the CC-50 anti-feature, applied inside one bill). Until Ф2 this was hard to hit in
practice, because an evenly-shared bill pushes everyone's charge toward the middle.

A dish breaks that symmetry, and the mechanism is worth understanding because it is not obvious.
A dish does not only add a charge to its owner — it **shrinks the shared food for everybody else**.
So a co-payer whose contribution comfortably covered their old share can find that same fixed
payment now overshooting their reduced one, which flips them from debtor to creditor. The worked
case in the tests: €120.00, four people, paid €108.00 + €12.00. With no dish everyone is charged
€30.00 — one creditor, three debtors, unique decomposition, accepted. Add one person's €90.00 dish
and the shared food collapses to €30.00 across the other three, €10.00 each; the €12.00 co-payer is
now €2.00 in credit, so there are two creditors and two debtors, and the bill is rejected with a
400 the group will read as "the app broke". That is a real restaurant bill, not a contrived one.

There is a test pinning it deliberately, so it is known behaviour rather than a trip-time surprise.
The form does already have a sentence for the code and does route focus back to the payer step —
«Несколько должников и несколько получателей — упростите, кто кому платит, и повторите.» But that
copy was written when the state was practically unreachable, and it describes the *shape* of the
problem rather than the cause: nothing in it hints that removing the dish, or having one person pay
the whole bill, is what unblocks the entry. Worth a sentence that names the way out, and worth
checking it survives the v2 form rewrite — the error-code → section routing is one of the things
that must be carried over rather than reinvented. The real fix is v2's multi-payer netting, which
arrives with `simplify_debts` and is explicitly out of scope for v1.

### 4.5 The `DISH` error step has copy but nowhere to render it — the v2 form must ship both halves

The three dish guard codes now route: `DOMAIN_CODE_TO_STEP` maps `PERSONAL_ITEM_NOT_POSITIVE`,
`PERSONAL_ITEM_UNKNOWN_PERSON` and `PERSONAL_EXCEEDS_TOTAL` to a `"DISH"` step, and each has a
Russian sentence in `stepMessageFor`. The step is named rather than lettered on purpose: the
letters are positional anchors, the dish section sits between «Ели» and «Алкоголь», and every
letter below it would shift the day the section appears.

**Neither half is rendered yet, and the routing is what makes that a trap.** `stepError` is
consumed in exactly one place — `stepError?.step === "G"` — so no non-G step draws its own message,
and no `[data-step="DISH"]` element exists, which makes `safeScrollToStep("DISH")` a documented
no-op. Now that the codes resolve to a step, `onSurveyError` takes the `setStepError` branch
instead of `setBannerError`: for these three codes the result would be **silence** where a generic
banner used to appear. Nothing is reachable today — `personal_items` appears nowhere in
`frontend/src` outside `fieldToStep`, so the form cannot emit a dish and the engine cannot raise
these codes — but the v2 rewrite must land the anchor and the render **in the same change** as the
dish section, or it ships an error that says nothing at all.

While there: `message: ui.detail || stepMessageFor(ui.code)` means the server's English `detail`
(always set by `custom_exception_handler`) wins over the Russian copy whenever both exist. That
precedence is deliberately pinned — `EditExpensePage.test.tsx` asserts the English
«sum(payments) must equal expense total» renders verbatim inside `[data-step="G"]` — so flipping it
is a decision for the rewrite, not a surgical fix: either the server sends localisable codes only,
or `stepMessageFor` wins whenever it has a specific sentence. Steps A/B/E/F already have the same
unrendered condition, so this is a pre-existing gap the dish section merely makes visible.

---

## 5. Product / backend follow-ups (not trip-blocking)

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

## 6. Done — do not redo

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
