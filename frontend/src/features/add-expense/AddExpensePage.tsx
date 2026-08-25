// AddExpensePage.tsx — the Ф2 expense form v2, in BOTH of its modes.
//
//   /trips/:tripId/expenses/new        → AddExpensePage   (EXP-02, a single POST /api/expenses/)
//   /trips/:tripId/expenses/:id/edit   → EditExpensePage  (UX-04, a single PUT  /api/expenses/:id/)
//
// WHAT REPLACED WHAT. The A→H branching survey (steps.tsx + surveyReducer.ts, both deleted) asked
// seven numbered questions down 2.8 screens and cost ~10 taps, 4 typed numbers and a typed title
// for a dinner. v2 asks NOTHING it can answer itself: every section whose default is already right
// lives as a one-line FACT ROW («Участвуют все 6 · по €31.07»), the bill total is the first field
// and opens focused, and the title writes itself from the clock and the category. The acceptance
// criterion is one screen, SIX taps and TWO numbers for the typical dinner — one of those taps is
// the «+» that opened this screen, so five of them happen in here: expand «Алкоголь», two drinker
// faces, the alcohol amount field, «Записать».
//
// SECTION ORDER IS FIXED, and it is the flow artboards' footnote, not this file's opinion:
//   Сумма → Категории → Участвуют → Ели → Отдельные блюда (conditional) → Алкоголь → Платил → CTA.
// Ш3 draws no dish section only because that bill has none — «Отдельные блюда» appears exactly when
// somebody's «ел» is cleared (`showPersonalItems`), and it sits ABOVE «Алкоголь» when it does.
//
// Ф6 ADDS ONE SIBLING TO THAT ORDER AND REPLACES NOTHING IN IT: «Бронь и предоплата» / «Жильё и
// предоплата», rendered only for a category whose `kind` takes a booking, sits between «Алкоголь»
// and «Платил» — the one gap the order leaves. It is placed there rather than higher because
// «Кто внёс» inside it IS «Кто платил» for a prepaid booking (which is why the payer section is
// then ABSENT), and two controls answering the same question must be adjacent. For every seeded
// booking category `supports_alcohol` is false, so «Ели» / «Отдельные блюда» / «Алкоголь» are not
// on screen at all and it lands directly after «Участвуют», exactly where Ф6 drew it.
//
// ARCHITECTURE — one state owner, four pure modules, twelve dumb sections:
//   · `expenseFormReducer` owns the whole draft (total included — v1 split the total between RHF
//     and the reducer and the live tally read the wrong one for a release; there is no second
//     owner here any more, and no `useForm`). Its transitions delegate every bound and every
//     reconcile to the pure layer.
//   · `autoTitle` / `payerBalance` / `componentClamps` / `tally` own ALL the arithmetic. This file
//     adds exactly ONE numeric helper — `perHeadMinor`, the per-head ОРИЕНТИР the design asks for
//     in three places — and it carries the same header contract they do (see below).
//   · `formSections.tsx` renders. It holds no state and no money math; money reaches it already
//     formatted, as a string.
//   · `addExpenseSchema` still validates the two scalars and still owns `isValidMoney` — the guard
//     that keeps an over-precise «2.001» or a pasted «-5.00» from becoming a raw English DRF 400.
//
// THE CLIENT NEVER PRESENTS ITS OWN MONEY AS AUTHORITATIVE. «по €31.07», «по €27.00 на пившего» and
// the mint «еда … + алкоголь …» sentence are ОРИЕНТИР and ship with the disclaimer the artboard
// draws under them; the server computes the real split and returns it. That is the project's core
// value, and it is why the estimate lives in one clearly-labelled function instead of being spread
// over the render.
//
// PRESERVED FROM v1 DELIBERATELY (each one is a bug that already shipped once):
//   · domain-400 → section routing + the conflict / forbidden / retryable banners;
//   · a STABLE per-attempt Idempotency-Key, minted once in a ref and reused across retries;
//   · the `isValidMoney` submit guards on every free-typed money string;
//   · `window.scrollTo` only — never the element focus-scroll API (banned by a11y.sweep.test.tsx).
//
// THREE THINGS THIS SCREEN DOES THAT NO SCREEN IN THIS APP DID BEFORE (Ф2 §9, §10, §11):
//   · IT REMEMBERS. `formDraft.ts` persists the create-mode draft, so «черновик новой записи живёт
//     до записи (переживает уход с экрана)» is literally true — leaving for trip settings, a
//     backgrounded phone, or a cold tab all come back to the same half-filled bill. Never in edit
//     mode (the record is already durable server-side), and cleared the moment a create succeeds.
//   · IT CAN BE UNDONE. The record goes to the server the instant «Записать» is tapped — that is
//     what makes it survive a dying phone in a taverna — and a 5-second toast «Записано · €186.40»
//     offers «Отменить», which is a REAL audited soft-delete (undoDelete.ts), not a client-side
//     buffer. The route change waits for that toast: an undo that the router can unmount out from
//     under the user is not an undo.
//   · IT OFFERS THE LAST MEAL. «Как вчера» copies the composition of the newest food bill of the
//     last 48 hours — category, eaters, drinkers, payer — and NOT one amount from it. It sits at
//     the very top of the form body (Ш0's markup; pattern 16's prose says «над категориями» and
//     the artboard wins), and nothing is applied without a tap.
//
// THE «DISH» ERROR STEP IS CLOSED HERE (docs/NEXT-STEPS.md §4.5). The three dish rejections now
// resolve to a step, which means `onSurveyError` takes the `setStepError` branch instead of the
// banner — so without a render site and a DOM anchor they would show NOTHING. This change ships
// both: every section carries `data-step`, and `stepError` renders at whichever section owns it,
// not only at "G". The dish block is also rendered whenever a DISH error is on screen even if no
// dish row exists, because PERSONAL_ITEM_UNKNOWN_PERSON is precisely the case where the section
// might otherwise be hidden.

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";

import { createExpense, editExpense, getExpense, listExpenses } from "../../api/expenses";
import { listCategories, selectableCategories } from "../../api/trips";
import { queryKeys } from "../../api/queryKeys";
import type { CategoryT } from "../../api/dto";
import { supportsBooking, supportsStay } from "../../api/dto";
import { domainCodeToStep, domainMessage, toUiError } from "../../lib/errors";
import type { SurveyStep } from "../../lib/errors";
import { newIdempotencyKey } from "../../lib/idempotency";
import { formatParts } from "../../lib/money";
import { useActiveTrip } from "../../app/ActiveTripProvider";
import { useSession } from "../../app/SessionProvider";
import { AppShell, Avatar, Banner, Button, EmptyState, Segmented, Toast } from "../../components";
import type { NavItem } from "../../components";
import { EditReasonSheet } from "./EditReasonSheet";
import { parseLocalDay } from "./autoTitle";
import { clearDraft, draftHasContent, readDraft, restoreDraft, toDraft, writeDraft } from "./formDraft";
import { applyLastLike, describeLastLike, findLastLike } from "./lastLikeYesterday";
import { undoExpense } from "./undoDelete";
import {
  AlcoholSection,
  AmountCard,
  CategoryChips,
  DatePanel,
  FaceToggleRow,
  FactRow,
  FactRowCard,
  PayerSection,
  PaymentCounter,
  PersonalItemsSection,
  ReconcileNotice,
  SectionCard,
  collectiveCount,
} from "./formSections";
import {
  alcoholMinorOf,
  commitTotalEdit,
  dishesMinorOf,
  drinkers,
  eaters,
  expenseFormReducer,
  formatMinorUnits,
  includedMembers,
  initialFormState,
  payerAmountFor,
  payerAmounts,
  payerBalanceInputFor,
  sectionForStep,
  sharedFoodMinorOf,
  showPersonalItems,
  totalMinorOf,
} from "./expenseFormReducer";
import type {
  ExpenseFormAction,
  ExpenseFormState,
  FormMember,
  SectionKey,
} from "./expenseFormReducer";
import { counterStateFor, shouldOfferLevelUp } from "./payerBalance";
import { computeTally, toMinorUnits } from "./tally";
import { toPayload } from "./toPayload";
import type { BookingOverlay } from "./toPayload";
import {
  BookingSection,
  bookingCtaSubtext,
  bookingDraftIsMeaningful,
  emptyBookingDraft,
} from "./BookingSection";
import type { BookingDraft } from "./BookingSection";
import { computeBookingHints } from "./bookingHints";
import { addExpenseSchema, isPositiveMoney, isValidMoney } from "./addExpenseSchema";
import styles from "./AddExpensePage.module.css";

const EDIT_SUCCESS_TOAST = "Расход изменён";
/** Brief delay so the edit's success toast is visible before the route changes. */
const TOAST_BEFORE_NAV_MS = 700;
/**
 * The undo window, verbatim from Ш6 / pattern 15: «тост 5с». It is also how long the screen waits
 * before moving on — see {@link ExpenseSurveyPage}'s `leaveAfterWrite`.
 */
const UNDO_TOAST_MS = 5000;
const TRIPS_ROUTE = "/trips";
/**
 * The ONE 409 code this screen must not read as "your write may already have landed".
 *
 * Spelled out rather than imported because the SPA has no generated code vocabulary yet — the
 * codes travel as strings from `apps/expenses/services.py` and every other screen names them the
 * same way (`ui.code === "PERSON_ALREADY_CLAIMED"` in MembersPage, and so on).
 */
const DEPOSIT_ALREADY_RETURNED = "DEPOSIT_ALREADY_RETURNED";

// --------------------------------------------------------------------------- //
// The page's own reducer wrapper: form state + «did a human touch this?»       //
// --------------------------------------------------------------------------- //

/**
 * The sections a «правка из карточки» link may open the form on (the flow footnote: «Правка из
 * карточки открывает форму с якорем на нужной секции»).
 *
 * `SectionKey` plus `"amount"`, because the commonest correction of all — a mistyped total — has no
 * collapsible section: the amount card is always on screen, so the anchor only has to scroll to it.
 */
export type AnchorSection = SectionKey | "amount";

const ANCHOR_SECTIONS: readonly AnchorSection[] = [
  "amount",
  "date",
  "participants",
  "eaters",
  "dishes",
  "alcohol",
  // Ф6 — «правка из карточки» on a booking lands here (the price, the dates, the deposit).
  "booking",
  "payers",
];

/**
 * Read the `?section=` anchor off an edit link, or undefined.
 *
 * An UNKNOWN value is undefined, not an error: the link is written by another screen (the expense
 * card, phase 3) and by anybody who pastes a URL. A form that refused to open because it did not
 * recognise a query parameter would be a worse answer than a form that simply opens at the top.
 */
export function parseAnchor(raw: string | null | undefined): AnchorSection | undefined {
  if (raw == null) return undefined;
  return ANCHOR_SECTIONS.find((s) => s === raw);
}

/**
 * The page's state: the form draft the reducer owns, plus ONE bit the reducer has no business
 * knowing — whether a HUMAN has touched this form yet.
 *
 * That bit answers two questions that would otherwise need a diff against a re-derived seed:
 *   · may a draft be written? (no — writing on mount would persist the machine's own defaults, and
 *     restoring those would suppress «Как вчера» on a form that is genuinely empty);
 *   · is «Как вчера» still on offer? (only «в пустой форме», Ф2 §10).
 */
interface PageState {
  form: ExpenseFormState;
  touched: boolean;
}

/**
 * The two actions the PAGE owns, on top of the reducer's own vocabulary.
 *
 * `__replace` is how a whole state computed OUTSIDE the reducer gets in — `restoreDraft` and
 * `applyLastLike` are pure functions over the state, deliberately not reducer cases, so that the
 * draft format and the accelerator stay testable without the machine. `touched` rides along
 * because the two callers disagree about it: a restored draft is content the user typed EARLIER
 * (so: touched, and «Как вчера» stands down), and «Применить» is a tap (so: touched too) — but a
 * future caller that seeds rather than edits must be able to say otherwise.
 *
 * `__seedCategory` exists ONLY to keep the machine's own first-category selection from counting as
 * a human edit. It is the same `setCategory` transition; the difference is who asked for it.
 */
type PageAction =
  | ExpenseFormAction
  | { type: "__replace"; state: ExpenseFormState; touched: boolean }
  | { type: "__seedCategory"; categoryId: number; supportsAlcohol: boolean; name: string };

/**
 * Actions that are the MACHINE talking, or that change nothing a payload carries. Everything else
 * is a human, and marks the form touched.
 *
 * `toggleSection` is here on purpose: opening a fact row to LOOK at it is not content. Opening
 * «Алкоголь» does mark the form touched, but through the separate `setAlcohol` the page dispatches
 * alongside it — which is exactly right, because that one changes the bill.
 */
const MACHINE_ACTIONS: ReadonlySet<ExpenseFormAction["type"]> = new Set([
  "reseed",
  "hydrate",
  "setExistingTitles",
  "expandSection",
  "toggleSection",
]);

function pageReducer(state: PageState, action: PageAction): PageState {
  if (action.type === "__replace") {
    return { form: action.state, touched: action.touched };
  }
  if (action.type === "__seedCategory") {
    const form = expenseFormReducer(state.form, {
      type: "setCategory",
      categoryId: action.categoryId,
      supportsAlcohol: action.supportsAlcohol,
      name: action.name,
    });
    return form === state.form ? state : { form, touched: state.touched };
  }
  const form = expenseFormReducer(state.form, action);
  // A transition that changed nothing cannot have been a human doing something either — the
  // reducer returns its own state by reference for exactly these no-ops.
  if (form === state.form) return state;
  return { form, touched: state.touched || !MACHINE_ACTIONS.has(action.type) };
}

