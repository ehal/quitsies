# Pitfalls Research

**Domain:** Shared-expense / split-the-bill tracker (group trip ledger, "who owes whom")
**Researched:** 2026-05-30
**Confidence:** HIGH (money/rounding/netting math + DRF/Django mechanics verified against Python docs, DRF docs, and Splitwise production feedback threads; product/scope pitfalls drawn from this project's own brief)

> This file is the seed for the backend test matrix. Every invariant below (marked **INVARIANT**)
> must become an assertion. Every "warning sign" is a candidate test or property check.

---

## The Invariants (the test suite MUST enforce these)

These are the load-bearing correctness guarantees. State them once, assert them everywhere.

- **INV-1 (shares sum to total):** For any expense, `sum(per-individual share) == expense.total` exactly, in minor units (cents). No cent lost, none created.
- **INV-2 (sub-split conservation):** `food_component + alcohol_component == bill_total`, and within each component the per-person shares sum to that component exactly.
- **INV-3 (payments balance the bill):** `sum(payer amounts) == expense.total`. A 1..N multi-payer expense whose payments don't sum to the total is invalid input, not a thing to silently absorb.
- **INV-4 (global zero-sum):** Across a trip, `sum(all payer balances) == 0` at all times — after every create, edit, and soft-delete. Money is conserved; the group as a whole owes itself nothing.
- **INV-5 (pairwise antisymmetry):** `net(A→B) == -net(B→A)`. The "who owes whom" matrix is antisymmetric; there is exactly one number per unordered pair.
- **INV-6 (determinism):** The same set of expenses always produces the same balances and the same penny assignment, regardless of insertion order, process, or machine. Re-running recompute is idempotent.
- **INV-7 (recompute == incremental):** Balance obtained by full recompute from the immutable log equals the running balance. (Make recompute the single source of truth; treat any cached balance as derived.)
- **INV-8 (soft-delete neutrality):** A soft-deleted expense contributes **zero** to all balances, yet remains fully visible in history and audit, and is fully reversible.

---

## Critical Pitfalls

### Pitfall 1: Float for money

**What goes wrong:**
Amounts stored or computed as IEEE-754 `float` (Python `float`, JS `number`, or a Django `FloatField`). `0.1 + 0.2 != 0.3`; `250 / 3` becomes `83.33333333333333`; sums of shares drift by fractions of a cent and INV-1/INV-4 silently break. The classic symptom: balances that should net to 0 net to `-0.00000000004`.

**Why it happens:**
Floats are the path of least resistance — `JSONField`, JS frontend math, `FloatField` in a model, or doing arithmetic on the serialized JSON number. Django's `DecimalField` *deserializes to `Decimal`*, but a careless serializer or any frontend computation re-introduces float.

**How to avoid:**
- Backend money type is `Decimal` end to end. Model fields = `DecimalField(max_digits=…, decimal_places=2)` (or store integer **minor units** — cents — which is even safer for arithmetic).
- Do all split/round math in integer cents or `Decimal`, never `float`. Set a per-process `decimal` context with enough precision (e.g. 28 digits) for intermediate division.
- **Serialize Decimals as strings**, not JSON numbers. In DRF set `COERCE_DECIMAL_TO_STRING = True` (the default) so `Decimal("83.33")` goes over the wire as `"83.33"`, and JS never parses it into a lossy float.
- The frontend must **not** compute money. It displays server-computed values and sends user-entered amounts as strings. The server is the only calculator.

**Warning signs:**
A `FloatField` anywhere near money; `float(...)` casts in calc code; JSON responses with bare-number money fields; a test where `sum(shares)` is asserted with a tolerance (`abs(diff) < 0.01`) instead of `==` — tolerance assertions are a confession that drift exists.

**Phase to address:** Data model phase (field types) + Calc-engine phase (arithmetic). Add a lint/test that greps for `FloatField` and `float(` in the money modules.

---

### Pitfall 2: Rounding drift — shares don't sum to the total

**What goes wrong:**
`250 / 3 = 83.333…`; round each to `83.33`; sum = `249.99`. One cent vanished (or, rounding up, a phantom cent appears). Over a trip this accumulates and INV-1 fails. Splitwise's own feedback threads document this exact class of bug — "amounts owed are not deterministic, the numbers change when re-entering the same values," and inaccuracy when share counts are large.

**Why it happens:**
Naive per-share rounding done independently, with no reconciliation step. Each share is rounded in isolation; nobody owns the leftover cents.

**How to avoid:**
Use **largest-remainder (Hamilton) allocation** (already a Key Decision):
1. Work in integer minor units. `base = total_cents // n` for each share (floor of the exact share).
2. `remainder = total_cents - sum(floors)` — this is how many cents are still unallocated (always `0 <= remainder < n`).
3. Distribute the `remainder` extra cents, one each, to the shares with the **largest fractional parts** (the ones that lost the most to flooring).
4. By construction `sum(allocated) == total_cents`. INV-1 holds *exactly*, for free.

For weighted splits (e.g. a couple counts as a payer with multiple participants rolling up), apply largest-remainder on the weighted floors. Round **once, at the end**, on the final per-person amount — never round intermediate sub-results (Splitwise's suggested fix was literally "carry extra decimals and round only at the summary").

**Warning signs:**
Rounding inside a loop before summing; `round()` / `quantize()` applied to intermediate values; a test for `100.00 / 3` that doesn't assert the exact triple `(33.34, 33.33, 33.33)` and that they sum to `100.00`; "random pennies" complaints in manual testing.

**Phase to address:** Calc-engine phase. This is THE core algorithm — build and test it before any UI.

---

### Pitfall 3: Non-deterministic / unfair tie-breaking in remainder allocation

**What goes wrong:**
When several shares have equal fractional parts and there are fewer leftover cents than tied shares, *which* shares get the extra cent is ambiguous. If the order depends on a `set`, dict hash order, DB row order without `ORDER BY`, or float comparison, the result is non-deterministic: the same expense computes differently across runs/machines, breaking INV-6 and the "numbers change when I re-enter them" complaint surfaces again. It's also an unfairness/perception bug — the same person silently always eats the extra cent.

**Why it happens:**
Developers think the allocation is "obviously" deterministic and never pin the tie-break. Python `set`/`dict` iteration and unordered querysets feel stable in dev and aren't.

**How to avoid:**
Define an explicit, total, deterministic tie-break key and document it. Recommended: sort candidates by `(fractional_part DESC, participant_id ASC)` — a stable secondary key on a stable identifier (the person's primary key or a fixed seat order), never on name (names collide / change) or insertion timestamp (can tie). Make the allocation a pure function of `(total, ordered list of weights)` and test it with a fixed input → fixed output.

**Warning signs:**
Iterating a `set`/`dict`/unordered queryset in the allocator; tie-break on a non-unique field; a property test that fails intermittently; allocation output that differs when you shuffle the input list.

**Phase to address:** Calc-engine phase. Add a property-based test: shuffle inputs → identical output.

---

### Pitfall 4: ROUND_HALF_EVEN vs ROUND_HALF_UP confusion (and why it mostly doesn't matter here)

**What goes wrong:**
Python's `Decimal` default context rounding is **ROUND_HALF_EVEN** (banker's rounding): `Decimal("2.5").quantize(Decimal("1"))` → `2`, not `3`. A developer expecting "round half up like school" gets surprising single-cent differences and assumes a calc bug. Worse: mixing `round()` (which is banker's in Python 3) with `Decimal.quantize` (context-dependent) gives inconsistent results across the codebase.

**Why it happens:**
The default is silent and surprising; `round()` and `quantize()` disagree; tutorials show both.

**How to avoid:**
With largest-remainder allocation (Pitfall 2) you should be **flooring then distributing**, so half-rounding mode barely arises — that's a feature, prefer it. Where you *do* quantize (e.g. parsing a user-entered amount to 2 dp, or computing an alcohol component), pick **one** mode explicitly and pass it every time: `value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)`. Document the choice. Never rely on the default context. Do not use builtin `round()` for money.

**Warning signs:**
Bare `.quantize(Decimal("0.01"))` with no `rounding=` argument; use of `round()` on money; a test like `assert quantize("0.005") == "0.01"` that fails because the default gave `0.00`.

**Phase to address:** Calc-engine phase.

---

### Pitfall 5: Netting double-counting / sign errors (the canonical P1↔P3 cancel breaking)

**What goes wrong:**
The validated netting example must hold: Day 1 Женя pays → Толя & Тимофей each owe Женя 100; Day 2 Тимофей pays → Женя & Толя each owe Тимофей 100. Net: **Женя ↔ Тимофей cancel to 0**, Толя owes Женя 100 and Тимофей 100. The bug classes that break this:
- **Sign error:** treating "paid" and "owed" with the same sign, so a payer's own share isn't credited back and they appear to owe themselves. (In the brief's split example, the payer Тимофей's own 50 share must net out so he's owed 200, not 250.)
- **Double counting:** adding a payer's contribution to the group pot *and* still charging them their share without offsetting — the pot ends up larger than the bill.
- **Gross instead of net:** showing every individual transfer ("A owes B 100, B owes A 100") instead of the single netted figure (0). The user explicitly wants pairwise *net*.

**Why it happens:**
Per-person ledger entries with inconsistent sign conventions; computing balances as a sum of gross debts rather than `paid − owed` per economic subject; forgetting the payer is also (usually) a participant.

**How to avoid:**
Model each **payer (economic subject)** with a single signed balance: `balance = Σ(amounts they paid) − Σ(shares rolled up to them)`. Positive = is owed; negative = owes. Then the pairwise "who owes whom" is derived from these balances (for the simple v1, pairwise net = the net obligation between each pair given the balances). Assert INV-4 (`Σ balances == 0`) and INV-5 (antisymmetry) after every operation. Encode the worked example (split: Тимофей owed 200; netting: Женя↔Тимофей = 0, Толя owes 100+100) as fixture tests — they are the acceptance criteria.

**Warning signs:**
A balance that doesn't net to 0 across the group; a payer who appears to owe themselves; the netting fixture producing 250 instead of 200, or showing two opposing 100s instead of 0; using absolute values anywhere in balance math.

**Phase to address:** Calc-engine / settlement phase. The two brief examples are mandatory regression tests.

---

### Pitfall 6: Payer-overlay edge logic (dependent vs payer participation)

**What goes wrong:**
The "settled_by" overlay (each individual has a payer; default self) creates non-obvious cases that naive code mishandles:
- **Dependent participates, payer does not:** wife eats, husband (her payer) skips the meal. Her share must still roll up to him even though he's absent from the participant set. A bug here drops her share or wrongly excludes the couple.
- **Payer participates, dependent does not:** husband eats, wife opts out — only his share counts; her absence must not zero his.
- **Payer is also a participant:** the common case — must not be double-charged or have his own-payment cancel his own share incorrectly (ties into Pitfall 5 sign handling).
- **Solo / everyone-for-themselves:** `settled_by = self`; roll-up is identity. Must not special-case couples and break solos.
- **Reconfiguring the overlay mid-trip after expenses exist:** changing who-pays-for-whom retroactively silently rewrites historical balances and contradicts the immutable-ledger promise.

**Why it happens:**
Devs model couples directly instead of the general individual+overlay decision; participation (per-individual) and settlement (per-payer) get conflated into one set.

**How to avoid:**
Keep **two distinct concepts**: *participation* (per-individual: did this person take part in this expense?) and *settlement* (the overlay: whose balance does this person's share land on?). Share is computed per participating individual, then rolled up to `individual.settled_by` for *that trip*. The overlay is trip-scoped config; never assume payer ∈ participants or vice versa.
For mid-trip reconfiguration: either **freeze the overlay** once expenses exist, or treat a change as a new audit-logged event that only affects expenses *after* the change (snapshot the overlay onto each expense at creation time — strongly recommended, and it makes recompute deterministic regardless of later config edits).

**Warning signs:**
Code that iterates "couples"; an assumption that the payer is in the participant list; a share that disappears when a payer opts out; balances changing for past expenses when you edit trip config.

**Phase to address:** Data model phase (snapshot overlay onto expense) + Calc-engine phase (roll-up). Test matrix must include all four participation/settlement permutations.

---

### Pitfall 7: Alcohol sub-split edge cases

**What goes wrong:**
The food/alcohol split (alcohol on drinkers, food = total − alcohol on eaters) has degenerate inputs that crash or silently miscompute:
- **Alcohol > 0 but no drinkers selected:** division by zero, or alcohol cost vanishes, or it silently falls onto eaters — INV-2 broken.
- **Alcohol component ≥ bill total:** food component becomes 0 or negative; eaters charged a negative share.
- **Drinkers who didn't eat / eaters who didn't drink:** the two sets are independent; a drinker who skipped food must owe only alcohol, an eater who didn't drink only food. Conflating "participants" into one set charges everyone for both.
- **Everyone drank / nobody drank:** nobody-drank with alcohol entered = contradiction; everyone-drank should reduce to a normal split of the whole bill.
- **By-volume vs by-item entry:** `price_per_litre × qty` vs `price_per_item × count` must both reconcile to the same alcohol component and feed INV-2.

**Why it happens:**
Edge inputs aren't surfaced in the UI survey; the calc assumes non-empty drinker set and `alcohol < total`.

**How to avoid:**
Validate at entry: if `alcohol_amount > 0` then `drinkers` must be non-empty; `alcohol_amount <= bill_total` (reject or warn otherwise); food component = `total − alcohol` must be `>= 0`. Treat empty-drinkers + zero-alcohol as a plain split. Apply largest-remainder *independently* to the alcohol component (over drinkers) and the food component (over eaters), then assert INV-2: `Σfood_shares + Σalcohol_shares == total`. Each of the bullets above is a named test case.

**Warning signs:**
A `ZeroDivisionError` in logs; negative food shares; an alcohol amount accepted with no drinkers; by-volume and by-item paths producing different totals for the same bill.

**Phase to address:** Calc-engine phase (the split logic) + Expense-entry phase (input validation). High-priority test cluster.

---

### Pitfall 8: Soft-delete / edit recompute correctness

**What goes wrong:**
After a soft-delete or edit, balances are wrong because: the deleted expense still contributes (INV-8 broken), or an edit double-applies (old + new both counted), or a cached/incremental balance drifts from truth (INV-7 broken). Or a "soft delete" quietly drops the row from balance queries *and* from history — losing the audit trail the project explicitly promises.

**Why it happens:**
Maintaining a running balance by mutation (apply delta on create, subtract on delete) accumulates errors and races; "delete" implemented as filter-exclusion that also hides it from history.

**How to avoid:**
Make balances **derived, not stored**: recompute from the immutable set of *active* expenses on demand (or cache with a recompute-from-truth fallback, asserting INV-7). An edit = new immutable version (old version retained, marked superseded); a soft-delete = a flag (`is_active=False` + deleter + reason + timestamp) that excludes the expense from the *balance* query but **not** from history/audit views. Recompute touches only active expenses, so INV-8 falls out naturally. Never `DELETE` a row.

**Warning signs:**
A `balance` column that's written on every expense save; deleted expenses absent from history; balances that differ after a server restart or recompute; an edit that changes totals by old+new instead of just new.

**Phase to address:** Data model phase (versioning + soft-delete fields) + Calc-engine phase (recompute-from-active as source of truth).

---

### Pitfall 9: Audit log that isn't actually tamper-evident or is mutable

**What goes wrong:**
The project promises an *immutable, tamper-evident* audit log, but a naive implementation is just an `AuditEntry` table that any DB write (or a buggy admin action) can edit or delete — so it's tamper-*possible*, not tamper-*evident*. Or required fields (actor, reason) are nullable and get skipped.

**Why it happens:**
"Audit log" is treated as a plain table; "immutable" is assumed from intent rather than enforced.

**How to avoid:**
- Append-only by construction: no UPDATE/DELETE paths in code; entries written in the same DB transaction as the change they record (atomicity — see Pitfall 11).
- Enforce **required** `actor` and `reason` at the model + serializer level (non-null, non-blank) for deletes/edits.
- For genuine tamper-*evidence* (not just append-only): chain entries with a hash — `entry.hash = sha256(prev_hash + canonical(entry_payload))`. Any retroactive edit breaks the chain from that point on and is detectable by re-walking it. This is cheap to add and is what distinguishes "tamper-evident" from "we hope nobody edits the table." Defer the hash chain if v1 scope is tight, but design the entry shape (stable canonical serialization, `prev_hash` column) so it can be added without migration pain.

**Warning signs:**
Audit entries editable in Django admin; nullable actor/reason; no transaction wrapping the change + its log entry; no way to *verify* the log, only to read it.

**Phase to address:** Data model + audit phase. Verification (chain re-walk) is a test and an admin/CLI command.

---

### Pitfall 10: Trip data isolation / IDOR (broken object-level authorization)

**What goes wrong:**
User A reads/edits/deletes expenses or balances of trip they're not a member of by changing an ID in the URL (`/api/expenses/123/`). Critically (verified against DRF docs): **DRF object-level permissions are NOT applied to list endpoints** — only to single-object retrieve/update/delete. So a `permission_classes` check on a `ListAPIView` does nothing; if `get_queryset` returns all expenses, every trip's data leaks.

**Why it happens:**
Devs assume `permission_classes` covers everything. It doesn't cover lists, and it doesn't cover a `get_object()` you override without calling `check_object_permissions`.

**How to avoid:**
- **Always scope `get_queryset()`** to the requesting user's trips: `Expense.objects.filter(trip__members=self.request.user)`. This is the primary defense and it covers both list and detail (a non-member's object simply 404s).
- Add an `IsTripMember` object-level permission for write actions, and if you override `get_object()` call `self.check_object_permissions(request, obj)` explicitly.
- Distinguish roles: who may *add* vs *edit* vs *delete*. Decide whether any member can edit any expense or only the author/payer; enforce in the permission, and record the actor regardless (ties to audit).

**Warning signs:**
A list view returning rows the user shouldn't see; `get_queryset` returning `.all()`; sequential integer IDs with no membership filter; a test that fetches another user's trip and gets 200 instead of 403/404.

**Phase to address:** API/auth phase. Test matrix: cross-trip access attempts (list + detail + write) must 403/404.

---

### Pitfall 11: Concurrency — recompute races, lost updates, duplicate submits

**What goes wrong:**
Two members add/edit expenses on the same trip simultaneously: a read-modify-write on a cached balance loses one update; an interrupted multi-row write leaves an expense without its payments or audit entry; a flaky mobile network causes the same expense to be POSTed twice (duplicate). Balances momentarily violate INV-4.

**Why it happens:**
No transaction boundary around multi-row writes (expense + payments + shares + audit); mutable stored balance with read-then-write; no idempotency on create.

**How to avoid:**
- Wrap each expense create/edit/delete (expense + its payments + participant shares + audit entry) in a single `transaction.atomic()` block so it's all-or-nothing.
- Prefer **derived balances** (Pitfall 8) so there's no shared mutable balance row to race on. If you *must* cache a balance, guard updates with `select_for_update()` (row lock) inside the transaction.
- **Idempotency for create:** accept a client-generated idempotency key (or a natural dedupe window) so a retried POST doesn't create a second expense. At minimum, a unique constraint that catches obvious duplicates.

**Warning signs:**
Expenses with missing payments/shares/audit after an error; balances that don't net to 0 under concurrent load; duplicate expenses after flaky connectivity; tests that pass serially but fail under parallel writes.

**Phase to address:** API phase (transactions + idempotency). At v1's 6-user scale, races are rare but cheap to prevent now; retrofitting transactions later is risky.

---

### Pitfall 12: Receipt-photo upload abuse

**What goes wrong:**
Optional receipt photo becomes an attack surface: unrestricted file type/size (zip bombs, SVG with embedded script, polyglot files), path traversal in filenames, files served from a path that executes them, EXIF/GPS metadata leaking location, or storage exhaustion. Also a privacy leak — a receipt photo readable by a non-member via direct URL (same IDOR class as Pitfall 10, but for media).

**Why it happens:**
Image upload treated as a trivial `ImageField`; media served without auth; filenames trusted.

**How to avoid:**
- Validate content-type **and** verify it's a real image (e.g. Pillow open) — not just the extension. Enforce a max size. Re-encode/strip EXIF on ingest (also drops GPS).
- Store with a generated, non-guessable name; never serve user media from a directory that can execute, and serve **behind the same trip-membership authorization** (don't expose a public static URL for private receipts).
- Cap total storage per trip/user.

**Warning signs:**
`ImageField` with no validators; media served from a public `MEDIA_URL` with no auth check; original filenames used on disk; no size limit.

**Phase to address:** Expense-entry / media phase (after core calc + auth). Explicitly a *later* phase — do not let it block the calc engine.

---

### Pitfall 13: Single-currency assumption leaking + timezone/locale of expense dates

**What goes wrong:**
v1 is one-currency-per-trip (EUR default), but:
- **Currency leak:** amounts stored/displayed with no currency context, or a hardcoded "€" in the calc/serializer, so when multi-currency (v2) arrives every amount is ambiguous and a migration nightmare. Or minor-unit assumptions baked in (cents = 2 dp) that break for 0- or 3-decimal currencies later.
- **Expense date timezone:** an expense logged near midnight gets attributed to the wrong day because the server stores naive local time or compares across timezones — affects "day 1 / day 2" ordering in the netting narrative and history grouping.
- **Locale formatting:** server formats money (`1.234,56` vs `1,234.56`) instead of sending a neutral value and letting the client localize, causing parse bugs.

**Why it happens:**
"One currency, why bother" → currency becomes implicit; `datetime.now()` without tz; formatting done too early.

**How to avoid:**
- Store a `currency` field on the **trip** even though it's single-currency in v1, and carry minor-unit precision per currency rather than hardcoding 2. Keep all amounts as neutral Decimals/cents; format only at the display edge.
- Store timestamps tz-aware (`USE_TZ = True`, UTC in DB). Let the trip carry a timezone (or treat the expense *date* as a plain calendar date chosen by the user, decoupled from server time) so "which day" is unambiguous and stable.
- Send raw numeric strings + a currency code to the client; localize formatting on the frontend.

**Warning signs:**
Hardcoded `€`; no currency column; `decimal_places=2` assumed everywhere; naive datetimes; server-side money formatting; an expense appearing on the wrong day depending on who's looking.

**Phase to address:** Data model phase (trip.currency, tz-aware timestamps, expense date as date). Cheap now, expensive later.

---

### Pitfall 14: Building UI before the calc engine is proven (scope/sequencing)

**What goes wrong:**
The single highest-leverage product mistake here. The calc engine *is* the product ("if everything else fails, the money math must be provably correct"). Building entry screens, history views, and styling before the split/roll-up/netting/rounding engine is test-proven means the UI gets rebuilt when calc assumptions change, and bugs surface as user-facing money errors instead of red test runs.

**Why it happens:**
UI is visible and gratifying; the engine is invisible. Plus the external Open Design handoff tempts an early UI focus.

**How to avoid:**
Sequence the roadmap **calc-engine-first**: a pure, fully unit-tested calculation module (split, alcohol sub-split, multi-payer, roll-up via overlay, largest-remainder rounding, pairwise netting) with the two brief worked examples as acceptance tests — *before* any expense-entry UI. The engine should be runnable and assertable with zero UI. UI consumes a stable, proven API.

**Warning signs:**
Calc logic living inside views/serializers/React instead of a standalone tested module; no test for the netting example yet but screens exist; money bugs found by clicking rather than by CI.

**Phase to address:** Roadmap ordering — Phase 1 (or 2, after data model) = calc engine. UI strictly after.

---

### Pitfall 15: Over-building / premature infrastructure (scope)

**What goes wrong:**
Pulling forward explicitly out-of-scope work — Celery+Redis, global debt-simplification (minimize transfers), OCR, multi-currency, the Telegram bot — before v1 ships and is validated on the real trip. Each adds surface area, ops burden, and bug vectors for a 6-person pet project. Conversely, *under*-modeling the audit log (Pitfall 9) is the opposite scope error: skimping where the brief demands rigor.

**Why it happens:**
"Architecture must be taken seriously" (true) misread as "build the future now" (false). Debt-simplification is an attractive algorithm to build; the brief explicitly defers it because pairwise net matches the user's mental model.

**How to avoid:**
Hold the line on the Out-of-Scope list. "Architecture-ready for Celery" means clean boundaries and no synchronous assumptions that block adding it — *not* installing Celery. Build pairwise net only. Invest the saved effort in the audit log and calc test coverage, which the brief actually prioritizes.

**Warning signs:**
A Celery worker in `docker-compose` at v1; a "simplify debts" function; multi-currency fields with FX logic; the Telegram bot started before web ships; a thin audit log next to an over-engineered settlement optimizer.

**Phase to address:** Roadmap scoping — every phase. Use the Out-of-Scope list as a gate in phase planning.

---

## Technical Debt Patterns

| Shortcut | Immediate Benefit | Long-term Cost | When Acceptable |
|----------|-------------------|----------------|-----------------|
| Store a running `balance` column instead of recomputing | Fast reads | Drift, race conditions, breaks INV-7; soft-delete recompute bugs | Only as a *cache* with recompute-from-active as source of truth and an INV-7 test; never as the authority |
| Skip the audit hash chain (plain append-only table) | Less code | Tamper-*evident* downgraded to tamper-*possible*; hard to add later if entry shape isn't stable | MVP only IF entry shape (`prev_hash`, canonical payload) is designed in now so the chain is a later additive change |
| Float/`FloatField` for money "just to ship" | Familiar arithmetic | Guaranteed INV-1/INV-4 violations; silent money errors | **Never** |
| Round shares independently (no largest-remainder) | Trivial | Lost/created cents, non-determinism, the exact Splitwise complaint | **Never** for the final allocation |
| Hardcode the 3-couples / 6-person structure | Fast first trip | Breaks the config-driven requirement; rewrite for public product | **Never** — the overlay is the whole design |
| No transaction around expense+payments+shares+audit | Slightly simpler views | Partial writes, orphaned rows, INV-4 violations under error | **Never** for multi-row writes |
| Single currency = drop the currency field | Less schema | Painful multi-currency migration; ambiguous historical amounts | Acceptable to *default* it, not to *omit* it |

## Integration Gotchas

| Integration | Common Mistake | Correct Approach |
|-------------|----------------|------------------|
| DRF serialization of `Decimal` | Coercing to float / JSON number | Keep `COERCE_DECIMAL_TO_STRING = True`; ship money as strings; client never float-parses |
| Postgres `NUMERIC`/`DecimalField` | Insufficient `max_digits`/`decimal_places`, or relying on it for rounding | Size for largest plausible total; do rounding in app code (largest-remainder), not in SQL |
| React frontend ↔ money | Computing splits or totals client-side | Server is the only calculator; client displays and submits strings |
| Django media (receipt photos) | Public `MEDIA_URL`, no auth, trusted filenames | Auth-gated media behind trip membership; validated, re-encoded, randomly named files |
| Open Design handoff | Building UI/calc coupling before tokens arrive | Calc engine + API stable and tested independently; UI built against tokens at the implementation stage only |
| Telegram bot (future) | Re-implementing calc in the bot | Bot is a thin client of the same proven API/engine — no second calculator |

## Performance Traps

| Trap | Symptoms | Prevention | When It Breaks |
|------|----------|------------|----------------|
| Full recompute of balances on every read | Slow trip dashboard | Cache derived balances with recompute-from-active fallback; invalidate on write | Hundreds of expenses per trip (well beyond v1's scale) |
| N+1 queries loading expenses → payments → shares → participants | Many small queries per history view | `select_related`/`prefetch_related` on the history/recompute query | Dozens of expenses; noticeable but not fatal at v1 |
| Recompute walking the entire audit/version history | Slow as log grows | Recompute from current *active* expense set, not the full version log | Long-lived public trips with heavy edit history |

> At v1 (6 users, one trip), none of these bite. Don't optimize prematurely (Pitfall 15) — just keep recompute correct and the queries prefetch-friendly.

## Security Mistakes

| Mistake | Risk | Prevention |
|---------|------|------------|
| `get_queryset` not scoped to user's trips | Cross-trip data leak via list endpoints (object perms don't cover lists) | Filter every queryset by trip membership; verified DRF behavior |
| Overriding `get_object()` without `check_object_permissions` | IDOR on detail/write | Call `self.check_object_permissions(request, obj)` explicitly |
| No edit/delete role distinction | Any member silently rewrites others' expenses | Define add/edit/delete permissions; always record actor + reason (audit) |
| Public, unauthenticated receipt media | Private receipts (with GPS/EXIF) readable by anyone with the URL | Auth-gate media; strip EXIF; non-guessable names |
| Audit table editable (admin or code) | Tamper-possible ledger; breaks core promise | Append-only by construction + optional hash chain for tamper-*evidence* |
| Trusting client-sent amounts/splits | Manipulated balances | Server recomputes everything from validated inputs; never accept client-computed shares |

## UX Pitfalls

| Pitfall | User Impact | Better Approach |
|---------|-------------|-----------------|
| Hiding soft-deleted expenses entirely | "Where did that bill go?" distrust; defeats audit promise | Show struck-through/greyed with deleter + reason, as the brief specifies |
| "Random pennies" allocation | Users notice the same person always pays the extra cent; distrust the math | Deterministic, documented tie-break; optionally surface "rounding cent → X" in the breakdown |
| Showing gross debts instead of pairwise net | "Why does it say A owes B *and* B owes A?" | Show one netted number per pair (the user's stated mental model) |
| No visible breakdown of who ate/drank/paid | Users can't verify, so they argue anyway — defeating the core value | Detailed per-expense breakdown (food vs alcohol, eaters vs drinkers, payers) in history |
| Letting a delete proceed with no reason | Accountability gap | Require reason at the UI before allowing soft-delete |
| Mid-trip overlay change silently rewriting history | Confusing balance shifts on past expenses | Snapshot overlay per expense; freeze or version-and-forward-only |

## "Looks Done But Isn't" Checklist

- [ ] **Split engine:** Often missing the *exact-sum* guarantee — verify `sum(shares) == total` with `==` (not a tolerance), including `100/3`, `0.01/3`, large-share cases.
- [ ] **Netting:** Often missing the cancel case — verify the brief's Женя↔Тимофей nets to 0 and Толя owes 100+100; verify `Σ balances == 0`.
- [ ] **Alcohol sub-split:** Often missing degenerate inputs — verify alcohol>0/no-drinkers, alcohol≥total, drinker-didn't-eat, everyone/nobody drank.
- [ ] **Soft-delete:** Often missing balance recompute *and* history visibility — verify deleted expense contributes 0 *and* still shows struck-through with actor+reason.
- [ ] **Audit log:** Often missing immutability enforcement — verify no UPDATE/DELETE path, required actor+reason, and (if built) chain re-walk detects tampering.
- [ ] **Payer overlay:** Often missing the payer-absent / dependent-absent permutations — verify all four participation×settlement combinations.
- [ ] **Auth:** Often missing list-endpoint scoping — verify a non-member gets 404/403 on list AND detail AND write.
- [ ] **Transactions:** Often missing atomicity — verify a forced mid-write error leaves no orphaned payments/shares/audit and balances still net to 0.
- [ ] **Decimal serialization:** Often missing — verify API returns money as strings, not JSON numbers.
- [ ] **Determinism:** Often missing — verify shuffling input order yields identical balances and penny assignment.

## Recovery Strategies

| Pitfall | Recovery Cost | Recovery Steps |
|---------|---------------|----------------|
| Float used for money | HIGH | Migrate fields to Decimal/integer-cents; re-derive all balances; backfill; audit historical amounts for drift |
| Rounding drift in production | MEDIUM | Replace allocator with largest-remainder; recompute all expenses from the log (balances are derived, so recompute fixes it) |
| Stored-balance drift / race | MEDIUM | Switch authority to recompute-from-active; treat stored balance as cache; add INV-7 test |
| Audit log was mutable/tampered | HIGH | No clean recovery if already tampered — that's the point of evidence; add hash chain going forward, accept past gap |
| IDOR data leak | MEDIUM | Scope all querysets; rotate any exposed media URLs; assess breach |
| Over-built Celery/debt-simplification shipped | LOW–MEDIUM | Remove from v1 surface; keep behind the Out-of-Scope gate; reclaim ops simplicity |

## Pitfall-to-Phase Mapping

| Pitfall | Prevention Phase | Verification |
|---------|------------------|--------------|
| 1 Float for money | Data model + Calc engine | Grep test for `FloatField`/`float(`; money is Decimal/cents end-to-end |
| 2 Rounding drift | Calc engine | `sum(shares) == total` exactly for `100/3`, `0.01/3`, large-N |
| 3 Tie-break determinism | Calc engine | Shuffle-input property test → identical output |
| 4 Half-even vs half-up | Calc engine | Explicit rounding mode in every quantize; no bare `round()` |
| 5 Netting double-count/sign | Calc engine / settlement | Brief's split (owed 200) + netting (cancel to 0) fixtures; `Σ balances == 0` |
| 6 Payer overlay edges | Data model + Calc engine | All four participation×settlement permutations; overlay snapshotted per expense |
| 7 Alcohol sub-split edges | Calc engine + Expense entry | Degenerate-input cluster; INV-2 holds |
| 8 Soft-delete recompute | Data model + Calc engine | Deleted = 0 contribution + still in history; recompute==incremental |
| 9 Audit tamper-evidence | Data model + Audit | No UPDATE/DELETE path; required actor+reason; chain re-walk |
| 10 Trip isolation / IDOR | API / auth | Non-member 404/403 on list + detail + write |
| 11 Concurrency / idempotency | API | Atomic writes; no orphans on forced error; duplicate POST deduped |
| 12 Receipt upload abuse | Media phase (late) | Validated/re-encoded/auth-gated media; size + type limits |
| 13 Currency/tz/locale leak | Data model | trip.currency present; tz-aware; money as neutral strings |
| 14 UI before calc | Roadmap ordering | Calc engine is a standalone tested module before any UI |
| 15 Over/under-building | Every phase | Out-of-Scope list enforced; audit log fully modeled |

## Sources

- Python `decimal` docs — rounding modes, `quantize`, ROUND_HALF_UP vs ROUND_HALF_EVEN (banker's): https://docs.python.org/3/library/decimal.html (HIGH)
- DRF Permissions docs — object-level permissions are NOT applied to list views; filter `get_queryset`; call `check_object_permissions` when overriding `get_object`: https://www.django-rest-framework.org/api-guide/permissions/ (HIGH)
- DRF issue #5232 — overriding `get_object` skips object-level permission checks: https://github.com/encode/django-rest-framework/issues/5232 (HIGH)
- StackHawk — Django broken object-level authorization (IDOR) guide & prevention: https://www.stackhawk.com/blog/django-broken-object-level-authorization-guide-examples-and-prevention/ (MEDIUM)
- Splitwise feedback — "splitting by shares isn't accurate," non-deterministic penny assignment, inaccuracy at large share counts, "carry extra decimals, round at summary": https://feedback.splitwise.com/forums/162446-general/suggestions/33733765--bug-splitting-expense-by-shares-calculation-isn and https://feedback.splitwise.com/forums/162446-general/suggestions/14800068-proper-cost-splitting-no-random-pennies (MEDIUM — production user reports)
- Largest-remainder / Hamilton method (allocation that guarantees shares sum to total) — algorithmic background for the split-bill domain: https://medium.com/@alexbrou/split-bills-with-friends-the-algorithm-behind-tricount-and-splitwise-using-integer-programming-48cd01999507 (MEDIUM)
- Tamper-evident audit log via SHA-256 hash chains (append-only, prev_hash chaining, re-walk to detect tampering): https://dev.to/veritaschain/building-a-tamper-evident-audit-log-with-sha-256-hash-chains-zero-dependencies-h0b (MEDIUM)
- Django financial audit log patterns (immutable, transaction-wrapped): https://medium.com/@yogeshkrishnanseeniraj/building-a-full-audit-log-system-in-django-saas-async-event-based-tamper-proof-logs-86d2ae3fb99e (LOW–MEDIUM, single source)
- Django docs — `transaction.atomic`, `select_for_update`, `DecimalField`, `USE_TZ` (verified via Context7 `/django/django`): https://docs.djangoproject.com/ (HIGH)
- Project source of truth: `.planning/PROJECT.md` (this repo) — scope, calc model, validated examples, Key Decisions (HIGH)

---
*Pitfalls research for: shared-expense / split-the-bill group trip tracker*
*Researched: 2026-05-30*
