# Ф5 — Покупки: what shipped, what it decided, and where it will collide

Companion to `design_handoff_quitsies/phase-5-shopping.md` (Л1–Л5). Written for whoever merges
this branch and for the cross-phase review that follows.

## What is here

A new Django app (`apps.shopping`) and a new frontend feature (`features/shopping`), plus a fifth
nav destination.

- **Л1 `/trips/:id/shopping`** — the lists a trip has, each with its progress, presence and
  freshness. Archived lists collapse to a line linking the expense they became. Preset name chips
  (a preset whose list already exists is not offered) + a free-text name.
- **Л2/Л3 `/trips/:id/shopping/:listId`** — the rows, the basket, the quick-add.
- **Л4** — the «Мы на кассе» sheet, rendered over Л2.
- **Л5** — «Что купили» on the expense card (`features/expense-detail/ShoppingComposition.tsx`).

## The four decisions worth knowing

**1. Polling, not sockets.** There is no channel layer, no Redis and no ASGI in this stack, so the
brief's own fallback is what shipped: the list detail is polled every 2s and the server answers
with a strong `ETag` over the exact payload. A quiet list is a `304` with an empty body, which is
what makes a 2-second loop affordable on six phones. `api/shopping.ts` keeps one cached
payload+etag per list and returns the PREVIOUS OBJECT on a 304, so a quiet poll also costs zero
React renders. Cadences: 2s on the open list, 5s on the browse screen, 30s for the nav badge from
any other screen (one shared query key, so the numbers can never disagree).

**2. Last-write-wins on the moment of the TAP.** Not on arrival order — arrival order is an
accident of whose phone reconnected first. Every tick carries the client's `state_at`; the server
caps it at its own now (a fast clock may not claim the future) and keeps the row with the later
clock. The same comparison runs client-side in `features/shopping/queue.ts`, so the optimistic
view and the committed truth cannot disagree about who won, and the avatar on the row is whose
tick that was. An acknowledged tap is RESTAMPED with the server's answer rather than dropped —
see the header of `useTickQueue.ts` for why (it is the difference between a smooth tick and a
flicker on every one).

**3. The checkout is one transaction, and it locks first.** `select_for_update()` on the list
before reading `archived_at`, because two people at the same till both passing the guard is how
one receipt becomes two expenses. A second checkout is a `409` carrying the expense that already
exists. A rejection persists nothing — asserted explicitly for the expense, the archive, the
carry-over list AND the category alcohol flag, which is the one side effect that would otherwise
outlive the expense it was made for.

**4. This app computes no money.** The receipt total is a string the person typed; the alcohol sum
is another string, sent as ONE by-item line so the ENGINE owns the split; every share comes back
from `create_expense`. The single numeric comparison on the client (alcohol ≤ receipt) is done in
integer minor units (`features/shopping/minorUnits.ts`) and is a guard, not a calculation — the
server enforces `ALCOHOL_EXCEEDS_TOTAL` independently.

## Two smaller things it decided

- **Audit scope is narrowed on purpose.** A six-person trip ticks hundreds of checkboxes a week;
  an `AuditLogEntry` per tap would bury the expense edits the log exists to preserve. Audited:
  creating a list, soft-deleting a list or a row, and the checkout. Not audited: adding a row,
  ticking a box. Soft-delete still applies everywhere — nothing here is ever hard-deleted.
- **«Магазин» becomes alcohol-capable when a receipt has alcohol on it.** Safe in that direction
  only, and tested: the engine's alcohol path is gated on the flag AND on the presence of lines,
  so a store expense recorded before the flip keeps exactly the split it had. The dangerous
  direction stays refused by `assert_alcohol_flag_removable`.

## Where this will collide

- `backend/config/settings/base.py` (`INSTALLED_APPS`) and `backend/config/urls.py` — Ф4 and Ф6
  touch both. Expect a conflict; the resolution is "keep all the lines".
- `backend/apps/expenses/services.py` — `_serialize_expense_result` gained a `shopping` key and a
  `_serialize_shopping_composition` helper (resolved lazily via `apps.get_model`, because
  `apps.shopping.services` imports THIS module and a top-level import would close the cycle).
  Ф2 also edits this file.
- `frontend/src/components/AppShell.tsx` — the nav is five cells again and takes a `badges` prop.
- `frontend/src/lib/tripNav.ts` — `tripHrefFor` existed SEVEN times, copy-pasted in two spellings;
  a missed copy would have rendered a dead fifth cell that fails silently. Six screens now import
  it. **`AddExpensePage.tsx` deliberately keeps its own copy** — Ф2 is rewriting that file, and its
  `default` branch already resolves `/trips/:id/shopping` correctly. Fold it in after Ф2 lands.
- `frontend/src/api/dto.ts` — `ExpenseDetail` gained an optional `shopping` block.
- Migration numbering: this is a NEW app, so it took `shopping/0001` and collides with nobody.

## Known gaps (deliberate, not forgotten)

- **No UI to rename or delete a list or a row.** The endpoints exist and are tested; Л1/Л2 have no
  affordance for them in the brief, so there are no client wrappers either (`api/shopping.ts` says
  so at the top). A list created by a mis-tapped preset can only be checked out, not removed.
- **The offline queue flushes on `online` only** — not on a timer. A phone that comes back without
  firing the event sends on the next tap or the next visit.
- **Presence needs a claimed participant.** A member who has not pressed «Это я» has no Person, so
  they are invisible in the presence line and their avatar is absent from rows they added. That is
  the same nullable-Person rule the rest of the app follows, not a special case here.
- **React Query pauses polling for a HIDDEN tab.** Correct for battery, and it means a background
  second tab shows stale rows until it is looked at again (the interval restarts on visibility).
  Worth knowing before anyone re-tests «две вкладки» and thinks the sync is broken.

## Verified in a browser (2026-08-22, sqlite-fast + vite)

Optimistic tick visible at ~400ms with the row held in place; row moves and the nav badge drops
9→8 at ~1.5s; presence («Тима сейчас в списке») appears within one poll; the quiet poll returns
`304 0`; the checkout mints the expense, files the composition with «Пиво ×6 · алко» in amber,
and rolls the payment up to the right wallet («платил Маша (через Женю)»); dark theme flips for
free — the stylesheet is tokens all the way down.
