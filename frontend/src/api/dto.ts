// dto.ts — hand-written zod schemas mirroring the REAL Phase 2-4 DRF serializers.
//
// THE GROUND-TRUTH CONTRACT (NOT the design docs). Field names are verified verbatim from:
//   - backend/apps/trips/serializers.py     TripSerializer L42, PersonSerializer L88
//   - backend/apps/expenses/serializers.py  ExpenseReadSerializer L209, SettlementSerializer L237,
//                                            ReceiptReadSerializer L415
//   - backend/apps/expenses/services.py      compute_trip_balances L268-281 (per_payer/balance,
//                                            edges/debtor/creditor), compute_trip_reports L318-336
//                                            (by_category/by_payer), _serialize_breakdown L177-190
//                                            (per_individual/per_payer_charge/per_payer_balance),
//                                            _serialize_expense_result L214-225
//
// Two invariants baked in here:
//   1. MONEY IS A STRING, never a number. DRF serializes Decimal as a JSON string via
//      COERCE_DECIMAL_TO_STRING=True (config/settings/base.py). z.number() for an amount is
//      the banned float-over-the-wire antipattern (CLAUDE.md "What NOT to Use"). All money
//      fields below are z.string().
//   2. NO PHANTOM FIELDS. The design docs invent minorUnits/members/payerNodes on Trip, a
//      settlement `note`, a SplitResult{foodComponent,...}, reports pct/count/net. None exist
//      in the real backend — they are deliberately absent here so a legacy-shaped payload that
//      omits the real required fields fails .parse() at the boundary ("don't trust the wire").
//
// zod's z.infer<typeof X> types are the single source of DTO types for the whole SPA.

import { z } from "zod";

// SoftDeleteModel.status — every ledger row carries this (active | disabled).
export const StatusEnum = z.enum(["active", "disabled"]);

// GET /api/trips/, GET /api/trips/:id/ — TripSerializer fields = [id,name,currency,status,created_at].
// NO minorUnits (derive from currency via Intl), NO members[] (GET /api/persons/?trip=:id),
// NO payerNodes[] (persons with settled_by === null).
export const Trip = z.object({
  id: z.number(),
  name: z.string(),
  currency: z.string(), // ISO-4217 code, e.g. "EUR"
  status: StatusEnum,
  created_at: z.string(),
});

// GET /api/persons/?trip=:id — PersonSerializer fields = [id,trip,display_name,user,settled_by,
// status,photo_url]. user nullable (managed login-less person, MEMBER-01); settled_by nullable
// (null = self-settling payer node, CC-21).
//
// `photo_url` (Ф4) is the whole photo cascade in one field: the roster is where every screen
// resolves a participant, so a photo hung here reaches balances, shares, chips, the roster and the
// reports without any of them learning that photos exist. It is null for a managed participant
// (no account -> no photo, by product rule) and starts resolving the moment that participant is
// claimed. `.nullable().default(null)` rather than a bare nullable: a cached response from before
// this field existed must still parse rather than blank the screen.
export const Person = z.object({
  id: z.number(),
  trip: z.number(),
  display_name: z.string(),
  user: z.number().nullable(),
  settled_by: z.number().nullable(),
  status: StatusEnum,
  photo_url: z.string().nullable().default(null),
});

// WHO did a thing — serializers.ActorRefSerializer, verbatim: `{user, name}`.
//
// An actor is an ACCOUNT (`user`), but every screen names people off the roster, and those are not
// the same set: a member can hold a login and no roster row, and a managed participant has no login
// at all. So the server sends both, and `name` is the roster's `display_name` when the account is
// on the roster, the account's own name otherwise, and NULL when neither exists. It is NEVER the
// e-mail — that is not exposed to other members anywhere in this API, so no surface may invent it.
//
// `user` is an ACCOUNT id and does NOT share a number space with a `person` id. Comparing it to a
// `payments[].payer` would be nonsense; compare it to `Person.user` (which is itself nullable).
//
// IT SITS HERE, DIRECTLY UNDER `Person`, BECAUSE TWO SCHEMAS NEED IT AND ONE OF THEM IS BELOW.
// `BookingRead.deposit.returned_by` (next block) and `ExpenseDetail.payments[].recorded_by` (far
// below) both reference it; a `const` used above its own declaration is a load-time TDZ crash, not
// a type error, so moving this back down would break the module the moment it is imported.
export const ActorRef = z.object({
  user: z.number(),
  name: z.string().nullable(),
});