// --------------------------------------------------------------------------- //
// The ONE piece of arithmetic this file owns                                   //
// --------------------------------------------------------------------------- //

/**
 * THE PER-HEAD ОРИЕНТИР — «по €31.07», «по €27.00 на пившего» — in integer minor units.
 *
 * SAME CONTRACT AS tally.ts / payerBalance.ts / componentClamps.ts, and it is here because it is a
 * DIVISION and none of them divide: tally sums, the other two subtract. Rather than teach one of
 * them a fifth operation, the division lives in exactly one function, is used by every caller that
 * needs it, and says out loud what it is:
 *
 *   · INTEGER MINOR UNITS ONLY. `Math.floor` on a safe integer is exact, and the half-up decision
 *     is made by comparing `2 * remainder` with `heads` — both integers. No float ever holds a
 *     money value, so the «never float in the money path» rule holds even though this is a display
 *     helper (CR-03 covers display helpers precisely because they used to round-trip through
 *     IEEE-754).
 *   · DISPLAY ONLY, AND IT IS NOT THE SPLIT. The server allocates by largest remainder, so the
 *     real shares are 31.07/31.07/31.07/31.07/31.06/31.06 — this single rounded number is the
 *     group's rule of thumb, not anybody's share. Every place it appears ships with
 *     «— ориентир; точные доли посчитает сервер».
 *   · `null` when there is nothing to divide (no bill yet, or nobody to divide it between), so a
 *     caller cannot accidentally render «по €0.00» on an empty form.
 */
function perHeadMinor(amountMinor: number, heads: number): number | null {
  if (heads <= 0 || amountMinor <= 0) return null;
  const whole = Math.floor(amountMinor / heads);
  const remainder = amountMinor - whole * heads;
  return 2 * remainder >= heads ? whole + 1 : whole;
}

// --------------------------------------------------------------------------- //
// Copy helpers (the artboards' own words)                                      //
// --------------------------------------------------------------------------- //

/**
 * «на шестерых» / «на пятерых» / «на двоих» — the head count spelled out in the genitive, as every
 * artboard string does («еда €108.00 на пятерых», «сегодня · на шестерых · по €31.07»). Digits are
 * never used for a head count in this design. Beyond ten the collective numerals stop being idiomatic,
 * so it degrades to «на 11 человек» — grammatical for every count this app can reach.
 */
const HEAD_GENITIVE: readonly string[] = [
  "",
  "одного",
  "двоих",
  "троих",
  "четверых",
  "пятерых",
  "шестерых",
  "семерых",
  "восьмерых",
  "девятерых",
  "десятерых",
];

function headCountPhrase(n: number): string {
  const word = n > 0 && n < HEAD_GENITIVE.length ? HEAD_GENITIVE[n] : null;
  return word ? `на ${word}` : `на ${n} человек`;
}

// «пили двое» (Ш4) and «Платили двое» (Ш5) — the NOMINATIVE collective numeral, which is
// `collectiveCount` in formSections.tsx. It used to be a second private table here plus a
// `headCountPhrase(n).replace("на ", "")` at the payer row — and that `.replace` left a GENITIVE
// where the row needs a subject, so the multi-payer row read «Платили двоих» against an artboard
// that reads «Платили двое». One table, one helper, both call sites.

/** «сегодня» · «вчера» · «21.08» — the word after «Дата: » and the head of the CTA subtext. */
function dateWordFor(state: ExpenseFormState): string {
  if (state.datePreset === "today") return "сегодня";
  if (state.datePreset === "yesterday") return "вчера";
  const day = parseLocalDay(state.date);
  if (!day) return state.date;
  const dd = String(day.getDate()).padStart(2, "0");
  const mm = String(day.getMonth() + 1).padStart(2, "0");
  return `${dd}.${mm}`;
}

/**
 * Scroll the viewport to a section by its `data-step`, with a header offset.
 *
 * `window.scrollTo` ONLY — never the element focus-scroll API (CLAUDE.md §5: it breaks the embedded
 * preview, and `a11y.sweep.test.tsx` fails the build on the call form). The selector is `~=` because
 * the alcohol section answers to TWO steps: ALCOHOL_EXCEEDS_TOTAL routes to "E" and
 * ALCOHOL_REQUIRES_DRINKER to "F", and v2 draws them as one card.
 */
function safeScrollTo(selector: string) {
  if (typeof document === "undefined") return;
  const el = document.querySelector(selector) as HTMLElement | null;
  if (!el || typeof window === "undefined") return;
  const rect = el.getBoundingClientRect();
  const top = (window.pageYOffset || document.documentElement.scrollTop || 0) + rect.top - 88;
  try {
    window.scrollTo({ top, behavior: "smooth" });
  } catch {
    window.scrollTo(0, top);
  }
}

function safeScrollToStep(step: string) {
  safeScrollTo(`[data-step~="${step}"]`);
}

/**
 * Scroll to a section by NAME rather than by error step — the «правка из карточки» anchor.
 *
 * A second attribute rather than a reuse of `data-step`, because the two vocabularies genuinely
 * differ: «Ели» and the date panel own no domain error code and therefore have no step at all,
 * while «Алкоголь» owns two. An anchor has to reach every section a card can link to, including
 * the ones no rejection can point at.
 */
function safeScrollToSection(section: AnchorSection) {
  safeScrollTo(`[data-section="${section}"]`);
}

/** Build the per-tripId nav href map for AppShell (add stays active here). */
function tripHrefFor(tripId: number) {
  return (item: NavItem): string => {
    switch (item) {
      case "trips":
        return TRIPS_ROUTE;
      case "add":
        return `/trips/${tripId}/expenses/new`;
      default:
        return `/trips/${tripId}/${item}`;
    }
  };
}

export interface ExpenseSurveyPageProps {
  /**
   * When present the screen EDITS that expense (UX-04) instead of creating a new one: it hydrates
   * the draft from GET /api/expenses/:id/ and submits a full-replace PUT with a required reason.
   */
  expenseId?: number;
  /**
   * EDIT ONLY — open the form with this section expanded and scrolled to («правка из карточки
   * открывает форму с якорем на нужной секции»). Ignored in create mode, where the form has just
   * been seeded and there is nothing to point at.
   */
  anchor?: AnchorSection;
}