// Ф6 — the booking overlay. EVERY derived reading here is server-computed: `remaining` is a
// money subtraction, `projected_per_head` and `per_night` are per-head nominals from the engine,
// `nights` and `days_left` are calendar arithmetic the server owns so the card and the balances
// banner can never disagree about what day it is. The SPA renders these strings and derives none
// of them (CLAUDE.md §5 — the client never does money math).
export const BookingStatus = z.enum(["booked", "paid", "cancelled"]);
export const BookingOutcome = z.enum(["refunded", "burned"]);

export const BookingRead = z.object({
  status: BookingStatus,
  /** Only ever set on a cancelled booking — «Вернули» (reversed) vs «Сгорела» (loss stays split). */
  cancel_outcome: BookingOutcome.nullable(),
  full_price: z.string(), // MONEY = string
  /** What has ACTUALLY been paid — identical to the expense total, which is the whole point. */
  paid: z.string(), // MONEY = string
  remaining: z.string(), // MONEY = string
  due_date: z.string().nullable(),
  /** Signed: positive while the deadline is ahead, negative once it has passed. Non-money. */
  days_left: z.number().nullable(),
  /** «После полной оплаты · по €40.00» — a projection, never summed into anything. */
  projected_per_head: z.string().nullable(),
  check_in: z.string().nullable(),
  check_out: z.string().nullable(),
  nights: z.number().nullable(),
  per_night: z.string().nullable(), // MONEY = string
  address: z.string(),
  listing_url: z.string(),
  deposit: z
    .object({
      amount: z.string(), // MONEY = string
      holder: z.number().nullable(),
      returned_at: z.string().nullable(),
      // WHO CLAIMED IT BACK (services.py `_serialize_booking`, review-3 finding 16). «Вернули» is
      // one tap, open to ANY member, and it settles a sum that is not in anyone's share — so until
      // this reached the screen the €200 nobody watched come back was also the only fact on the
      // card with no name against it. The server has written the column since «Вернули» existed;
      // it was the zod schema that silently dropped it, exactly as it dropped
      // `payments[].recorded_by` before 3294ff1.
      //
      // `.nullable().default(null)`, like every other actor field: null both BEFORE the claim and
      // for a deposit returned before the column existed, and a server that omits the key entirely
      // (deploy skew) must not take the whole expense card down with a parse error.
      returned_by: ActorRef.nullable().default(null),
    })
    .nullable(),
});

// The THREE fields a history row needs to describe a booking honestly: its status (so a cancelled
// one can read «Катамаран (отменено)»), its outcome, and the full price (so the row's own `total`
// — which is only what has been PAID — is not mistaken for what the thing cost).
export const BookingSummary = z.object({
  status: BookingStatus,
  cancel_outcome: BookingOutcome.nullable(),
  full_price: z.string(), // MONEY = string
});

// History list rows + restore body — ExpenseReadSerializer fields
// = [id,trip,category,date,total,status,created_by,created_at]. total is a STRING.
export const ExpenseRead = z.object({
  id: z.number(),
  trip: z.number(),
  category: z.number(),
  // UX-08 — the bill's short label. Always a string on the OUTPUT side ("" when unnamed), never
  // null, so no consumer needs a branch. `.default("")` rather than a bare required string: the
  // server always sends it, so strictness would buy almost nothing, while during a deploy skew (a
  // new bundle briefly talking to an older server) a required field would fail .parse() and take
  // down the entire history screen over a cosmetic label. Degrade to unnamed instead.
  title: z.string().default(""),
  date: z.string(),
  total: z.string(), // MONEY = string
  status: StatusEnum,
  // UX-11 — the person ids who fronted this bill, so the history row can answer «кто платил?»
  // without a detail round-trip. IDS ONLY: names are resolved client-side from the trip persons
  // (as everywhere else), and an amount here would invite a client-side tally. `.default([])` for
  // the same reason as `title` above — a deploy skew (new bundle, older server) must degrade to
  // "payer unknown" on one meta line, not fail .parse() and blank the whole history screen.
  payers: z.array(z.number()).default([]),
  // Ф6 — `null` for an ordinary bill. `.optional()` for the deploy-skew reason the two fields above
  // document: an older server omits it and the row renders as it always did.
  booking: BookingSummary.nullable().optional(),
  created_by: z.number(),
  created_at: z.string(),
});

// services._serialize_breakdown — per_individual = each person's TOTAL share; per_payer_charge =
// rolled-up onto the payer; per_payer_balance = signed. There is NO per-person food/alcohol split
// and NO reconciliation object (the design's SplitResult does not exist in this API).
export const Breakdown = z.object({
  per_individual: z.array(
    z.object({
      person: z.number(),
      amount: z.string(), // MONEY = string
    }),
  ),
  per_payer_charge: z.array(
    z.object({
      payer: z.number(),
      amount: z.string(), // MONEY = string
    }),
  ),
  per_payer_balance: z.array(
    z.object({
      payer: z.number(),
      amount: z.string(), // MONEY = string (signed)
    }),
  ),
  // What each WALLET fronted, with a dependent's payment already resolved onto the payer it
  // settles through. NOT interchangeable with the top-level `payments` rows, which are keyed by
  // the PERSON who handed over the money: for a couple where the dependent pays, those two live
  // in different key spaces. `.optional()` for the usual deploy-skew reason — an older server
  // omits it, and the card drops one clause rather than failing .parse().
  per_payer_paid: z
    .array(
      z.object({
        payer: z.number(),
        amount: z.string(), // MONEY = string
      }),
    )
    .optional(),
});

// GET /api/trips/:id/balances/ — compute_trip_balances. Keys: per_payer[].payer/balance,
// edges[].debtor/creditor/amount (NOT perPayer/payerId/net/fromPayerId/toPayerId). All strings.
// Empty edges => all settled.
export const Balances = z.object({
  per_payer: z.array(
    z.object({
      payer: z.number(),
      balance: z.string(), // MONEY = string (signed net)
    }),
  ),
  edges: z.array(
    z.object({
      debtor: z.number(),
      creditor: z.number(),
      amount: z.string(), // MONEY = string
    }),
  ),
});

// Composite create (POST /api/expenses/) + detail (GET /api/expenses/:id/) — _serialize_expense_result.
// breakdown is recomputed from the FROZEN overlay snapshot; balances is LIVE (not idempotent).
export const ExpenseResult = z.object({
  expense: z.object({
    id: z.number(),
    trip: z.number(),
    category: z.number(),
    date: z.string(),
    total: z.string(),
    status: StatusEnum,
  }),
  breakdown: Breakdown,
  balances: Balances,
});

// GET /api/trips/:id/reports/ — compute_trip_reports: by_category[].{category,name,total,count,
// alcohol_total} + by_payer[].{payer,total}, plus the trip-wide grand_total + expense_count.
//
// The four newer fields are `.optional()` rather than required, and NOT defaulted to a value.
// They are the Ф3 additive growth, and a deploy skew (a new bundle briefly talking to an older
// server) must degrade one line — the «Потрачено за поездку» hero simply does not render — not
// fail .parse() and blank the whole reports screen. Defaulting grand_total to "0.00" would be
// worse than either: a report that confidently states the trip cost nothing.
//
// Still NO pct and NO net/name on payer: the percentage is a presentation ratio (reportScale)
// and the "Чистый баланс" column composes balances.per_payer[].balance client-side.
export const Reports = z.object({
  /** The trip's whole spend — the server's own sum of the category rows (money = string). */
  grand_total: z.string().optional(),
  /** How many ACTIVE bills the report covers («4 счёта») — a count, never money. */
  expense_count: z.number().optional(),
  by_category: z.array(
    z.object({
      category: z.number(),
      name: z.string(),
      total: z.string(), // MONEY = string
      /** Bills filed under this category («2 счёта») — a count, never money. */
      count: z.number().optional(),
      /** This category's alcohol side («из них алкоголь €54.00»); "0.00" when there is none. */
      alcohol_total: z.string().optional(), // MONEY = string
    }),
  ),
  by_payer: z.array(
    z.object({
      payer: z.number(),
      total: z.string(), // MONEY = string
    }),
  ),
});