export function ExpenseSurveyPage({ expenseId, anchor }: ExpenseSurveyPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { tripId, trip, persons, currency, minorUnits, isLoading: tripLoading } = useActiveTrip();
  const { user } = useSession();
  const isEdit = expenseId !== undefined;

  // The participant the signed-in user claimed (MEMBER-02), if any — the default payer and the
  // person the fact row calls «(вы)». Guided setup creates every Person unlinked, so this is
  // undefined until someone uses «Это я»; the reducer then falls back to the first person.
  const viewerMemberId = user ? persons.find((p) => p.user === user.id)?.id : undefined;

  // The roster as the form sees it (presentation facts only; isPayerNode = settled_by null).
  const members: FormMember[] = useMemo(
    () =>
      persons.map((p) => ({
        id: p.id,
        name: p.display_name,
        isPayerNode: p.settled_by === null,
      })),
    [persons],
  );

  // The trip's OWN category list (UX-10) — the single source of truth for the chips AND for
  // `supports_alcohol`, which gates «Ели», «Отдельные блюда» and «Алкоголь». No client-side
  // category vocabulary, no guessed ids.
  const categoriesQuery = useQuery({
    queryKey: queryKeys.categories(tripId),
    queryFn: () => listCategories(tripId),
    enabled: Number.isFinite(tripId),
    // The app-wide default is false (main.tsx), deliberately. This ONE query opts back in because
    // the «+» chip opens trip-settings in another tab: coming back to this one is exactly the
    // moment a newly created category must appear.
    refetchOnWindowFocus: true,
  });
  const cachedCategories = queryClient.getQueryData<CategoryT[]>(queryKeys.tripCategories(tripId));
  const categories = useMemo(
    () => selectableCategories(categoriesQuery.data ?? cachedCategories),
    [categoriesQuery.data, cachedCategories],
  );

  // EDIT: the expense being changed. `enabled` keeps this a no-op in create mode.
  const detailQuery = useQuery({
    queryKey: queryKeys.expense(tripId, expenseId ?? 0),
    queryFn: () => getExpense(expenseId as number),
    enabled: isEdit && Number.isFinite(tripId) && Number.isFinite(expenseId),
  });

  const [page, dispatch] = useReducer(pageReducer, members, (m) => ({
    form: initialFormState({ members: m, viewerMemberId, minorUnits }),
    touched: false,
  }));
  const state = page.form;
  /** Has a human done anything here yet? See {@link PageState}. */
  const touched = page.touched;

  // The lazy initializer runs ONCE, with the empty roster (persons resolve after mount). Re-seed the
  // draft the first time the real roster arrives so included/ate/payers reflect the trip. Guarded by
  // a ref so a refetch can never clobber a half-filled form.
  //
  // IT ALSO WAITS FOR THE TRIP, because `minorUnits` is derived from the trip's currency and the
  // reducer stores it: seeding at the default 2 for a 0-minor-unit currency would make every parse
  // in the machine wrong. The wait is released as soon as the trip query settles either way, so a
  // failed trip fetch degrades to the default instead of hanging the form.
  //
  // IT IS ALSO WHERE A SAVED DRAFT COMES BACK (Ф2 §11). The stored blob is laid over a freshly
  // SEEDED state — never used as one — so the roster, the currency and the minor units are always
  // the trip's, and only what the user typed and tapped is restored. A draft with nothing in it is
  // deleted rather than restored, because restoring it would mark the form touched and stand
  // «Как вчера» down on a form that is in fact empty.
  const seededRef = useRef(false);
  const draftCategoryRef = useRef(0);
  const [draftDecided, setDraftDecided] = useState(false);
  useEffect(() => {
    if (seededRef.current || members.length === 0) return;
    if (isEdit) return; // edit seeds from the expense instead — see the hydrate effect below
    if (currency === "" && tripLoading) return;
    seededRef.current = true;

    // The same carry-over `reseed` performs (invariant 6): if the category list resolved before the
    // roster, a category is already chosen and re-seeding must not wipe it back to 0.
    const seed = initialFormState({
      members,
      viewerMemberId,
      minorUnits,
      existingTitles: state.existingTitles,
      categoryId: state.categoryId,
      categorySupportsAlcohol: state.categorySupportsAlcohol,
      categoryName: state.categoryName,
    });

    const draft = Number.isFinite(tripId) ? readDraft(tripId) : null;
    if (draft !== null && draftHasContent(draft)) {
      draftCategoryRef.current = draft.categoryId;
      dispatch({ type: "__replace", state: restoreDraft(seed, draft), touched: true });
    } else {
      if (draft !== null) clearDraft(tripId);
      dispatch({ type: "reseed", members, viewerMemberId, minorUnits });
    }
    setDraftDecided(true);
  }, [
    members,
    viewerMemberId,
    isEdit,
    minorUnits,
    currency,
    tripLoading,
    tripId,
    state.existingTitles,
    state.categoryId,
    state.categorySupportsAlcohol,
    state.categoryName,
  ]);

  // Select the first category as soon as the list arrives — the common case stays one tap shorter,
  // and the auto-title needs a category NAME to generate from. Runs once (a ref, not a
  // `categoryId === 0` test) so a refetch mid-entry can never silently undo the user's choice.
  const categorySeededRef = useRef(false);
  useEffect(() => {
    if (categorySeededRef.current || categories.length === 0) return;
    // EDIT: the expense already HAS a category; picking the first would re-file the bill under
    // «Еда» the moment the list resolved.
    if (isEdit) return;
    // WAIT FOR THE DRAFT DECISION. A restored draft names its own category, and seeding the first
    // one before knowing that would re-file a half-entered bill — the create-mode twin of the edit
    // bug above. `draftDecided` is state rather than a ref precisely so this effect re-runs once
    // the answer exists.
    if (!draftDecided) return;
    categorySeededRef.current = true;
    // A drafted category the trip STILL offers is kept. One it has since removed is not: the CTA
    // would be disabled on a form that looks complete, with nothing on screen saying why.
    const drafted = draftCategoryRef.current;
    if (drafted > 0 && categories.some((c) => c.id === drafted)) return;
    const first = categories[0];
    dispatch({
      type: "__seedCategory",
      categoryId: first.id,
      supportsAlcohol: first.supports_alcohol,
      name: first.name,
    });
  }, [categories, isEdit, draftDecided]);

  const selectedCategory = categories.find((c) => c.id === state.categoryId);
  // The submit gate: is the selected id actually one of the trip's SELECTABLE categories? That
  // covers both the cold deep-link window (list not arrived, nothing selected) and a category
  // removed in another tab while this form was open.
  const categoryChosen = selectedCategory !== undefined;

  // Same-day titles, for the «(2)» duplicate suffix (pattern 12). A separate cache key from the
  // history feed's infinite query — same prefix, so `invalidateQueries(['history', tripId])` still
  // refreshes it, but the two never share a cache entry with different shapes.
  const sameDayQuery = useQuery({
    queryKey: [...queryKeys.history(tripId), "same-day-titles"],
    queryFn: () => listExpenses(tripId),
    enabled: !isEdit && Number.isFinite(tripId),
  });
  const sameDayTitles = useMemo(
    () =>
      (sameDayQuery.data?.results ?? [])
        .filter((row) => row.date === state.date && row.status === "active" && row.title !== "")
        .map((row) => row.title),
    [sameDayQuery.data, state.date],
  );
  useEffect(() => {
    if (isEdit) return;
    dispatch({ type: "setExistingTitles", titles: sameDayTitles });
  }, [sameDayTitles, isEdit]);

  // ── «Как вчера» (Ш0, pattern 16) ──────────────────────────────────────────
  //
  // The FULL category list, tombstones included: a bill filed under a category the trip has since
  // removed still has to resolve its name and its `supports_alcohol` flag, or the accelerator
  // would silently stop offering the trip's meals the day somebody tidied the category list.
  const allCategories = useMemo(
    () => categoriesQuery.data ?? cachedCategories ?? [],
    [categoriesQuery.data, cachedCategories],
  );

  // WHICH bill to enrich — deliberately NOT the same question `findLastLike` answers. The feed row
  // carries {id, category, date, status, created_at} and NOTHING about who ate or drank, so a
  // suggestion cannot be built from it; the detail has to be fetched. This picks the newest FOOD
  // bill that is not a tombstone, and asks nothing about the 48-hour window, the participations or
  // the tie-break — those stay the pure module's, applied to the enriched candidate below. The
  // feed is ordered `-date,-id` server-side, so "newest" is just the first match.
  const candidateRow = useMemo(() => {
    if (isEdit) return null;
    const rows = sameDayQuery.data?.results ?? [];
    return (
      rows.find(
        (row) =>
          row.status === "active" &&
          (allCategories.find((c) => c.id === row.category)?.supports_alcohol ?? false),
      ) ?? null
    );
  }, [isEdit, sameDayQuery.data, allCategories]);

  const candidateQuery = useQuery({
    queryKey: queryKeys.expense(tripId, candidateRow?.id ?? 0),
    queryFn: () => getExpense(candidateRow?.id as number),
    enabled: !isEdit && candidateRow !== null && Number.isFinite(tripId),
  });

  /**
   * The offer, or null. `findLastLike` makes every real decision here — food, active, ≤48h,
   * something to copy — over ONE enriched candidate.
   *
   * `created_at` comes from the FEED row and everything else from the DETAIL, because the detail
   * response has no `created_at` at all and the window clock is the moment the bill was WRITTEN,
   * never its calendar date.
   */
  const suggestion = useMemo(() => {
    const detailData = candidateQuery.data;
    if (isEdit || candidateRow === null || !detailData) return null;
    const category = allCategories.find((c) => c.id === detailData.expense.category);
    return findLastLike(
      [
        {
          id: detailData.expense.id,
          categoryId: detailData.expense.category,
          categoryName: category?.name ?? "",
          categorySupportsAlcohol: category?.supports_alcohol ?? false,
          status: detailData.expense.status,
          createdAt: candidateRow.created_at,
          participations: detailData.participations.map((p) => ({
            person: p.person,
            ate: p.ate,
            drank: p.drank,
          })),
          payers: detailData.payments.map((p) => p.payer),
        },
      ],
      new Date(),
    );
  }, [isEdit, candidateRow, candidateQuery.data, allCategories]);

  // EDIT: hydrate the whole draft from the recorded expense, ONCE, after the roster AND the detail
  // AND the category list have arrived. All three are prerequisites (commit f2747ef): without the
  // category, `supportsAlcohol` defaults false, the eater/dish/alcohol sections vanish, and an
  // untouched save silently re-splits a bill over people who did not eat.
  const hydratedRef = useRef(false);
  // The same fact as `hydratedRef`, as STATE: the ref is what the render gate below gets to read
  // synchronously, and this is what lets the anchor effect run once the hydrated sections actually
  // exist in the DOM. A ref alone cannot wake an effect.
  const [hydrated, setHydrated] = useState(false);
  const detail = detailQuery.data;
  const categoriesResolved = categoriesQuery.isSuccess || cachedCategories !== undefined;
  useEffect(() => {
    if (!isEdit || hydratedRef.current || members.length === 0 || !detail) return;
    if (!categoriesResolved) return;
    hydratedRef.current = true;
    // Look the category up in the FULL list (tombstones included): the sections must render the way
    // the bill was actually entered. Whether it is still a legal CHOICE is `categoryChosen`.
    const recorded = (categoriesQuery.data ?? cachedCategories ?? []).find(
      (c) => c.id === detail.expense.category,
    );
    dispatch({
      type: "hydrate",
      members,
      minorUnits,
      categoryId: detail.expense.category,
      categorySupportsAlcohol: recorded?.supports_alcohol ?? detail.alcohol_lines.length > 0,
      categoryName: recorded?.name ?? "",
      title: detail.expense.title,
      date: detail.expense.date,
      total: detail.expense.total,
      participations: detail.participations.map((p) => ({
        person: p.person,
        ate: p.ate,
        drank: p.drank,
      })),
      alcoholLines: detail.alcohol_lines.map((l) => ({
        mode: l.kind === "volume" ? ("by-volume" as const) : ("by-item" as const),
        unitPrice: l.unit_price,
        // `qty` is a DecimalField(decimal_places=4): the server returns a whole by-item COUNT as
        // "3.0000", which the submit guard (/^\d+$/) would refuse, so an untouched edit of any
        // «Поштучно» line could not be saved at all. Trimming an all-zero fraction is a FORMAT fix
        // at the boundary, not money math — 1.05 survives untouched.
        qty:
          l.kind === "item"
            ? l.qty.replace(/\.0+$/, "")
            : l.qty.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, ""),
      })),
      // THE READ HALF OF THE DISH CONTRACT IS LIVE, and `ExpenseDetail` DECLARES the key: the
      // server emits `personal_items` on every expense (docs/NEXT-STEPS.md §4.1), `api/dto.ts`
      // parses it, and an edit hydrates the recorded dish rows. This used to read the field through
      // a local `as unknown as {…}` cast, under a comment saying the schema did not know the key
      // and the array was therefore always empty — untrue since the Ф3 merge, and the cast hid the
      // one difference that IS real: the owner is optional on the wire. The schema tolerates both
      // spellings (`person`, and the Ф2 brief's `member_id`), exactly as ExpenseDetailPage reads
      // them, and a row that names NEITHER is dropped rather than hydrated onto an undefined owner
      // — such a row has no avatar, no name, and would be sent back as a dish belonging to nobody.
      personalItems: (detail.personal_items ?? []).flatMap((i) => {
        const owner = i.person ?? i.member_id;
        return owner == null ? [] : [{ person: owner, title: i.title ?? "", amount: i.amount }];
      }),
      // Ф6 — CARRY THE RECORDED DAY BACK. The composite edit is a FULL REPLACE, so a payment
      // that arrives here without its date is re-dated to the expense's own day on save. For an
      // ordinary bill that is a no-op (they all happened that day); for a part-paid booking it
      // erases «внёс Женя · 21.08 / внёс Толя · 25.08» — an untouched save silently rewriting a
      // money fact. `paidOn` rides through the reducer and back out via `payerAmounts`.
      payers: detail.payments.map((pay) => ({
        memberId: pay.payer,
        amount: pay.amount,
        paidOn: pay.paid_on ?? null,
      })),
    });

    // Ф6 — hydrate the booking half. THE SUM FIELD SHOWS THE PRICE (that is what the field means
    // once a booking exists) and the recorded total is held aside so the edit can send it back
    // unchanged, without the client ever adding the payments up itself. `on` is true exactly while
    // the booking is not yet paid in full — which is exactly when the price and the recorded total
    // differ, and therefore when the field has to read «Цена брони».
    const recordedBooking = detail.booking;
    if (recordedBooking) {
      setRecordedTotal(detail.expense.total);
      // WHICH SHAPE the recorded booking actually is, from the FACTS it carries rather than from
      // the category it currently sits under: a row with dates, an address, a listing or a deposit
      // needs a `stay` category to keep them. Read once, here, off the server's own row — the draft
      // beside it is editable, and a half-cleared address must not turn a villa into an excursion.
      const hasRoof =
        recordedBooking.check_in !== null ||
        recordedBooking.check_out !== null ||
        recordedBooking.address !== "" ||
        recordedBooking.listing_url !== "" ||
        recordedBooking.deposit !== null;
      setRecordedBookingShape(hasRoof ? "stay" : "booking");
      setBooking({
        on: recordedBooking.status === "booked",
        paidNow: "",
        payer: 0,
        dueDate: recordedBooking.due_date ?? "",
        checkIn: recordedBooking.check_in ?? "",
        checkOut: recordedBooking.check_out ?? "",
        address: recordedBooking.address,
        listingUrl: recordedBooking.listing_url,
        depositOn: recordedBooking.deposit !== null,
        depositAmount: recordedBooking.deposit?.amount ?? "",
        depositHolder: recordedBooking.deposit?.holder ?? 0,
      });
      // The hydrate above seeded the field with the RECORDED total; a booking's field is the
      // PRICE. One dispatch, right after, rather than a branch inside `hydrate`: the reducer has
      // no idea what a booking is, and this keeps it that way.
      dispatch({ type: "setTotal", total: recordedBooking.full_price });
    }
    setHydrated(true);
  }, [
    isEdit,
    members,
    detail,
    categoriesResolved,
    categoriesQuery.data,
    cachedCategories,
    minorUnits,
  ]);

  // EDIT: «правка из карточки открывает форму с якорем на нужной секции». Runs ONCE, and only
  // after hydration — the section the card is pointing at may not be rendered at all until then
  // («Отдельные блюда» exists only once a dish does), so a scroll fired any earlier lands nowhere
  // and, being a scroll, fails silently. `expandSection` rather than `toggleSection`: an anchor
  // OPENS a section, and a second link to an already-open one must not fold it shut.
  const anchoredRef = useRef(false);
  useEffect(() => {
    if (!isEdit || anchor === undefined || anchoredRef.current || !hydrated) return;
    anchoredRef.current = true;
    if (anchor !== "amount") dispatch({ type: "expandSection", section: anchor });
    safeScrollToSection(anchor);
  }, [isEdit, anchor, hydrated]);

  // «Сумма первая, в фокусе при открытии» (Ш1) — the decimal keypad is up before the user decides
  // anything. The `autoFocus` prop covers the first paint; the effect covers the case where the
  // amount card mounts behind a still-resolving roster. Once only — refocusing on every render
  // would fight the finger.
  const amountRef = useRef<HTMLInputElement | null>(null);
  const focusedRef = useRef(false);
  useEffect(() => {
    if (isEdit || focusedRef.current) return;
    if (!amountRef.current) return;
    focusedRef.current = true;
    amountRef.current.focus();
  }, [isEdit]);

  // A STABLE Idempotency-Key per submit ATTEMPT. Minted once on first submit, reused across retries
  // (network blip / 5xx) so the server replays (200) instead of duplicating; cleared after success.
  const idempotencyKeyRef = useRef<string | null>(null);

  /**
   * Ф6 — THE BOOKING HALF OF THE DRAFT, held OUTSIDE the form reducer deliberately.
   *
   * It is one self-contained block with its own fields and its own validation, and the reducer's
   * job is the v2 section machine (bounds, reconciles, the elastic payer). The one thing that DID
   * have to go into the reducer is `PayerRow.paidOn`, because that rides on the payer rows the
   * reducer owns — see its docblock for what an untouched save costs without it.
   */
  const [booking, setBooking] = useState<BookingDraft>(emptyBookingDraft);
  const [bookingErrors, setBookingErrors] = useState<Partial<Record<keyof BookingDraft, string>>>(
    {},
  );
  /**
   * EDIT of a booking: the total the SERVER recorded (== the sum of its payments so far). Held
   * verbatim so the edit sends it back untouched — re-deriving it from the payment rows would be
   * the client adding money up, which this project does not do.
   */
  const [recordedTotal, setRecordedTotal] = useState<string | null>(null);
  /**
   * EDIT ONLY — the shape of the booking this expense ALREADY has, or null when it has none.
   * `"stay"` when the recorded row carries dates / an address / a listing / a deposit, `"booking"`
   * when it is a bare prepayment. It gates re-filing (see `onCategory`), which is why it is not
   * derived from the selected category: the category is exactly what the user is trying to change.
   */
  const [recordedBookingShape, setRecordedBookingShape] = useState<null | "booking" | "stay">(null);
  /** Why the last category tap was refused — rendered under the chips. Cleared by the next tap. */
  const [categoryRefusal, setCategoryRefusal] = useState<string | null>(null);
  const patchBooking = (patch: Partial<BookingDraft>) => setBooking((b) => ({ ...b, ...patch }));

  const [stepError, setStepError] = useState<{ step: SurveyStep; message: string } | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  /** EDIT only — «Расход изменён», then the route changes. The create path has the undo toast. */
  const [showToast, setShowToast] = useState(false);
  /**
   * CREATE: the bill that was just written, straight from the server's own echo — its id (what an
   * undo deletes) and its total (what the toast reports). Non-null means the undo window is open:
   * the toast is up, the CTA is locked so nothing can be written twice, and the route has not
   * changed yet.
   */
  const [written, setWritten] = useState<{ id: number; total: string } | null>(null);
  /**
   * A failed «Отменить». Its own state rather than `bannerError`, because that banner is titled
   * «Не удалось сохранить расход» — the exact opposite of what happened here: the bill IS saved,
   * and the undo is what did not land.
   */
  const [undoError, setUndoError] = useState<string | null>(null);
  // EDIT: the validated body waiting for its audit reason. Holding it here (rather than re-deriving
  // on confirm) means the sheet confirms exactly what was validated.
  const [pendingEdit, setPendingEdit] = useState<ReturnType<typeof toPayload> | null>(null);

  // THE DRAFT (Ф2 §11). Create mode only — an edit already has a durable record, and a private
  // unconfirmed copy of it would be a bill that exists in no ledger.
  //
  // `touched` is the whole gate: writing before a human has done anything would persist the
  // MACHINE's own defaults, and restoring those on the next visit would silently retire «Как
  // вчера» on an empty form. Once touched, content decides — a form emptied back out clears the
  // slot rather than leaving a blank draft behind to be restored later.
  //
  // …AND `written` IS THE SECOND GATE, WHICH IS WHY THIS EFFECT LIVES DOWN HERE AMONG THE STATE IT
  // READS. «Черновик живёт ДО ЗАПИСИ»: `mutation.onSuccess` clears the slot, but for the five
  // seconds the undo toast is up only the CTA is locked — every field is still live. One keystroke
  // in that window used to re-arm the draft with the bill that had JUST been recorded, and leaving
  // never cleared it again, so the next visit to «Новый расход» restored a bill that was already
  // in the ledger, pre-filled and enabled — and it would have gone in a second time under a FRESH
  // Idempotency-Key, which is precisely the guard that cannot catch it. While `written` is set, the
  // draft slot stays as `onSuccess` left it: empty.
  //
  // An UNDO reopens it: `undoMutation.onSuccess` sets `written` back to null, this effect re-runs,
  // and what is on screen is an unwritten draft again — which is exactly what it was before
  // «Записать».
  useEffect(() => {
    if (isEdit || !Number.isFinite(tripId) || !touched) return;
    if (written !== null) return;
    const draft = toDraft(state, tripId);
    if (draftHasContent(draft)) writeDraft(draft);
    else clearDraft(tripId);
  }, [state, touched, isEdit, tripId, written]);

  // ── derived, all of it from the pure layer ────────────────────────────────
  const included = includedMembers(state);
  const eaterList = eaters(state);
  const drinkerList = drinkers(state);
  const totalMinor = totalMinorOf(state);
  const alcoholMinor = alcoholMinorOf(state);
  const dishesMinor = dishesMinorOf(state);
  const balanceInput = payerBalanceInputFor(state);
  const counter = counterStateFor(balanceInput);
  // The DISPLAY numbers of the counter (paid / remaining) come from the sanctioned tally over the
  // RESOLVED payer amounts — the same rows `toPayload` submits, so what the strip says was paid is
  // what the request will claim. `counterStateFor` and this agree on every combination of
  // {frozen, live} × {negative, clean}; that agreement is pinned in tally.test.ts.
  const resolvedPayers = payerAmounts(state);
  const tally = computeTally(state.total, resolvedPayers, state.minorUnits);

  /**
   * Money the SERVER sent, for display: «186.40» → «€186.40». Formatting only — the string is
   * never parsed back into a number this file does anything with. Used by the undo toast, whose
   * whole point is that it reports what was RECORDED, not what the form thinks it sent.
   */
  const fmtWire = (amount: string): string => {
    const parts = formatParts(amount, currency || "EUR", minorUnits);
    return `${parts.cur}${parts.integer}${parts.fraction}`;
  };

  /** Money for DISPLAY: integer minor units → «€186.40». Never parsed back, never summed. */
  const fmt = (minor: number): string => {
    const parts = formatParts(
      formatMinorUnits(minor, state.minorUnits),
      currency || "EUR",
      state.minorUnits,
    );
    return `${parts.cur}${parts.integer}${parts.fraction}`;
  };

  const perParticipantMinor = perHeadMinor(totalMinor, included.length);
  const perParticipant = perParticipantMinor === null ? null : fmt(perParticipantMinor);
  const perDrinkerMinor = perHeadMinor(alcoholMinor, drinkerList.length);
  const perDrinker = perDrinkerMinor === null ? null : fmt(perDrinkerMinor);
  const sharedFoodMinorValue = sharedFoodMinorOf(state);

  // -- Ф6: the booking echo --------------------------------------------------
  // WHICH ENTRY SHAPE THIS CATEGORY USES IS DATA (`Category.kind`), never a name match.
  const isBookingCategory = selectedCategory ? supportsBooking(selectedCategory) : false;
  const isStayCategory = selectedCategory ? supportsStay(selectedCategory) : false;
  /**
   * A booking row is written when the prepayment is on OR the stay fields carry anything — a villa
   * with dates and an address is a booking even when it was paid in full up front.
   *
   * `recordedTotal !== null` means this expense ALREADY has a booking, and then it stays one
   * regardless: a fully-paid booking hydrates with the disclosure closed, so without this clause an
   * edit that only fixed the title would silently delete its price, its dates and its deposit.
   * Turning a booking back into a plain expense is an API-level operation, not a side effect of a
   * closed accordion.
   */
  const bookingActive =
    isBookingCategory && (recordedTotal !== null || bookingDraftIsMeaningful(booking));
  // Nights, €/night, what is left, and the two per-head orientation figures. The form's sum field
  // is the PRICE while a prepayment is on, which is why it feeds `fullPrice`. The same sanctioned
  // client-arithmetic exception the tally documents: the expense does not exist yet, so there is
  // nothing to ask the server for, and every figure is recomputed server-side on submit.
  const bookingHints = computeBookingHints({
    fullPrice: state.total,
    // EDIT locks the payments, so the echo reads the recorded total rather than an input.
    paidNow: recordedTotal ?? booking.paidNow,
    members: included.length,
    minorUnits: state.minorUnits,
    checkIn: booking.checkIn,
    checkOut: booking.checkOut,
  });
  // «Цена брони» exactly while the deposit is smaller than the price — the brief's own rule. A
  // booking paid in full is just a bill, and its field says so.
  const sumIsBookingPrice = booking.on && !bookingHints.settled;
  // «Платил» is the form's way of splitting a total across wallets. With a prepayment on there
  // is exactly ONE payment — the deposit — and «Кто внёс» inside the booking block IS that
  // question, so asking it twice would be two controls fighting over the same fact.
  const payerStepHidden = booking.on;

  /**
   * Is «по €27.00 на пившего» ACTUALLY on screen? The figure exists whenever there is alcohol and
   * somebody drank, but it is drawn only inside the EXPANDED one-number alcohol card — the
   * collapsed fact row states «Алкоголь — €54.00, пили двое» and no per-head figure at all, and
   * «Подробно: позиции» draws none either. The disclaimer quotes what the user can see, so it has
   * to ask the same question the render asks.
   */
  const showsPerDrinker =
    perDrinker !== null &&
    state.categorySupportsAlcohol &&
    state.expanded.alcohol &&
    !state.alcoholDetailed;

  /**
   * The mint «сходится» sentence under the alcohol / dish sections:
   * «еда €108.00 на пятерых + отдельно: Юля €24.40 + алкоголь €54.00 на двоих».
   * Every fragment is optional — a bill with no dish and no alcohol has nothing to reconcile — and
   * the whole thing is an ОРИЕНТИР built from `sharedFoodMinorOf`, not from a server response.
   */
  const reconcileSentence = ((): string | null => {
    const parts: string[] = [];
    if (sharedFoodMinorValue > 0 && eaterList.length > 0) {
      parts.push(`еда ${fmt(sharedFoodMinorValue)} ${headCountPhrase(eaterList.length)}`);
    }
    for (const item of state.personalItems) {
      // One row, through the feature's single parser — never a second private one.
      const itemMinor = toMinorUnits(item.amount, state.minorUnits);
      if (itemMinor <= 0) continue;
      const owner = state.members.find((m) => m.id === item.memberId);
      parts.push(`отдельно: ${owner?.name ?? "участник"} ${fmt(itemMinor)}`);
    }
    if (alcoholMinor > 0 && drinkerList.length > 0) {
      parts.push(`алкоголь ${fmt(alcoholMinor)} ${headCountPhrase(drinkerList.length)}`);
    }
    return parts.length > 0 ? parts.join(" + ") : null;
  })();

  /**
   * THE SUBJECT OF THE ОРИЕНТИР DISCLAIMER — and, because it is `null` when there is none, the
   * gate that decides whether the disclaimer is drawn at all.
   *
   * IT USED TO BE GATED ON `perParticipant` ALONE, WHICH IS THE PARTICIPANT ESTIMATE, WHICH IS
   * NON-NULL ONLY WHILE THE TOTAL IS POSITIVE. The alcohol caption and the mint sentence are gated
   * on the ALCOHOL amount instead, so clearing «Сумма по чеку» with «54.00» and two drinkers
   * already entered left «по €27.00 на пившего» and «алкоголь €54.00 на двоих» on screen with NO
   * disclaimer under them — the client presenting its own money as authoritative, which is the one
   * thing CLAUDE.md's core value forbids. The gate is now ANY client estimate, not one of them.
   *
   * TWO ENTRIES COVER ALL THREE FIGURES, and that is a proof rather than a shortcut:
   *   · «по €31.07» — the participants fact row and the CTA subtext, both live off `perParticipant`.
   *   · «по €27.00 на пившего» — the expanded alcohol card (see `showsPerDrinker`).
   *   · the mint «еда … + отдельно: … + алкоголь …» sentence divides nothing itself. Its only
   *     COMPUTED figure is the shared-food remainder, which needs `total > alcohol + dishes ≥ 0`,
   *     hence a positive total and at least one participant — i.e. `perParticipant` is non-null
   *     wherever it appears. Its alcohol fragment needs a drinker, so `perDrinker` covers that one.
   *     What is left is «отдельно: Юля €24.40», which is the price the user typed, echoed back.
   *
   * The wording is the artboard's, per figure — the disclaimer names the estimate it is about.
   */
  const estimateOnScreen: string | null = sumIsBookingPrice
    ? // Ф6 — with a prepayment on, «по €31.07» is NOT what the CTA shows: `bookingCtaSubtext`
      // replaces it with «сейчас по €36.00 · после полной оплаты по €120.00». The disclaimer
      // quotes what the user can SEE, so it has to follow the same branch.
      `сейчас по ${fmt(bookingHints.perHeadNowMinor)}`
    : perParticipant !== null
      ? `по ${perParticipant}`
      : showsPerDrinker
        ? `по ${perDrinker} на пившего`
        : null;

  // ── error vocabulary ──────────────────────────────────────────────────────

  function clearErrors() {
    setStepError(null);
    setBannerError(null);
    setConflict(false);
    setUndoError(null);
  }

  /** Reveal a step's error: expand the section that owns it and show the message there. */
  function revealStep(step: SurveyStep, message: string) {
    const section = sectionForStep(step);
    if (section) dispatch({ type: "expandSection", section });
    setStepError({ step, message });
  }

  /**
   * SCROLL AFTER THE RENDER, NEVER DURING IT. The anchor a rejection points at may not be in the
   * DOM when the rejection arrives — «Отдельные блюда» is rendered only when a dish exists OR a
   * DISH error is on screen, so `querySelector('[data-step~="DISH"]')` inside the handler that
   * SETS that error finds nothing and the scroll is silently skipped. Reacting to the state change
   * instead means the element the user must look at exists by the time we look for it. Every
   * `setStepError` builds a fresh object, so the same rejection twice still scrolls twice.
   */
  useEffect(() => {
    if (stepError === null) return;
    safeScrollToStep(stepError.step);
  }, [stepError]);

  /**
   * The failure vocabulary shared by both modes: a domain 400 routes focus back to the section that
   * caused it, a DRF field 400 does the same best-effort, and everything else becomes a banner. The
   * typed input is never discarded.
   */
  function onSurveyError(e: unknown) {
    const ui = toUiError(e);
    if (ui.kind === "domain") {
      // A blank audit reason is refused by the server on an edit. It belongs to the confirm sheet,
      // not to a form section, so it gets its own banner.
      if (ui.code === "AUDIT_ACTOR_REASON_REQUIRED") {
        setBannerError("Нужна причина правки — откройте «Сохранить изменения» и укажите её.");
        return;
      }
      const step = domainCodeToStep(ui.code);
      if (step) {
        // THE RUSSIAN COPY WINS, and `ui.detail` is gone from this screen. docs/NEXT-STEPS.md §4.5
        // left the precedence inverted («the server's English detail wins whenever both exist»)
        // and named the two ways out: send localisable codes only, or let `stepMessageFor` win
        // whenever it has a specific sentence. This is the second one. It costs nothing — every
        // code `domainCodeToStep` routes has a sentence in `stepMessageFor` — and it stops the
        // engine's own English, printed with the amounts in RAW MINOR UNITS, from being the thing
        // a Russian-speaking user reads under a field label.
        revealStep(step, stepMessageFor(ui.code));
      } else {
        // No step: a code this survey cannot point at (the booking guards, the roster guards).
        // The SHARED map answers the ones it knows; the rest degrade to a Russian sentence.
        setBannerError(domainMessage(ui.code, "Не удалось сохранить расход"));
      }
      return;
    }
    if (ui.kind === "fields") {
      for (const [key, msgs] of Object.entries(ui.fields)) {
        const msg = Array.isArray(msgs) ? msgs.join(" ") : String(msgs);
        const step = fieldToStep(key);
        if (step) {
          revealStep(step, msg);
          return;
        }
      }
      setBannerError("Проверьте введённые данные");
      return;
    }
    if (ui.kind === "conflict") {
      // NOT EVERY 409 ON THIS SCREEN IS A REPLAY. A returned deposit is FROZEN — an edit that
      // moves, resizes or drops it is refused with DEPOSIT_ALREADY_RETURNED, and the view maps
      // that code to 409 alongside the replay guards (apps/expenses/views.py::_CONFLICT_CODES;
      // the status is pinned by tests/backend/test_expenses_review_fixes.py
      // ::test_dropping_a_returned_deposit_is_a_clean_409_not_a_500). Falling into the generic
      // banner told that user «Похоже, расход уже сохранён · Этот расход мог быть записан в
      // прошлой попытке» — every word of it false: nothing was written, there is no duplicate to
      // hunt for, and the one thing they needed to know (their whole edit was refused, and why)
      // was not on screen. The sentence is written here rather than taken from the shared map
      // because the map holds the FACT, which both this edit and the double tap on «Вернули»
      // share, while the CONSEQUENCE is only true of an edit.
      if (ui.code === DEPOSIT_ALREADY_RETURNED) {
        setBannerError(
          "Залог уже отмечен возвращённым — его сумму и того, кто его держит, изменить нельзя. " +
            "Верните эти поля как было и сохраните: остальные правки пройдут.",
        );
        return;
      }
      setConflict(true);
      return;
    }
    if (ui.kind === "forbidden") {
      setBannerError("У вас нет доступа к этой поездке");
      return;
    }
    // 5xx / network (and the 401 fallback — the axios interceptor owns the real refresh/redirect)
    // → retryable banner; the typed input is preserved and, on create, the SAME key is reused.
    setBannerError("Сервер не ответил. Введённое сохранено — попробуйте ещё раз.");
  }

  /** Every server-owned view this trip has. Both mutations and the undo re-fetch the same set. */
  const invalidateTripViews = useCallback(
    () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.balances(tripId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.history(tripId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.reports(tripId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.trip(tripId) }),
      ]),
    [queryClient, tripId],
  );

  const mutation = useMutation({
    mutationFn: (body: ReturnType<typeof toPayload>) =>
      createExpense(body, idempotencyKeyRef.current ?? newIdempotencyKey()),
    onSuccess: async (created) => {
      // The split/breakdown/balances are server-owned — invalidate so every dependent view
      // re-fetches. Never compute the split locally.
      await invalidateTripViews();
      idempotencyKeyRef.current = null; // next attempt mints a fresh key
      // «черновик живёт ДО ЗАПИСИ» — this is the record, so the draft's job is done.
      clearDraft(tripId);
      // The undo window opens (Ш6). Both values are the SERVER's echo of what it stored: the id is
      // what «Отменить» deletes, and the total is what the toast reports — reading either off the
      // form would let the toast claim something the ledger does not say.
      setWritten({ id: created.expense.id, total: created.expense.total });
    },
    onError: onSurveyError,
  });

  /**
   * «Отменить» (Ш6 / pattern 15) — a REAL audited soft-delete of the record that was just written,
   * with the system reason and the feed-hide request (undoDelete.ts owns both).
   *
   * A 409 is treated as DONE, not as a failure: the only way to get one here is a delete that
   * already landed (the response was lost, or the button was tapped on two devices), and telling
   * the user their undo failed when the bill is gone would send them hunting for a row that is not
   * there. Everything else keeps the toast up with a banner, because an undo that silently
   * "succeeds" while the bill stays in the ledger is the one outcome worse than no undo at all.
   */
  const undoMutation = useMutation({
    mutationFn: (id: number) => undoExpense(id),
    onMutate: () => setUndoError(null),
    onSuccess: async () => {
      await invalidateTripViews();
      setUndoError(null);
      setWritten(null);
      // The bill is out of the ledger, so what is still on screen is an unwritten draft again —
      // and it must survive leaving this screen exactly as it did before «Записать».
      if (!isEdit && Number.isFinite(tripId)) {
        const draft = toDraft(state, tripId);
        if (draftHasContent(draft)) writeDraft(draft);
      }
    },
    onError: (e) => {
      if (toUiError(e).kind === "conflict") {
        setUndoError(null);
        setWritten(null);
        return;
      }
      setUndoError(
        "Расход остался записан. Попробуйте ещё раз — или удалите его из истории, там он с причиной.",
      );
    },
  });

  /**
   * The route change waits for the toast. It is the ONLY place a successful create navigates, so
   * an undo that is in flight — or one that failed and put a banner on screen — can never be
   * unmounted out from under itself. `useCallback` because `Toast` keys its auto-dismiss timer on
   * this identity: a fresh closure every render would restart the five seconds on every render.
   */
  const leaveAfterWrite = useCallback(() => {
    setWritten(null);
    navigate(`/trips/${tripId}/balances`);
  }, [navigate, tripId]);

  // EDIT: a full-replace PUT. No Idempotency-Key — the request is idempotent by construction, so
  // the only guard needed is "do not fire twice at once", which the disabled button provides.
  const editMutation = useMutation({
    mutationFn: (args: { body: ReturnType<typeof toPayload>; reason: string }) =>
      editExpense(expenseId as number, args.body, args.reason),
    onSuccess: async () => {
      await Promise.all([
        invalidateTripViews(),
        queryClient.invalidateQueries({ queryKey: queryKeys.expense(tripId, expenseId as number) }),
      ]);
      setPendingEdit(null);
      setShowToast(true);
      window.setTimeout(
        () => navigate(`/trips/${tripId}/expenses/${expenseId}`),
        TOAST_BEFORE_NAV_MS,
      );
    },
    onError: (e) => {
      // Where the user can fix it decides where they stay. A rejection that belongs to a SECTION is
      // fixed behind the sheet, so the sheet closes; everything else — a rejected reason, a network
      // blip — is retried from the sheet, and closing it would throw away the reason just typed.
      const ui = toUiError(e);
      const belongsToASection =
        (ui.kind === "domain" && ui.code !== "AUDIT_ACTOR_REASON_REQUIRED") || ui.kind === "fields";
      if (belongsToASection) setPendingEdit(null);
      onSurveyError(e);
    },
  });

  // ── Ф6: the booking half of validation and of the payload ─────────────────

  /**
   * Validate the booking block, returning per-field errors (an empty object means valid).
   *
   * All of it is FIELD-DOMAIN validation — is this a number, is a person chosen, is the check-out
   * after the check-in. The arithmetic question («does the deposit exceed the price?») is shown
   * only as a live HINT and is decided authoritatively by the server (BOOKING_OVERPAID), because
   * the client is not the arbiter of money.
   */
  function validateBooking(): Partial<Record<keyof BookingDraft, string>> {
    const errs: Partial<Record<keyof BookingDraft, string>> = {};
    if (!bookingActive) return errs;

    if (booking.on && recordedTotal === null) {
      // CREATE only — in edit mode the recorded payments are not re-typed (see BookingSection's
      // `paidLocked`: they are lifecycle facts, and «Внести остаток» is what writes one).
      if (!isValidMoney(booking.paidNow, state.minorUnits)) {
        errs.paidNow = "Внесённое — число без минуса и без лишних знаков после запятой.";
      } else if (bookingHints.paidMinor <= 0) {
        errs.paidNow = "Без предоплаты это обычный расход — выключите «Предоплату».";
      } else if (bookingHints.overpaid) {
        errs.paidNow = "Внесено больше цены брони.";
      }
      if (booking.payer === 0) errs.payer = "Выберите, кто внёс.";
    }

    if (booking.checkIn && booking.checkOut && bookingHints.nights === null) {
      errs.checkOut = "Выезд должен быть позже заезда.";
    }
    if (Boolean(booking.checkIn) !== Boolean(booking.checkOut)) {
      errs.checkOut = "Укажите обе даты — заезд и выезд.";
    }

    if (booking.depositOn) {
      if (!isValidMoney(booking.depositAmount, state.minorUnits) || !booking.depositAmount.trim()) {
        errs.depositAmount = "Залог — число без минуса и без лишних знаков после запятой.";
      }
      if (booking.depositHolder === 0) errs.depositHolder = "Выберите, у кого залог.";
    }
    return errs;
  }

  /**
   * Build the Ф6 overlay handed to `toPayload`, or null when this is an ordinary expense.
   *
   * `total`/`payments` are what make the ledger record the DEPOSIT rather than the price — see
   * `BookingOverlay` for the three cases and why each one overrides what it does. It reads the
   * COMMITTED form state, not `state`, for the same reason every other guard in `submit` does: the
   * committed total is the one that was checked and the one that is being sent.
   */
  function bookingOverlay(form: ExpenseFormState): BookingOverlay | null {
    if (!bookingActive) return null;
    const dot = (v: string) => v.trim().replace(",", ".");
    const overlay: BookingOverlay = {
      booking: {
        // The sum field IS the price whenever a booking is attached.
        full_price: dot(form.total),
        due_date: booking.dueDate || null,
        check_in: booking.checkIn || null,
        check_out: booking.checkOut || null,
        address: booking.address.trim(),
        listing_url: booking.listingUrl.trim(),
        deposit_amount: booking.depositOn ? dot(booking.depositAmount) : null,
        deposit_holder: booking.depositOn ? booking.depositHolder : null,
      },
    };
    if (recordedTotal !== null) {
      // EDIT: the expense keeps the total the SERVER recorded; the payments ride back untouched,
      // each with its own `paid_on` (see the hydrate note and `PayerRow.paidOn`).
      overlay.total = recordedTotal;
    } else if (booking.on) {
      // CREATE with a prepayment: the ledger records the deposit, from the person who put it down.
      const amount = dot(booking.paidNow);
      overlay.total = amount;
      overlay.payments = [{ payer: booking.payer, amount, paid_on: form.date }];
    }
    return overlay;
  }

  // ── submit ────────────────────────────────────────────────────────────────

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    clearErrors();
    setBookingErrors({});

    // THE PENDING TOTAL EDIT ENDS HERE, BEFORE ANYTHING IS CHECKED OR SENT.
    //
    // `setTotal` deliberately reconciles NOTHING — a keystroke-by-keystroke clamp is what used to
    // destroy money while a total was being retyped (186.40 → «1» → 130.00 zeroed the alcohol on
    // the way through). The bound «блюда + алкоголь ≤ суммы чека» is applied when the edit is
    // COMMITTED instead: on blur, or by the reducer's own gate the moment any other control is
    // touched. Submit is the one remaining exit that neither of those covers — Enter in the amount
    // field submits the form without ever blurring it — so it commits here.
    //
    // A FUNCTION CALL AND a dispatch, and both are needed. `dispatch` cannot help the payload: the
    // closure's `state` is this render's, and the new one does not exist until the next. So the
    // guards and `toPayload` read `committed`, and the dispatch is what puts the corrected numbers
    // and the reconcile notice ON SCREEN — the user must be able to see what was sent.
    const committed = commitTotalEdit(state);
    if (committed !== state) dispatch({ type: "commitTotal" });
    const submittedPayers = payerAmounts(committed);
    const submittedTally = computeTally(committed.total, submittedPayers, committed.minorUnits);

    // Never submit without a real, chosen category. On a cold deep-link the list is still in flight
    // and nothing is selected; the button is already disabled, so this is the belt-and-braces half
    // that guarantees `category: 0` can never reach the server.
    if (!categoryChosen) {
      setBannerError("Выберите категорию — список поездки ещё загружается.");
      return;
    }

    // The two scalars, through the same zod schema as v1 (€0.00 comped is VALID, never an error).
    const parsed = addExpenseSchema.safeParse({ date: committed.date, total: committed.total });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      revealStep("A", issue?.message ?? "Проверьте сумму и дату.");
      return;
    }

    // THE DISH GUARDS, in section order. An empty or zero price is refused here rather than sent:
    // the engine answers PERSONAL_ITEM_NOT_POSITIVE and DRF answers «A valid number is required» —
    // both in English, both after a round trip, for something the form can see.
    const dishes = committed.personalItems.filter((i) => committed.included[i.memberId]);
    if (dishes.some((i) => !isPositiveMoney(i.amount, committed.minorUnits))) {
      revealStep(
        "DISH",
        "Укажите цену отдельного блюда: число больше нуля, без лишних знаков после запятой.",
      );
      return;
    }

    // THE ALCOHOL GUARDS. One number in «Сумма алкоголя из счёта», or the per-item rows.
    if (committed.categorySupportsAlcohol && committed.alcohol) {
      const badAlcohol = committed.alcoholDetailed
        ? committed.alcoholLines.some(
            (l) =>
              !isValidMoney(l.unitPrice, committed.minorUnits) ||
              !isValidMoney(l.qty, l.mode === "by-volume" ? 4 : 0),
          )
        : !isValidMoney(committed.alcoholTotal, committed.minorUnits);
      if (badAlcohol) {
        revealStep(
          "F",
          "Проверьте сумму алкоголя: число без минуса и без лишних знаков после запятой.",
        );
        return;
      }
    }

    // THE BOOKING GUARDS (Ф6) — in section order, which puts them here: the booking block sits
    // immediately before «Платил» and, with a prepayment on, replaces it. Its errors are per-FIELD
    // and live inside the block, so they go to `bookingErrors` rather than through `revealStep`;
    // the scroll still has to happen, and «P» is this section's own anchor.
    const bookingIssues = validateBooking();
    if (Object.keys(bookingIssues).length > 0) {
      setBookingErrors(bookingIssues);
      dispatch({ type: "expandSection", section: "booking" });
      safeScrollToStep("P");
      return;
    }

    // THE PAYER GUARDS. `tally` is the single sanctioned client arithmetic and it is re-run here on
    // the RESOLVED rows, so the elastic primary is checked as submitted. It differs from the visible
    // counter in exactly one place, deliberately: a €0.00 comped bill reads «введите сумму счёта»
    // (audit 15 — mint must never light on 0 = 0) but IS submittable, exactly as in v1.
    //
    // BOTH ARE SKIPPED WITH A PREPAYMENT ON: the payer rows are not what gets sent then. The single
    // deposit payment is built in `bookingOverlay` and balances the recorded total by construction,
    // so checking the untouched payer rows against the PRICE would fail every booking.
    if (!payerStepHidden && submittedTally.status !== "exact") {
      revealStep(
        "G",
        submittedTally.reconcilable
          ? "Сумма плательщиков не сходится с итогом. Поправьте суммы — введённое сохранено."
          : "Проверьте суммы плательщиков: число без минуса и без лишних знаков после запятой.",
      );
      return;
    }
    // FE-ADD-EXPENSE-2: the tally TRUNCATES fractions, so an over-precise «2.001» passes the exact
    // check above and still 400s server-side. (A NEGATIVE no longer reaches here: the tally reports
    // "invalid" and the branch above says so precisely.)
    if (
      !payerStepHidden &&
      submittedPayers.some((p) => !isValidMoney(p.amount, committed.minorUnits))
    ) {
      revealStep(
        "G",
        "Проверьте суммы плательщиков: число без минуса и без лишних знаков после запятой.",
      );
      return;
    }

    const body = toPayload(committed, tripId, bookingOverlay(committed));

    if (isEdit) {
      // An edit is accountable: hold the validated body and ask for the reason. Nothing is sent
      // until the sheet is confirmed.
      setPendingEdit(body);
      return;
    }

    if (idempotencyKeyRef.current === null) {
      idempotencyKeyRef.current = newIdempotencyKey();
    }
    mutation.mutate(body);
  }

  // ── section handlers ──────────────────────────────────────────────────────

  function onCategory(category: CategoryT) {
    // Ф6 — A RECORDED BOOKING IS NOT RE-FILED IN SILENCE. The sum field of a booking holds the
    // PRICE while the ledger holds what was actually handed over, and the two are kept apart by
    // `bookingOverlay`, which exists only while `bookingActive`. Switching to a category that
    // cannot carry a booking used to end that in one tap: the overlay disappeared, so the PUT sent
    // the PRICE as the amount spent, `booking` left the body entirely and the server hard-deleted
    // the row — price, deadline, dates, address, listing and the deposit somebody is personally
    // owed. The field's own label flipped from «Цена брони» to «Сумма по чеку» with the same number
    // still in it. Nothing on screen said any of that had happened.
    //
    // A stay needs a `stay` category (dates/address/deposit have nowhere else to live); a bare
    // prepayment needs any booking category. Anything else is refused, not silently applied: this
    // app has no «turn a booking back into a plain bill» operation at all (cancelling KEEPS the
    // row — services.cancel_booking only moves its status), so a category tap must not become one.
    if (recordedBookingShape !== null) {
      const holdsIt =
        recordedBookingShape === "stay" ? supportsStay(category) : supportsBooking(category);
      if (!holdsIt) {
        setCategoryRefusal(
          `Бронь нельзя переложить в эту категорию: «${category.name}» не хранит ` +
            (recordedBookingShape === "stay"
              ? "даты заезда, адрес и залог"
              : "цену брони и срок оплаты") +
            ". Их пришлось бы стереть, а внесённая сумма стала бы суммой по чеку. " +
            "Если расход правда должен лежать здесь — поменяйте тип этой категории в настройках " +
            "поездки; если брони на самом деле не было — удалите расход с причиной и заведите " +
            "заново.",
        );
        return;
      }
    }
    setCategoryRefusal(null);
    // One action carries all three halves — the id that goes into the payload, the alcohol flag
    // that reveals «Ели»/блюда/алкоголь, and the NAME the auto-title regenerates from — so they can
    // never disagree about which category is selected.
    dispatch({
      type: "setCategory",
      categoryId: category.id,
      supportsAlcohol: category.supports_alcohol,
      name: category.name,
    });
    // Ф6 adds a fourth half: switching to a category that cannot take a booking CLEARS the booking
    // draft. The block is hidden either way, and a half-filled hidden block would otherwise still
    // be submitted — the same trap `setCategory` already avoids for the alcohol gate and the
    // dishes, for the same reason.
    if (!supportsBooking(category)) {
      setBooking(emptyBookingDraft());
      setBookingErrors({});
    } else if (!supportsStay(category)) {
      // A booking, but not a stay: the roof-only fields no longer apply.
      setBooking((b) => ({
        ...b,
        checkIn: "",
        checkOut: "",
        address: "",
        listingUrl: "",
        depositOn: false,
        depositAmount: "",
        depositHolder: 0,
      }));
    }
  }

  /**
   * Opening «Алкоголь» IS «в счёте есть алкоголь» — that is the tap the count table calls
   * «включить», and v2 has no separate Да/Нет gate any more. Closing it again turns alcohol back OFF
   * only when nothing was entered: once there are drinkers or a sum, the collapsed row states the
   * fact («Алкоголь — €54.00, пили двое») and collapsing is just tidying, not deletion.
   */
  function toggleAlcoholSection() {
    const opening = !state.expanded.alcohol;
    dispatch({ type: "toggleSection", section: "alcohol" });
    if (opening) {
      if (!state.alcohol) dispatch({ type: "setAlcohol", on: true });
      return;
    }
    const empty =
      !state.alcoholDetailed && alcoholMinor === 0 && drinkerList.length === 0;
    if (empty && state.alcohol) dispatch({ type: "setAlcohol", on: false });
  }

  /**
   * «Применить» — the ONLY thing that changes state from the accelerator («не автодефолт: без тапа
   * ничего не применяется»). `applyLastLike` copies category, eaters, drinkers and payer and
   * carries every amount string through untouched.
   *
   * The follow-up `setCategory` is not redundant. `applyLastLike` deliberately declares no
   * `categoryName` — it is a pure module that knows nothing about the trip's category list — so
   * without this the chip row would move to the copied category while the auto-title still headed
   * with the previous one's name. Dispatched SECOND so it works on the applied state, and it
   * regenerates the title as any category tap does.
   */
  function applyAccelerator() {
    if (suggestion === null) return;
    dispatch({ type: "__replace", state: applyLastLike(state, suggestion), touched: true });
    dispatch({
      type: "setCategory",
      categoryId: suggestion.categoryId,
      supportsAlcohol: suggestion.categorySupportsAlcohol,
      name: suggestion.categoryName,
    });
  }

  /**
   * WHO THE PAYER `<select>`s MAY NAME — the participants, PLUS anyone a payer row already names.
   *
   * `included` alone is wrong on the EDIT path, and the shape is a real one on this trip: a payer
   * node can front a bill they were not at (three couples, one spouse settles for the pair). The
   * server stores that as a payment with no participation row, and `hydrate` reads absence of a row
   * as «did not take part» (it must — that is what keeps a member added AFTER the bill from
   * silently joining it). The payer row is then copied verbatim from the wire, so the select held a
   * value that matched no `<option>`: the browser painted the FIRST name in the list while the
   * state still held the real one, and the row's avatar and `aria-label` went blank. Saving from
   * there would move a recorded payment onto whoever happened to be first.
   *
   * The union, and not a re-point of the row: a foreign payer here is a SERVER FACT about a bill
   * that already exists, not something the user typed by mistake. Re-pointing it would rewrite the
   * ledger the moment the form opened. (Create mode is unaffected — `toggleIncluded` re-points a
   * payer row whose member is excluded, so nothing off the participant list can ever be named
   * there and this list equals `included`.)
   */
  const payerOptions = state.members.filter(
    (m) => state.included[m.id] === true || state.payers.rows.some((r) => r.memberId === m.id),
  );

  const coPayerIndices = state.payers.rows
    .map((_, i) => i)
    .filter((i) => i !== state.payers.primaryIndex);

  // ── the blocks, in the artboards' fixed order ─────────────────────────────

  const errorFor = (step: string | undefined): string | null =>
    step !== undefined && stepError !== null && step.split(" ").includes(stepError.step)
      ? stepError.message
      : null;

  interface FormBlock {
    key: SectionKey;
    /** The `data-step` anchor(s) a domain rejection scrolls to. Space-separated; `~=` matches. */
    step?: string;
    expanded: boolean;
    node: ReactNode;
  }

  const blocks: FormBlock[] = [];

  // ── Участвуют ──
  blocks.push({
    key: "participants",
    step: "B",
    expanded: state.expanded.participants,
    node: state.expanded.participants ? (
      <SectionCard
        title="Кто участвует"
        suffix={`· ${included.length} из ${state.members.length}`}
        onToggle={() => dispatch({ type: "toggleSection", section: "participants" })}
        panelId="ae-participants"
      >
        <p className={styles.sectionHelp}>Все включены — снимите того, кого расход не касается</p>
        <FaceToggleRow
          label="Кто участвует"
          members={state.members}
          selected={state.included}
          onToggle={(id) => dispatch({ type: "toggleIncluded", memberId: id })}
          withNames
        />
      </SectionCard>
    ) : (
      <FactRow
        expanded={false}
        controls="ae-participants"
        onToggle={() => dispatch({ type: "toggleSection", section: "participants" })}
      >
        Участвуют{" "}
        <b>
          {included.length === state.members.length
            ? `все ${state.members.length}`
            : `${included.length} из ${state.members.length}`}
        </b>
        {perParticipant !== null ? ` · по ${perParticipant}` : null}
      </FactRow>
    ),
  });

  // ── Ели (only where a drinker/eater split is possible at all) ──
  if (state.categorySupportsAlcohol) {
    blocks.push({
      key: "eaters",
      expanded: state.expanded.eaters,
      node: state.expanded.eaters ? (
        <SectionCard
          title="Кто ел общее"
          suffix={`· ${eaterList.length} из ${included.length}`}
          onToggle={() => dispatch({ type: "toggleSection", section: "eaters" })}
          panelId="ae-eaters"
        >
          <p className={styles.sectionHelp}>
            Снимите того, кто общее не ел — ему можно добавить отдельное блюдо
          </p>
          <FaceToggleRow
            label="Кто ел общее"
            members={included}
            selected={state.ate}
            onToggle={(id) => dispatch({ type: "toggleAte", memberId: id })}
            withNames
          />
        </SectionCard>
      ) : (
        <FactRow
          expanded={false}
          controls="ae-eaters"
          onToggle={() => dispatch({ type: "toggleSection", section: "eaters" })}
        >
          {/* «Ели 5 из 6 — без Юли» is drawn with the name in the GENITIVE. Declining a Russian
              name client-side is wrong for a large share of real names (and the roster records no
              gender), so the row states the count and the expanded section says exactly who. */}
          Ели{" "}
          <b>
            {eaterList.length === included.length
              ? `все ${included.length}`
              : `${eaterList.length} из ${included.length}`}
          </b>
        </FactRow>
      ),
    });
  }

  // ── Отдельные блюда (conditional — «появляется только когда с кого-то снята галочка «ел»») ──
  // ALSO rendered whenever a DISH rejection is on screen: PERSONAL_ITEM_UNKNOWN_PERSON is exactly
  // the case where the owner is no longer a candidate, and an error with no anchor is silence.
  if (showPersonalItems(state) || stepError?.step === "DISH") {
    blocks.push({
      key: "dishes",
      step: "DISH",
      expanded: state.expanded.dishes,
      node: state.expanded.dishes ? (
        <PersonalItemsSection
          items={state.personalItems}
          members={state.members}
          onTitleChange={(id, title) => dispatch({ type: "setPersonalItemTitle", id, title })}
          onEraseTitle={(id) => dispatch({ type: "setPersonalItemTitle", id, title: "" })}
          onAmountChange={(id, amount) => dispatch({ type: "setPersonalItemAmount", id, amount })}
          onAdd={() => dispatch({ type: "addPersonalItem" })}
          onRemove={(id) => dispatch({ type: "removePersonalItem", id })}
          onToggle={() => dispatch({ type: "toggleSection", section: "dishes" })}
          reconcile={reconcileSentence}
          panelId="ae-dishes"
        />
      ) : (
        <FactRow
          expanded={false}
          controls="ae-dishes"
          onToggle={() => dispatch({ type: "toggleSection", section: "dishes" })}
        >
          Отдельные блюда — <b>{dishesMinor > 0 ? fmt(dishesMinor) : "нет"}</b>
        </FactRow>
      ),
    });
  }

  // ── Алкоголь ──
  if (state.categorySupportsAlcohol) {
    const alcoholFacts: string[] = [];
    if (alcoholMinor > 0) alcoholFacts.push(fmt(alcoholMinor));
    if (drinkerList.length >= 2) {
      alcoholFacts.push(`пили ${collectiveCount(drinkerList.length)}`);
    } else if (drinkerList.length === 1) {
      alcoholFacts.push(headCountPhrase(1));
    }
    const alcoholFact = state.alcohol ? (alcoholFacts.join(", ") || "есть") : "нет";

    blocks.push({
      key: "alcohol",
      // TWO steps, one card: ALCOHOL_EXCEEDS_TOTAL routes to "E" and ALCOHOL_REQUIRES_DRINKER /
      // ALCOHOL_LINE_INVALID to "F". `safeScrollToStep` matches with `~=`, so both find this.
      step: "E F",
      expanded: state.expanded.alcohol,
      node: !state.expanded.alcohol ? (
        <FactRow expanded={false} controls="ae-alcohol" onToggle={toggleAlcoholSection}>
          Алкоголь — <b>{alcoholFact}</b>
        </FactRow>
      ) : state.alcoholDetailed ? (
        // «Подробно: позиции» — the classic цена × литры / поштучно rows. The one-number field is
        // what the artboard draws; this is the door out of it that §6 of the brief requires, and it
        // is rendered here rather than in formSections.tsx because the repeater is page state, not a
        // presentational section.
        <SectionCard
          title="Алкоголь в счёте"
          suffix="· позиции"
          onToggle={toggleAlcoholSection}
          panelId="ae-alcohol"
        >
          <p className={styles.sectionHelp}>Кто пил — делим алкоголь только между ними</p>
          <FaceToggleRow
            label="Кто пил"
            members={included}
            selected={state.drank}
            onToggle={(id) => dispatch({ type: "toggleDrank", memberId: id })}
          />
          {state.alcoholLines.map((line, index) => (
            <div className={styles.dishRow} key={line.id}>
              <Segmented
                options={[
                  { value: "by-volume", label: "По объёму" },
                  { value: "by-item", label: "Поштучно" },
                ]}
                value={line.mode}
                onChange={(mode) => dispatch({ type: "setAlcoholLineMode", id: line.id, mode })}
                aria-label={`Тип позиции ${index + 1}`}
              />
              <input
                className={styles.dishPrice}
                type="text"
                inputMode="decimal"
                value={line.unitPrice}
                aria-label={`Цена позиции ${index + 1}`}
                onChange={(e) =>
                  dispatch({
                    type: "setAlcoholLineField",
                    id: line.id,
                    field: "unitPrice",
                    value: e.target.value,
                  })
                }
              />
              <input
                className={styles.dishPrice}
                type="text"
                inputMode="decimal"
                value={line.qty}
                aria-label={
                  line.mode === "by-volume"
                    ? `Литры позиции ${index + 1}`
                    : `Количество позиции ${index + 1}`
                }
                onChange={(e) =>
                  dispatch({
                    type: "setAlcoholLineField",
                    id: line.id,
                    field: "qty",
                    value: e.target.value,
                  })
                }
              />
              {state.alcoholLines.length > 1 ? (
                <button
                  type="button"
                  className={styles.rowRemove}
                  aria-label={`Убрать позицию ${index + 1}`}
                  onClick={() => dispatch({ type: "removeAlcoholLine", id: line.id })}
                >
                  ×
                </button>
              ) : null}
            </div>
          ))}
          <button
            type="button"
            className={styles.addLink}
            onClick={() => dispatch({ type: "addAlcoholLine" })}
          >
            Ещё позиция
          </button>
          <button
            type="button"
            className={styles.detailsLink}
            onClick={() => dispatch({ type: "setAlcoholDetailed", on: false })}
          >
            Сумма одним числом
          </button>
        </SectionCard>
      ) : (
        <AlcoholSection
          members={included}
          drank={state.drank}
          onToggleDrinker={(id) => dispatch({ type: "toggleDrank", memberId: id })}
          amount={state.alcoholTotal}
          onAmountChange={(amount) => dispatch({ type: "setAlcoholTotal", amount })}
          perDrinker={perDrinker ?? undefined}
          onOpenDetails={() => dispatch({ type: "setAlcoholDetailed", on: true })}
          onToggle={toggleAlcoholSection}
          reconcile={reconcileSentence}
          panelId="ae-alcohol"
        />
      ),
    });
  }

  // ── Бронь / Жильё (Ф6) ──
  //
  // A NEW SIBLING of the fixed Ф2 order, not a replacement for any of it, and it sits IMMEDIATELY
  // BEFORE «Платил». That is the one gap the order leaves and it is the right one: «Кто внёс»
  // inside this block IS «Кто платил» for a prepaid booking, and the block HIDES that section when
  // the prepayment is on — two controls answering the same question must be adjacent, never
  // separated by the food composition. For every seeded booking category `supports_alcohol` is
  // false, so «Ели» / «Отдельные блюда» / «Алкоголь» are absent anyway and this lands exactly where
  // Ф6 drew it on the old form: after «Кто участвует», before «Кто платил».
  const bookingFact = ((): ReactNode => {
    const what = isStayCategory ? "Жильё" : "Бронь";
    if (!bookingActive) {
      return (
        <>
          {what} · <b>не заполнено</b>
        </>
      );
    }
    if (booking.on) {
      return (
        <>
          {what} <b>{fmt(bookingHints.fullMinor)}</b> · внесено {fmt(bookingHints.paidMinor)}
        </>
      );
    }
    return (
      <>
        {what} · <b>оплачено целиком</b>
      </>
    );
  })();

  if (isBookingCategory) {
    blocks.push({
      key: "booking",
      // «P», NOT «G»: `safeScrollTo` resolves `[data-step~=…]` with querySelector, which takes the
      // FIRST match, so sharing the payer step's letter would send a payer error to this block.
      // «P» is outside the A–H survey alphabet on purpose — this is not one of the survey's steps,
      // and `SurveyStep` deliberately does not contain it (its errors are per-field, not per-step,
      // which is also why `errorFor("P")` is always null and no error strip renders here).
      step: "P",
      expanded: state.expanded.booking,
      node: state.expanded.booking ? (
        <SectionCard
          title={isStayCategory ? "Жильё и предоплата" : "Бронь и предоплата"}
          suffix={bookingActive ? "· в балансы идёт только внесённое" : undefined}
          onToggle={() => dispatch({ type: "toggleSection", section: "booking" })}
          panelId="ae-booking"
        >
          <BookingSection
            draft={booking}
            onChange={patchBooking}
            members={state.members}
            isStay={isStayCategory}
            hints={bookingHints}
            // Formatted, unlike Ф6's raw «50.00»: every other money figure on this screen carries
            // the currency sign, including the echo line directly beneath this one.
            paidLocked={recordedTotal !== null ? fmtWire(recordedTotal) : undefined}
            currency={currency || "EUR"}
            minorUnits={state.minorUnits}
            errors={bookingErrors}
          />
        </SectionCard>
      ) : (
        <FactRow
          expanded={false}
          controls="ae-booking"
          onToggle={() => dispatch({ type: "toggleSection", section: "booking" })}
        >
          {bookingFact}
        </FactRow>
      ),
    });
  }

  // ── Платил ──
  const primaryRow = state.payers.rows[state.payers.primaryIndex];
  const primaryMember = state.members.find((m) => m.id === primaryRow?.memberId);
  const payerFact = ((): ReactNode => {
    const amount = totalMinor > 0 ? ` ${fmt(tally.paidMinor)}` : "";
    if (state.payers.rows.length === 1) {
      const you = primaryMember?.id === viewerMemberId ? " (вы)" : "";
      return (
        <>
          Платил{" "}
          <b>
            {primaryMember?.name ?? "—"}
            {you}
          </b>{" "}
          · вся сумма{amount}
        </>
      );
    }
    return (
      <>
        Платили <b>{collectiveCount(state.payers.rows.length)}</b>
        {amount ? ` ·${amount}` : null}
      </>
    );
  })();

  blocks.push({
    key: "payers",
    step: "G",
    expanded: state.expanded.payers,
    node: state.expanded.payers ? (
      <PayerSection
        members={payerOptions}
        primaryMemberId={primaryRow?.memberId ?? 0}
        primaryAmount={payerAmountFor(state, state.payers.primaryIndex)}
        onPrimaryAmountChange={(amount) =>
          dispatch({ type: "setPayerAmount", index: state.payers.primaryIndex, amount })
        }
        onPrimaryMemberChange={(memberId) =>
          dispatch({ type: "setPayerMember", index: state.payers.primaryIndex, memberId })
        }
        frozen={state.payers.frozen}
        coPayers={coPayerIndices.map((i) => ({
          memberId: state.payers.rows[i].memberId,
          amount: payerAmountFor(state, i),
        }))}
        // PayerSection reports co-payer edits by CO-PAYER index; the reducer speaks payer-ROW
        // indices. The translation happens here, at the seam that holds both orders.
        onCoPayerMemberChange={(index, memberId) =>
          dispatch({ type: "setPayerMember", index: coPayerIndices[index], memberId })
        }
        onCoPayerAmountChange={(index, amount) =>
          dispatch({ type: "setPayerAmount", index: coPayerIndices[index], amount })
        }
        onRemoveCoPayer={(index) => dispatch({ type: "removePayer", index: coPayerIndices[index] })}
        onAddCoPayer={() => dispatch({ type: "addPayer" })}
        onToggle={() => dispatch({ type: "toggleSection", section: "payers" })}
        billLabel={totalMinor > 0 ? `· счёт ${fmt(totalMinor)}` : undefined}
        counter={
          <PaymentCounter
            state={counter}
            paid={fmt(tally.paidMinor)}
            total={fmt(tally.totalMinor)}
            remaining={fmt(Math.abs(tally.remainingMinor))}
            onLevelUp={
              shouldOfferLevelUp(balanceInput)
                ? () => dispatch({ type: "levelUpPayers" })
                : undefined
            }
          />
        }
        panelId="ae-payers"
      />
    ) : (
      <FactRow
        expanded={false}
        controls="ae-payers"
        onToggle={() => dispatch({ type: "toggleSection", section: "payers" })}
        leading={
          primaryMember ? (
            <Avatar
              size="sm"
              name={primaryMember.name}
              personId={primaryMember.id}
              payer={primaryMember.isPayerNode}
              aria-hidden
            />
          ) : undefined
        }
      >
        {payerFact}
      </FactRow>
    ),
  });

  // Consecutive COLLAPSED rows share one card with hairline dividers (pattern 3); an expanded
  // section, and any row carrying an error, stands alone.
  const renderedBlocks: ReactNode[] = [];
  let group: FormBlock[] = [];
  const wrap = (b: FormBlock) => {
    const message = errorFor(b.step);
    return (
      // `data-step` is where a domain REJECTION scrolls; `data-section` is where an edit ANCHOR
      // does. Two vocabularies, one element — see `safeScrollToSection`.
      <div key={b.key} data-step={b.step} data-section={b.key}>
        {b.node}
        {message !== null ? (
          <span className="field-error" role="alert" style={{ marginTop: "var(--sp-2)" }}>
            {message}
          </span>
        ) : null}
      </div>
    );
  };
  const flushGroup = () => {
    if (group.length === 0) return;
    renderedBlocks.push(
      <FactRowCard key={`group-${group[0].key}`}>{group.map(wrap)}</FactRowCard>,
    );
    group = [];
  };
  // Ф6 — «Платил» is HIDDEN while a prepayment is on: «Кто внёс» in the booking block above is
  // that question then, and there is exactly one payment to record. Filtered here rather than at
  // the push so the block above stays one unconditional statement and the reason lives in one
  // place. Not disabled, ABSENT — the same rule every other conditional section follows.
  const visibleBlocks = blocks.filter((b) => !(b.key === "payers" && payerStepHidden));
  for (const b of visibleBlocks) {
    if (!b.expanded && errorFor(b.step) === null) group.push(b);
    else {
      flushGroup();
      renderedBlocks.push(wrap(b));
    }
  }
  flushGroup();

  // ── CTA ───────────────────────────────────────────────────────────────────

  const saving = mutation.isPending || editMutation.isPending;
  const hasAmount = state.total.trim() !== "";
  const ctaLabel = saving
    ? "Сохраняю…"
    : isEdit
      ? "Сохранить изменения"
      : sumIsBookingPrice
        ? // Ф6 — the button is the last place to say that the €240.00 in the field above is NOT
          // what is about to be recorded, and that the amount beside it is.
          `Записать бронь · внесено ${fmt(bookingHints.paidMinor)}`
        : hasAmount
          ? `Записать ${fmt(totalMinor)}`
          : "Записать расход";
  // «сегодня · на шестерых · по €31.07» — live: the date word, the head count and the estimate all
  // track the form. Only rendered once there is something true to say.
  const ctaSubtext = sumIsBookingPrice
    ? // Ф6 — «в балансы идёт только внесённое · на шестерых сейчас по €8.34 · после полной оплаты
      // по €40.00». The ordinary per-participant estimate would divide the PRICE, which is the
      // exact confusion this phase removes.
      bookingCtaSubtext(bookingHints, included.length, currency || "EUR", state.minorUnits)
    : perParticipant !== null
      ? `${dateWordFor(state)} · ${headCountPhrase(included.length)} · по ${perParticipant}`
      : null;

  // EDIT: the recorded category may since have been REMOVED. It stays visible and the sections still
  // render as entered, but it is no longer a legal target — say so plainly instead of letting the
  // user hit a 400 on submit.
  const recordedCategoryGone =
    isEdit && state.categoryId > 0 && !categoryChosen && categoriesQuery.isSuccess;

  // What the CONFIRM SHEET shows. Only failures the user can act on without leaving it.
  const editSheetError = ((): string | null => {
    if (!editMutation.isError) return null;
    const ui = toUiError(editMutation.error);
    if (ui.kind === "domain" && ui.code === "AUDIT_ACTOR_REASON_REQUIRED") {
      return "Сервер не принял пустую причину — опишите правку и повторите.";
    }
    return "Проверьте соединение и попробуйте ещё раз — причина сохранена.";
  })();

  // EDIT: hold the form until the expense AND the roster AND the categories are in. Rendering early
  // would show the all-included default — a participant set the user did not enter, on a screen
  // whose whole job is to preserve what they did.
  const editLoadFailed =
    isEdit &&
    !hydratedRef.current &&
    (detailQuery.isError || categoriesQuery.isError || (!tripLoading && members.length === 0));

  if (isEdit && !hydratedRef.current) {
    return (
      <AppShell
        variant="form-back"
        active="add"
        title="Изменить расход"
        subtitle="Загружаем расход…"
        tripName={trip?.name}
        currency={currency || "EUR"}
        hrefFor={tripHrefFor(tripId)}
        onBack={() => navigate(-1)}
        onCancel={() => navigate(`/trips/${tripId}/expenses/${expenseId}`)}
      >
        {editLoadFailed ? (
          <Banner
            kind="error"
            title="Не удалось открыть расход"
            action={
              <Button
                variant="secondary"
                size="sm"
                onClick={() => navigate(`/trips/${tripId}/history`)}
              >
                К истории
              </Button>
            }
          >
            {detailQuery.isError
              ? "Возможно, расход был удалён. Откройте его заново из истории."
              : members.length === 0
                ? "В поездке нет участников — расход не на кого разделить."
                : "Не удалось загрузить данные поездки. Проверьте соединение и попробуйте ещё раз."}
          </Banner>
        ) : (
          <div role="status" aria-live="polite" className="t-caption">
            Загружаем расход…
          </div>
        )}
      </AppShell>
    );
  }

  // CREATE with an empty roster. The edit path has refused this since it was written (the branch
  // above), but the create path rendered the whole survey over nobody: every participant block
  // empty, «Записать» live, and the only thing standing between the tap and a 400 was the server.
  // Reachable in one way that is not hypothetical — settings lets the roster be emptied one person
  // at a time, and the last removal is not refused. `tripLoading` is what separates "no people"
  // from "people have not arrived yet"; without it this would flash over every cold open.
  if (!isEdit && !tripLoading && members.length === 0) {
    return (
      <AppShell
        variant="form-back"
        active="add"
        title="Новый расход"
        subtitle="Сначала нужны участники"
        tripName={trip?.name}
        currency={currency || "EUR"}
        hrefFor={tripHrefFor(tripId)}
        onBack={() => navigate(-1)}
        onCancel={() => navigate(`/trips/${tripId}/balances`)}
      >
        <EmptyState
          title="В поездке нет участников"
          action={
            <Button variant="primary" onClick={() => navigate(`/trips/${tripId}/settings`)}>
              Добавить участников
            </Button>
          }
        >
          Расход не на кого разделить — добавьте людей в настройках поездки, и форма заработает.
        </EmptyState>
      </AppShell>
    );
  }

  return (
    <AppShell
      variant="form-back"
      active="add"
      title={isEdit ? "Изменить расход" : "Новый расход"}
      subtitle={
        isEdit
          ? "Поправьте что нужно — доли и кто-кому-должен сервер пересчитает заново"
          : "Запишите расход — доли и кто-кому-должен посчитает сервер"
      }
      tripName={trip?.name}
      currency={currency || "EUR"}
      hrefFor={tripHrefFor(tripId)}
      onBack={() => navigate(-1)}
      onCancel={() =>
        navigate(isEdit ? `/trips/${tripId}/expenses/${expenseId}` : `/trips/${tripId}/balances`)
      }
    >
      {recordedCategoryGone ? (
        <Banner kind="info" title="Категория этого расхода убрана">
          Записать расход в неё больше нельзя — выберите другую, прежде чем сохранять.
        </Banner>
      ) : null}

      <form onSubmit={submit} noValidate>
        <div className={styles.aeLayout}>
          <div className={styles.formBody}>
            {/* ── «Как вчера» (Ш0) — the FIRST element of the form body, above the amount card.
                Pattern 16's prose says «над категориями»; the artboard is the rendered truth.
                It stands down the moment the form is touched: «в пустой форме» is its own
                precondition, and re-applying over an entry in progress would rewrite a table the
                user has already adjusted. ── */}
            {!isEdit && !touched && suggestion !== null ? (
              <div className={styles.accelRow}>
                <div className={styles.accelText}>
                  <span className={styles.accelTitle}>Как вчера</span>
                  <span className={styles.accelSub}>
                    {describeLastLike(suggestion, state.members)}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className={styles.accelBtn}
                  onClick={applyAccelerator}
                >
                  Применить
                </Button>
              </div>
            ) : null}

            {/* ── The reconcile notice: what the form moved BY ITSELF, and whose ──
                Always mounted, even with nothing to say: it owns a `role="status"` live region,
                and a live region that appears together with its first message is routinely missed
                by screen readers. `.noticeLive:empty` keeps the idle one out of the layout. It sits
                above «Сумма по чеку» because the correction that triggers it is made THERE, and
                because one reconcile can move the alcohol, a dish and a payer row at once — no
                single section owns it. ── */}
            <ReconcileNotice
              report={state.adjustments}
              members={state.members}
              payerRows={state.payers.rows}
              dishes={state.personalItems}
              currency={currency || "EUR"}
              minorUnits={state.minorUnits}
              onDismiss={() => dispatch({ type: "dismissAdjustments" })}
            />

            {/* ── Сумма ──
                `onBlur` on the WRAPPER is the commit hook. React's synthetic blur is `focusout`,
                so it bubbles: attention leaving the amount field — for the title, the date opener,
                a section below, anywhere — ends the total edit and applies «блюда + алкоголь ≤
                суммы чека» once, with a report. During the edit the reducer touches nothing, which
                is what stopped a retyped total from destroying the numbers already entered.
                `commitTotalEdit` is idempotent and returns its state by reference when nothing
                moved, so the extra blurs inside this card cost exactly nothing. ── */}
            <div
              data-step="A"
              data-section="amount"
              onBlur={() => dispatch({ type: "commitTotal" })}
            >
              <AmountCard
                value={state.total}
                onChange={(total) => dispatch({ type: "setTotal", total })}
                currency={currency || "EUR"}
                // Ф6 — «Цена брони» exactly while the deposit is smaller than the price: the field
                // stops meaning "what this bill cost" and starts meaning "what this thing costs",
                // and the label is the only thing on screen that says so.
                label={sumIsBookingPrice ? "Цена брони" : undefined}
                invalid={stepError?.step === "A"}
                inputRef={amountRef}
                autoFocus={!isEdit}
                dateWord={dateWordFor(state)}
                dateExpanded={state.expanded.date}
                onOpenDate={() => dispatch({ type: "toggleSection", section: "date" })}
                datePanelId={state.expanded.date ? "ae-date" : undefined}
                title={state.autoTitle.text}
                titleEdited={state.autoTitle.edited}
                onTitleChange={(title) => dispatch({ type: "setTitle", title })}
                onEraseTitle={() => dispatch({ type: "eraseTitle" })}
              />
              {errorFor("A") !== null ? (
                <span className="field-error" role="alert" style={{ marginTop: "var(--sp-2)" }}>
                  {errorFor("A")}
                </span>
              ) : null}
            </div>

            {/* ── Дата (pattern 17, opened from the amount card) ── */}
            {state.expanded.date ? (
              <div data-section="date">
                <DatePanel
                  id="ae-date"
                  preset={state.datePreset}
                  onPreset={(preset) => dispatch({ type: "setDatePreset", preset })}
                  date={state.date}
                  onDate={(date) => dispatch({ type: "setDatePreset", preset: "custom", date })}
                  showMeals={state.categorySupportsAlcohol}
                  meal={state.meal}
                  onMeal={(meal) => dispatch({ type: "setMeal", meal })}
                />
              </div>
            ) : null}

            {/* ── Категории ── */}
            <CategoryChips
              categories={categories}
              value={state.categoryId}
              onChange={onCategory}
              addHref={`/trips/${tripId}/settings`}
            />
            {categoryRefusal !== null ? (
              <span className="field-error" role="alert" style={{ marginTop: "var(--sp-2)" }}>
                {categoryRefusal}
              </span>
            ) : null}

            {/* ── Участвуют → Ели → Отдельные блюда → Алкоголь → Платил ── */}
            {renderedBlocks}

            {/* NO client estimate EVER stands alone — «по €31.07» when there is a bill, «по €27.00
                на пившего» when there is only alcohol. See `estimateOnScreen` for why those two
                cover every client-computed figure this screen can draw. */}
            {estimateOnScreen !== null ? (
              <p className={styles.disclaimer}>
                «{estimateOnScreen}» — ориентир; точные доли посчитает сервер
              </p>
            ) : null}

            {conflict ? (
              <Banner kind="error" title="Похоже, расход уже сохранён">
                Этот расход мог быть записан в прошлой попытке. Обновите балансы — если он там есть,
                повторять не нужно.
              </Banner>
            ) : null}
            {bannerError !== null ? (
              <Banner kind="error" title="Не удалось сохранить расход">
                {bannerError}
              </Banner>
            ) : null}
            {undoError !== null ? (
              <Banner kind="error" title="Отмена не прошла">
                {undoError}
              </Banner>
            ) : null}
          </div>

          {/* ── CTA: sticky on a phone, the right-hand rail on a desktop ── */}
          <div className={styles.formFooter}>
            <Button
              className={styles.cta}
              type="submit"
              variant="primary"
              block
              // …and locked while the undo window is open: the bill is already in the ledger, and
              // the second tap would write it again under a fresh idempotency key.
              disabled={saving || !categoryChosen || !hasAmount || written !== null}
            >
              {ctaLabel}
            </Button>
            {ctaSubtext !== null ? <p className={styles.ctaSub}>{ctaSubtext}</p> : null}
          </div>
        </div>
      </form>

      {/* ── Ш6 / pattern 15 — «Записано · €186.40» + «Отменить», five seconds ──
          The bill is ALREADY on the server; this is not a five-second buffer. The amount is the
          server's own echo, and the route change is `leaveAfterWrite`, fired by the toast's own
          timer — which is disabled outright while an undo is in flight or has failed, so the
          screen can never navigate away from an error the user has to read. */}
      {written !== null ? (
        <div className={styles.toastHost}>
          <Toast
            duration={undoMutation.isPending || undoMutation.isError ? 0 : UNDO_TOAST_MS}
            onDismiss={leaveAfterWrite}
            trailing={
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={undoMutation.isPending}
                onClick={() => undoMutation.mutate(written.id)}
              >
                {undoMutation.isPending ? "Отменяю…" : "Отменить"}
              </Button>
            }
          >
            {`Записано · ${fmtWire(written.total)}`}
          </Toast>
        </div>
      ) : showToast ? (
        <div className={styles.toastHost}>
          <div className="toast" role="status">
            {EDIT_SUCCESS_TOAST}
          </div>
        </div>
      ) : null}

      {/* EDIT: the reason is the confirm step, not a field bolted onto the button — the server
          writes an audited `edit` row and refuses a blank one. */}
      <EditReasonSheet
        open={pendingEdit !== null}
        saving={editMutation.isPending}
        error={editSheetError}
        onClose={() => {
          // Clear the MUTATION as well as the draft: `editSheetError` reads `editMutation.isError`,
          // which survives the close, so reopening showed the previous attempt's failure.
          editMutation.reset();
          setPendingEdit(null);
        }}
        onConfirm={(reason) => {
          if (pendingEdit) editMutation.mutate({ body: pendingEdit, reason });
        }}
      />
    </AppShell>
  );
}