// /api/settlements/ — SettlementSerializer fields
// = [id,trip,from_payer,to_payer,amount,date,status,created_by,created_at]. NO `note` field.
export const Settlement = z.object({
  id: z.number(),
  trip: z.number(),
  from_payer: z.number(),
  to_payer: z.number(),
  amount: z.string(),
  date: z.string(),
  status: StatusEnum,
  created_by: z.number(),
  created_at: z.string(),
});

// POST /api/expenses/:id/receipts/ 201 body + serve meta — ReceiptReadSerializer fields
// = [id,expense,url,status,uploaded_by,created_at]. url = reverse('receipt-detail') (auth-gated
// endpoint, never a raw storage/media path).
export const ReceiptRead = z.object({
  id: z.number(),
  expense: z.number(),
  url: z.string(),
  status: StatusEnum,
  uploaded_by: z.number(),
  created_at: z.string(),
});

// Category — mirrors apps.trips.models.Category. `supports_alcohol` drives the engine's is_food /
// alcohol sub-split AND (client-side) which survey steps the add-expense form reveals.
//
// `status` DEFAULTS to "active" rather than being required, because the same schema parses two
// bodies: GET /api/categories/ carries it (the list returns tombstoned categories too, so an
// expense filed under a since-removed category can still render its NAME instead of «#id»), while
// the POST /api/trips/setup/ body does not — those categories are freshly created, so "active" is
// the only value they could have. Defaulting keeps one Category type across both without either a
// second schema or a backend field that exists only to satisfy the parser.
// Ф6 — a category's ENTRY SHAPE, on a different axis from `supports_alcohol`:
//   plain   — an ordinary bill, split now
//   booking — a prepayment: a full price, a deposit, a deadline, «внести остаток»
//   stay    — a booking that also has a roof: check-in/out, address, listing, refundable deposit
// `.default("plain")` for the usual deploy-skew reason: an older server omits the key, and every
// screen must then behave exactly as it did before Ф6 rather than failing .parse().
export const CategoryKind = z.enum(["plain", "booking", "stay"]);

export const Category = z.object({
  id: z.number(),
  name: z.string(),
  supports_alcohol: z.boolean(),
  kind: CategoryKind.default("plain"),
  status: StatusEnum.default("active"),
});

/** True when this category's expenses may carry a booking (a prepayment or a full stay). */
export function supportsBooking(category: { kind?: z.infer<typeof CategoryKind> }): boolean {
  return category.kind === "booking" || category.kind === "stay";
}

/** True when the category additionally takes dates, an address, a listing link and a deposit. */
export function supportsStay(category: { kind?: z.infer<typeof CategoryKind> }): boolean {
  return category.kind === "stay";
}

// GET /api/categories/?trip= — a PLAIN array of Category (not paginated; the cursor paginator is
// expenses/settlements-only). The field names already match Category verbatim (zero divergence).
export const CategoryList = z.array(Category);

// The breakdown enriched with the food/alcohol split components (Plan 06-02). They are NESTED in
// `breakdown` and are decimal STRINGS (food = total − alcohol; INV-2). z.string(), never z.number().
const BreakdownWithComponents = Breakdown.extend({
  food_component: z.string(), // MONEY = string
  alcohol_component: z.string(), // MONEY = string
  // The per-head DISPLAY nominals the card's «Как разделили» sentences read («по €22.07 с
  // человека»). NULL when nobody is in that layer — an alcohol-free bill has no per-drinker
  // price — and the card omits the sentence rather than quoting €0.00 to an empty set.
  // `.optional()` on top of `.nullable()` for the usual deploy-skew reason: an older server
  // omits the key entirely, and that must cost one sentence, not the whole card.
  food_per_eater: z.string().nullable().optional(), // MONEY = string
  alcohol_per_drinker: z.string().nullable().optional(), // MONEY = string
  // Ф2's third component: the part of the bill charged to individuals rather than shared. It is
  // what makes the card's closing equation true once personal line items exist — see the note on
  // `reconcileEquation`, which builds that equation from the server's COMPONENTS and not from
  // whatever rows the card happened to draw.
  personal_component: z.string().nullable().optional(), // MONEY = string
});