/** `/trips/:tripId/expenses/new` — the create mode (EXP-02). */
export function AddExpensePage() {
  return <ExpenseSurveyPage />;
}

/**
 * `/trips/:tripId/expenses/:expenseId/edit` — the edit mode (UX-04).
 *
 * A non-numeric `:expenseId` yields NaN, which would disable the detail query and leave the screen
 * on its loading state forever; bounce it to the history list instead.
 *
 * `?section=` is the «правка из карточки» anchor. A QUERY PARAMETER rather than a hash: the hash
 * is the browser's own scroll-to-id mechanism, and handing it a section name that is not an
 * element id would either do nothing or fight this screen's own smooth scroll. The vocabulary is
 * {@link AnchorSection}; anything else is ignored and the form opens at the top.
 */
export function EditExpensePage() {
  const { tripId, expenseId } = useParams<{ tripId: string; expenseId: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const id = Number(expenseId);
  useEffect(() => {
    if (!Number.isFinite(id)) navigate(`/trips/${tripId}/history`, { replace: true });
  }, [id, tripId, navigate]);
  if (!Number.isFinite(id)) return null;
  return <ExpenseSurveyPage expenseId={id} anchor={parseAnchor(searchParams.get("section"))} />;
}

/**
 * A human message for a domain code with no server `detail`.
 *
 * The three Ф2 dish sentences are the reason this list matters more than it did: without them the
 * engine's English detail («personal item owner 6 has no participation row…») was the only thing on
 * screen, and now that the codes resolve to a step there would otherwise be nothing at all.
 */
function stepMessageFor(code: string): string {
  switch (code) {
    case "AMBIGUOUS_MULTI_PAYER_NETTING":
      // docs/NEXT-STEPS.md §4.4: a dish can flip a bill that used to net fine into this state, so
      // the copy names the way OUT, not just the shape of the problem.
      return "Несколько должников и несколько получателей — упростите: пусть счёт оплатит один человек, или уберите отдельное блюдо.";
    case "PAYMENTS_SUM_MISMATCH":
      return "Сумма плательщиков не сходится с итогом. Поправьте суммы — введённое сохранено.";
    case "PAYMENT_AMOUNT_NOT_POSITIVE":
      return "У каждого плательщика сумма должна быть больше нуля.";
    case "ALCOHOL_REQUIRES_DRINKER":
      return "В счёте есть алкоголь — отметьте хотя бы одного, кто пил.";
    case "ALCOHOL_EXCEEDS_TOTAL":
      return "Алкоголь не может быть дороже всего счёта.";
    // Ф2 «Отдельные блюда» — the three personal-line-item rejections.
    case "PERSONAL_ITEM_NOT_POSITIVE":
      return "У отдельного блюда цена должна быть больше нуля.";
    case "PERSONAL_ITEM_UNKNOWN_PERSON":
      return "Блюдо записано на того, кто не участвует в этом расходе — отметьте его или уберите блюдо.";
    case "PERSONAL_EXCEEDS_TOTAL":
      return "Отдельные блюда и алкоголь вместе не могут быть дороже всего счёта.";
    case "FOOD_REQUIRES_EATER":
      return "Отметьте хотя бы одного, кто ел общее.";
    case "NO_PARTICIPANTS":
      return "Выберите хотя бы одного участника.";
    case "NEGATIVE_TOTAL":
      return "Сумма по чеку не может быть отрицательной.";
    default:
      return "Поправьте этот шаг и повторите.";
  }
}

/** Map a DRF serializer field name onto its section anchor (best-effort). */
function fieldToStep(field: string): SurveyStep | undefined {
  switch (field) {
    case "total":
      return "A";
    case "participations":
      return "B";
    case "alcohol":
      return "F";
    case "personal_items":
      return "DISH";
    case "payments":
      return "G";
    default:
      return undefined;
  }
}

export default AddExpensePage;