// GET /api/expenses/:id/ (and create/edit/replay) — the ENRICHED _serialize_expense_result shape
// (Plans 06-02/06-03, field names verified verbatim from services._serialize_expense_result):
//   - breakdown carries the 3 lists PLUS food_component/alcohol_component (strings)
//   - participations[] = {person, ate, drank}  — echoed from the stored Participation rows
//   - payments[]       = {payer, amount(str)}  — echoed from the stored Payment rows
//   - alcohol_lines[]  = {kind, unit_price(str), qty(str)}  — echoed from the stored AlcoholLine rows
//   - receipt          = the FULL ReceiptRead shape (auth-gated url) or null
// Every money/qty field is z.string() (CC-38/CC-47b) — a JSON-number payload fails .parse (don't
// trust the wire). The SPA does ZERO money math; these are display-only strings. zod strips unknown
// keys, so the narrower ExpenseResult callers are unaffected by this superset.
export const ExpenseDetail = z.object({
  expense: z.object({
    id: z.number(),
    trip: z.number(),
    category: z.number(),
    title: z.string().default(""),
    date: z.string(),
    total: z.string(),
    status: StatusEnum,
  }),
  breakdown: BreakdownWithComponents,
  participations: z.array(
    z.object({
      person: z.number(),
      ate: z.boolean(),
      drank: z.boolean(),
    }),
  ),
  payments: z.array(
    z.object({
      payer: z.number(),
      amount: z.string(), // MONEY = string
      // Ф6 — when THIS contribution was handed over. `null` on an ordinary bill (the expense's own
      // date is the answer for every row); a booking's deposit and remainder differ, which is what
      // lets the card say «предоплату внёс Женя · 21.08» and «остаток внёс Толя · 25.08».
      paid_on: z.string().nullable().optional(),
      // `payer` is WHOSE MONEY it was; this is WHO FILED THE ROW, and the two genuinely differ:
      // «Внести остаток» is open to any member and ASKS whose wallet to credit, so Женя can book
      // €190 onto Толя's wallet. The audit log carried that all along and still has no read
      // endpoint, which made the fact unreachable by the six people it exists for — this field is
      // what puts it on the card. Two facts, never one replacing the other.
      //
      // NULL is honest and common: a payment recorded before the column existed has no author to
      // name, and guessing one would be worse than the silence. `.nullable().default(null)` on top
      // of that — the usual deploy-skew guard the additive fields here all carry — because a server
      // built before `Payment.recorded_by` omits the KEY, and a missing key must cost this one line
      // of the panel, never the whole card's .parse(). (zod strips what it is not told about, which
      // is exactly how this field spent its first life invisible.)
      recorded_by: ActorRef.nullable().default(null),
    }),
  ),
  alcohol_lines: z.array(
    z.object({
      kind: z.string(),
      unit_price: z.string(), // MONEY = string
      qty: z.string(), // qty = string (Decimal, 4dp on the wire)
    }),
  ),
  receipt: ReceiptRead.nullable(),
  // Ф6 — the prepayment overlay, or null for an ordinary bill. `.optional()` on top of
  // `.nullable()` for deploy skew: a pre-Ф6 server omits the key entirely, and that must cost the
  // booking panel, not the whole card.
  booking: BookingRead.nullable().optional(),
  // Ф2's personal line items — a dish one person ordered for themselves, charged to them in full
  // and NOT spread over the eaters («Отдельно: Юля — €24.40» in the card's split story).
  //
  // THE KEY IS `personal_items`, and it is worth knowing why this comment exists. Ф3 wrote the
  // reader against the brief, which calls the array `personal_line_items` and the owner
  // `member_id`; Ф2 shipped the server against the codebase, which already spells "a person on
  // this bill" exactly one way (`participations[].person`). Both branches were green and the
  // feature was dead between them: zod STRIPS unknown keys and this field is optional, so a
  // server sending `personal_items` produced a card with no dish row, no console error and no
  // failing test. Reconciled at the merge on the server's spelling (docs/NEXT-STEPS.md §4.1).
  // The owner reader stays tolerant of both spellings — that half costs nothing and the brief
  // will outlive this note. Absent on every expense created before Ф2, so the field is optional.
  personal_items: z
    .array(
      z.object({
        person: z.number().optional(),
        member_id: z.number().optional(),
        title: z.string().nullable().optional(),
        amount: z.string(), // MONEY = string
      }),
    )
    .optional(),
  // Ф5 — «Что купили»: the archived shopping list this bill came from, with the rows that went
  // through the till (alcohol rows flagged so the card can tint them). NULL for every expense
  // entered by hand, and `.nullish()` so a server without Ф5 (an older deploy, mid-rollout) omits
  // it entirely rather than failing .parse() and blanking the whole card over one extra section.
  shopping: z
    .object({
      list: z.number(),
      list_name: z.string(),
      state: z.string(),
      items: z.array(
        z.object({
          id: z.number(),
          title: z.string(),
          qty_text: z.string(),
          is_alcohol: z.boolean(),
        }),
      ),
    })
    .nullish(),
  balances: Balances,
});

// POST /api/trips/setup/ 201 body — services.setup_trip return (verified verbatim, L1019-1034).
// IMPORTANT: this is a REDUCED shape, NOT the full Trip/Person DTOs:
//   - trip    = {id, name, currency, status}            — NO created_at
//   - persons = [{id, display_name, user, settled_by}]  — NO trip, NO status
//   - categories = [{id, name, supports_alcohol}]
// so it has its own schema rather than reusing Trip/Person (which would over-require fields the
// setup body omits). Subsequent screens re-fetch the full Trip/Person rows via their list endpoints.
export const TripSetupResult = z.object({
  trip: z.object({
    id: z.number(),
    name: z.string(),
    currency: z.string(),
    status: StatusEnum,
  }),
  persons: z.array(
    z.object({
      id: z.number(),
      display_name: z.string(),
      user: z.number().nullable(),
      settled_by: z.number().nullable(),
    }),
  ),
  categories: z.array(Category),
});

// POST /api/auth/login/ response — dj-rest-auth JWT body (also delivered as httpOnly cookies).
// GET /api/auth/user/ returns the UserDetailsSerializer object.
//
// Ф4 added the two profile fields. Both carry `.default(...)`: the LOGIN response body is built by
// dj-rest-auth from the same serializer, but a session restored from a cache written before this
// field existed would otherwise fail `.parse()` and log the user out — a hard failure over a
// decorative field. `display_name` is "" (never null — the server stores a blank string, so the
// UI needs no null branch); `photo_url` is null, which is the real, permanent "no photo" state.
export const User = z.object({
  id: z.number(),
  email: z.string(),
  display_name: z.string().default(""),
  photo_url: z.string().nullable().default(null),
});
export const Jwt = z.object({
  access: z.string(),
  refresh: z.string(),
  user: User,
});

// DRF cursor/page envelope (LedgerCursorPagination + the default paginators):
// { next, previous, results }. Generic over the row schema.
export const Paginated = <T extends z.ZodTypeAny>(row: T) =>
  z.object({
    next: z.string().nullable(),
    previous: z.string().nullable(),
    results: z.array(row),
  });

// GET /api/trips/:id/invitations/ — InvitationSerializer fields
// = [id, person, person_display_name, created_at, expires_at, accepted_at] (MEMBER-02).
// Deliberately NO token field: the raw token exists only in the create response below, and only
// its SHA-256 is stored server-side — a list row could not carry it even if we wanted one.
export const Invitation = z.object({
  id: z.number(),
  person: z.number().nullable(),
  person_display_name: z.string().nullable(),
  created_at: z.string(),
  expires_at: z.string(),
  accepted_at: z.string().nullable(),
});

// POST /api/trips/:id/invitations/ — the 201 is the list row PLUS the one and only sighting of
// the raw token. `invite_path` is the SPA route to share ("/invite/<token>"); it is a FRONTEND
// path, which is why the token never appears in an API url (and so never in an access log).
export const InvitationCreated = Invitation.extend({
  token: z.string(),
  invite_path: z.string(),
});

// POST /api/invitations/preview/ — what an UNAUTHENTICATED link-holder is shown. Minimal on
// purpose: no ids, no inviter e-mail. A leaked link must not hand personal data to whoever
// found it, so there is nothing here to leak.
export const InvitationPreview = z.object({
  trip_name: z.string(),
  currency: z.string(),
  person_display_name: z.string().nullable(),
  expires_at: z.string(),
});

// Ф6 — one message in an expense's discussion thread (GET/POST /api/expenses/:id/messages/).
//
// `author` is a USER id; `author_person` is the trip PARTICIPANT that user claimed, resolved
// server-side because the bubble is rendered in participant terms — the duet avatar colour and the
// name over the text are both keyed by Person. Both are nullable for an author who never claimed a
// participant, and the bubble then falls back to a neutral avatar rather than inventing a name.
export const ExpenseMessage = z.object({
  id: z.number(),
  expense: z.number(),
  author: z.number(),
  author_person: z.number().nullable(),
  author_name: z.string().nullable(),
  text: z.string(),
  created_at: z.string(),
  /** When set, THIS message is the expense's one pinned reminder, shown from that moment on. */
  pin_at: z.string().nullable(),
  pinned_by: z.number().nullable(),
  status: StatusEnum,
});

export const ExpenseMessageList = z.array(ExpenseMessage);

// GET /api/trips/:id/reminders/ — the two things the balances screen says that are not balances.
//
// `outstanding_total` is server-computed on purpose: the collapsed «2 брони ждут остатка — €340»
// line is a SUM OF MONEY, and the client adding up `remaining` strings to render it would be
// exactly the client-side money math the project bans.
export const Reminders = z.object({
  bookings: z.array(
    z.object({
      expense: z.number(),
      title: z.string(),
      category_name: z.string(),
      full_price: z.string(), // MONEY = string
      paid: z.string(), // MONEY = string
      remaining: z.string(), // MONEY = string
      due_date: z.string().nullable(),
      days_left: z.number().nullable(),
    }),
  ),
  outstanding_total: z.string(), // MONEY = string
  pins: z.array(
    z.object({
      expense: z.number(),
      expense_title: z.string(),
      message: z.number(),
      text: z.string(),
      pinned_by: z.string().nullable(),
      pin_at: z.string(),
    }),
  ),
});

// --------------------------------------------------------------------------- //
// Ф5 — shopping lists (apps/shopping/services.serialize_list / serialize_item).
// --------------------------------------------------------------------------- //

// One row on a list. NOTHING here is money: `qty_text` is free text («×2», «2 кг», «пара
// пучков»), which is why it is a string and not {value, unit} — the ledger's money comes from the
// receipt total at checkout, never from multiplying a list.
export const ListItem = z.object({
  id: z.number(),
  list: z.number(),
  title: z.string(),
  qty_text: z.string(),
  is_alcohol: z.boolean(),
  // Who added it / who REWROTE it / who put it in the basket, as PERSON ids (resolved to names +
  // duet avatars client-side like everywhere else). Null when that person has no claimed
  // participant yet.
  added_by_person: z.number().nullable(),
  // The row's EDITOR — a second fact next to the first author, never a replacement for it. The
  // product-wide rule the money surface already follows (`Payment.payer` is whose money it was,
  // `Payment.recorded_by` is who filed the row: two columns, both true). Null on a row nobody has
  // rewritten, which is almost every row.
  edited_by_person: z.number().nullable(),
  is_checked: z.boolean(),
  checked_by_person: z.number().nullable(),
  checked_at: z.string().nullable(),
  // The server's clock for the last check-state change — the input to the last-write-wins merge
  // (features/shopping/queue.ts). Always present; a row always has a state.
  state_at: z.string(),
});

// The list CARD (Л1): identity, progress, freshness, presence, and the expense it became.
// `state` is "active" | "archived" — a COMPUTED word, not the soft-delete `status` every other
// DTO carries (a disabled list is not returned at all).
export const ShoppingList = z.object({
  id: z.number(),
  trip: z.number(),
  name: z.string(),
  is_alcohol: z.boolean(),
  state: z.enum(["active", "archived"]),
  archived_at: z.string().nullable(),
  expense: z.number().nullable(),
  // ... and whether that expense is still ALIVE. Shopping is the one screen that points at an
  // expense without knowing its status: delete the bill a checkout minted and the card goes on
  // drawing an arrow at it. That arrow used to end in a 404 and a red «Расход не найден»; since
  // `retrieve` joined `ExpenseViewSet._ALL_OBJECTS_ACTIONS` the detail of a soft-deleted expense
  // answers 200 with the TOMBSTONE card (struck-through head, who deleted it and why,
  // «Восстановить»). That is a better landing, not a reason to drop the flag: the list still owes
  // the reader the word «удалён» BEFORE the tap, which is what this field renders.
  // `.nullable().default(null)` rather than a bare nullable, for the usual deploy-skew reason —
  // a server built before apps/shopping/services._expense_status omits the key, and a card that
  // simply cannot prove the bill is gone must render as a live link, not fail the whole parse.
  expense_status: StatusEnum.nullable().default(null),
  total_count: z.number(),
  open_count: z.number(),
  updated_at: z.string(),
  // Person ids with a live heartbeat — «Толя и Вика сейчас в списке». Never includes the viewer.
  present: z.array(z.number()),
});

export const ShoppingLists = z.array(ShoppingList);

// The list SCREEN (Л2) — the card plus every row.
export const ShoppingListDetail = ShoppingList.extend({
  items: z.array(ListItem),
});

// POST /lists/:id/checkout/ — the expense that was created, the now-archived list, and the
// carry-over list (null when nothing was left unbought).
export const CheckoutResult = z.object({
  expense: ExpenseDetail,
  list: ShoppingListDetail,
  new_list: ShoppingListDetail.nullable(),
});

// POST /lists/:id/presence/ — the heartbeat echoes back who else is there, so one call both
// announces the viewer and answers the question the viewer has.
export const PresenceResult = z.object({ present: z.array(z.number()) });

// --------------------------------------------------------------------------- //
// Inferred TS types — the single source of DTO types for the whole SPA.
// --------------------------------------------------------------------------- //
export type Status = z.infer<typeof StatusEnum>;
export type TripT = z.infer<typeof Trip>;
export type PersonT = z.infer<typeof Person>;
export type ActorRefT = z.infer<typeof ActorRef>;
export type ExpenseReadT = z.infer<typeof ExpenseRead>;
export type BreakdownT = z.infer<typeof Breakdown>;
export type BalancesT = z.infer<typeof Balances>;
export type ExpenseResultT = z.infer<typeof ExpenseResult>;
export type ExpenseDetailT = z.infer<typeof ExpenseDetail>;
export type ReportsT = z.infer<typeof Reports>;
export type SettlementT = z.infer<typeof Settlement>;
export type CategoryT = z.infer<typeof Category>;
export type CategoryKindT = z.infer<typeof CategoryKind>;
export type BookingT = z.infer<typeof BookingRead>;
export type BookingStatusT = z.infer<typeof BookingStatus>;
export type BookingOutcomeT = z.infer<typeof BookingOutcome>;
/** The list-row booking summary (status + outcome + full price) — what a FEED row may read. */
export type BookingSummaryT = z.infer<typeof BookingSummary>;
export type ExpenseMessageT = z.infer<typeof ExpenseMessage>;
export type RemindersT = z.infer<typeof Reminders>;
export type CategoryListT = z.infer<typeof CategoryList>;
export type TripSetupResultT = z.infer<typeof TripSetupResult>;
export type ReceiptReadT = z.infer<typeof ReceiptRead>;
export type UserT = z.infer<typeof User>;
export type JwtT = z.infer<typeof Jwt>;
export type InvitationT = z.infer<typeof Invitation>;
export type InvitationCreatedT = z.infer<typeof InvitationCreated>;
export type InvitationPreviewT = z.infer<typeof InvitationPreview>;
export type ListItemT = z.infer<typeof ListItem>;
export type ShoppingListT = z.infer<typeof ShoppingList>;
export type ShoppingListDetailT = z.infer<typeof ShoppingListDetail>;
export type CheckoutResultT = z.infer<typeof CheckoutResult>;
export type PaginatedT<T> = { next: string | null; previous: string | null; results: T[] };
