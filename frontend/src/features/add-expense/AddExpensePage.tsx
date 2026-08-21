// AddExpensePage.tsx — the HERO screen: the guided A→H expense survey, in BOTH of its modes.
//
//   /trips/:tripId/expenses/new        → AddExpensePage   (EXP-02, a single POST /api/expenses/)
//   /trips/:tripId/expenses/:id/edit   → EditExpensePage  (UX-04, a single PUT  /api/expenses/:id/)
//
// ONE component, two modes, deliberately. Until UX-04 there was no edit screen at all: a typo in
// the total meant deleting the expense and walking the whole seven-step survey again. The obvious
// shortcut — copying this file — would have forked five hard-won fixes that live in it (the payer
// mirror, comma decimals, the authoritative category ids, the over-precision guard, the RHF-owned
// total) and they would have drifted within a week. `expenseId` is the only difference: when it is
// present the screen hydrates from that expense and PUTs; otherwise it starts blank and POSTs.
//
// One job either way: capture ONE shared expense as a branching survey and send it in a SINGLE
// request. The server computes the split (food/alcohol components, per-person shares, per-payer
// roll-up, reconciliation) and returns it — the client NEVER derives money. The one exception is
// the LiveTally echo (the user's own typed payer amounts vs the typed total), the single permitted
// client arithmetic (CLAUDE.md §5).
//
// Architecture (two cooperating state owners, mirroring CreateTripPage):
//   - useReducer(surveyReducer): the survey draft — branch reveal, visible-step renumber,
//     cascade-on-exclude. All participants pre-selected (EXP-02); excluding one cascades.
//   - react-hook-form + zod: field validation for the static A-step fields (date/total) mirroring
//     the server's per-step rules. €0.00 comped is VALID.
//
// Submit (single POST):
//   1. Re-validate the tally (integer minor units). If NOT exact → reveal the payer field-error and
//      window.scrollTo the payer step (NEVER the element focus-scroll API — it breaks the embedded
//      preview, CLAUDE.md §5), preserve all input, submit nothing.
//   2. If exact → disable the button, swap to «Сохраняю…», POST createExpense(toPayload(state),
//      idemKey) with a STABLE Idempotency-Key minted ONCE per submit attempt (a ref, not per render
//      — Pitfall 3). On success → invalidate balances/history/reports/trip, toast «Расход добавлен»,
//      navigate. On error (toUiError): a domain 400 routes to its survey step via domainCodeToStep
//      (AMBIGUOUS_MULTI_PAYER_NETTING → step G, recoverable, NEVER auto-decompose); a 409 → conflict
//      banner; 5xx/network → retryable banner (input preserved, key reused on retry); 401/403 handled.
//
// Submit (EDIT): no idempotency key — a PUT is a full replace, so a replay converges rather than
// duplicating; the button stays disabled while pending and nothing auto-retries. The reason is
// mandatory (the server writes an `action="edit"` audit row and refuses a blank one), so it is
// captured as the confirm step in EditReasonSheet rather than bolted onto the button.

import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router-dom";

import { createExpense, editExpense, getExpense } from "../../api/expenses";
import { listCategories, selectableCategories } from "../../api/trips";
import { queryKeys } from "../../api/queryKeys";
import type { CategoryT } from "../../api/dto";
import { supportsBooking, supportsStay } from "../../api/dto";
import { domainCodeToStep, toUiError } from "../../lib/errors";
import type { SurveyStep as ErrorStep } from "../../lib/errors";
import { newIdempotencyKey } from "../../lib/idempotency";
import { formatParts } from "../../lib/money";
import { useActiveTrip } from "../../app/ActiveTripProvider";
import { useSession } from "../../app/SessionProvider";
import { AppShell, Avatar, Banner, Button, Field, Input } from "../../components";
import { EditReasonSheet } from "./EditReasonSheet";
import type { NavItem } from "../../components";
import {
  AlcoholLineList,
  CategoryGrid,
  LiveTally,
  PayerRowList,
  PersonSwitchList,
  StepCard,
  TrustAnchor,
} from "./steps";
import {
  includedMembers,
  initialSurveyState,
  surveyReducer,
} from "./surveyReducer";
import type { SurveyMember } from "./surveyReducer";
import { computeTally } from "./tally";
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
import { addExpenseSchema, isValidMoney } from "./addExpenseSchema";
import type { AddExpenseFormValues } from "./addExpenseSchema";
import styles from "./AddExpensePage.module.css";

const SUCCESS_TOAST = "Расход добавлен";
const EDIT_SUCCESS_TOAST = "Расход изменён";
/** Brief delay so the «Расход добавлен» toast is visible before the route changes. */
const TOAST_BEFORE_NAV_MS = 700;
const TRIPS_ROUTE = "/trips";

/** Today as YYYY-MM-DD (local) — the default expense date. */
function today(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/**
 * Scroll the viewport to a step section by its data-step, with a header offset. Uses window.scrollTo
 * ONLY — never the element focus-scroll API (CLAUDE.md §5 — it breaks the embedded preview; this is
 * the design's safeScrollTo). Tolerant of a jsdom env where layout APIs are stubs.
 */
function safeScrollToStep(step: string) {
  if (typeof document === "undefined") return;
  const el = document.querySelector(`[data-step="${step}"]`) as HTMLElement | null;
  if (!el || typeof window === "undefined") return;
  const rect = el.getBoundingClientRect();
  const top = (window.pageYOffset || document.documentElement.scrollTop || 0) + rect.top - 88;
  try {
    window.scrollTo({ top, behavior: "smooth" });
  } catch {
    window.scrollTo(0, top);
  }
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
}

export function ExpenseSurveyPage({ expenseId }: ExpenseSurveyPageProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { tripId, trip, persons, currency, minorUnits, isLoading: tripLoading } = useActiveTrip();
  const { user } = useSession();
  const isEdit = expenseId !== undefined;

  // The participant the signed-in user claimed (MEMBER-02), if any — the default payer. Guided
  // setup creates every Person unlinked, so this is undefined until someone uses «Это я»; the
  // reducer then falls back to the first person in the roster exactly as before.
  const viewerMemberId = user ? persons.find((p) => p.user === user.id)?.id : undefined;

  // Build the survey roster from the trip's persons (presentation facts; isPayerNode = settled_by null).
  const members: SurveyMember[] = useMemo(
    () =>
      persons.map((p) => ({
        id: p.id,
        name: p.display_name,
        isPayerNode: p.settled_by === null,
      })),
    [persons],
  );

  // The trip's OWN category list (UX-10). Single source of truth for both the picker and the
  // branch reveal — there is no client-side category vocabulary any more.
  //
  // What used to live here: a `CategorySlug` ('food'|'store'|'exc') → real-id map, resolved by name
  // matching across three caches with a hardcoded {food:1,store:2,exc:3} fallback. All of that
  // existed only because the client had to GUESS which server id its three hardcoded tiles meant,
  // and it is exactly what made a user-created «Паром» unselectable. The tiles ARE the fetched rows
  // now, so the id is never guessed and the guessing code is gone.
  const categoriesQuery = useQuery({
    queryKey: queryKeys.categories(tripId),
    queryFn: () => listCategories(tripId),
    enabled: Number.isFinite(tripId),
    // The app-wide default is false (main.tsx), deliberately. This ONE query opts back in because
    // «Своя» opens trip-settings in another tab: coming back to this one is exactly the moment a
    // newly created category must appear, and it is the only way this list changes under us.
    refetchOnWindowFocus: true,
  });
  // The setup-seed cache (written by CreateTripPage from the POST /trips/setup/ body) is a warm
  // start for the very first expense of a brand-new trip, before the live query resolves.
  const cachedCategories = queryClient.getQueryData<CategoryT[]>(queryKeys.tripCategories(tripId));
  // Tombstoned categories are in the list on purpose (history has to keep resolving their names),
  // but they are not a valid CHOICE — the server rejects an expense filed under one.
  const categories = useMemo(
    () => selectableCategories(categoriesQuery.data ?? cachedCategories),
    [categoriesQuery.data, cachedCategories],
  );
  // EDIT: the expense being changed. `enabled` keeps this a no-op in create mode, and the form is
  // gated on it below — hydrating late would mean showing (and letting the user submit) the
  // all-included default participant set for a bill that actually excluded someone.
  const detailQuery = useQuery({
    queryKey: queryKeys.expense(tripId, expenseId ?? 0),
    queryFn: () => getExpense(expenseId as number),
    enabled: isEdit && Number.isFinite(tripId) && Number.isFinite(expenseId),
  });

  const [state, dispatch] = useReducer(surveyReducer, members, (m) => ({
    ...initialSurveyState(m),
    date: today(),
  }));

  // The lazy initializer runs ONCE with the empty roster (persons resolve AFTER mount). Re-seed the
  // survey draft the first time the real roster arrives so `included`/`ate`/payers reflect the trip
  // (mirrors SettlePage's seed-once-after-load pattern). Guarded by a ref so it never clobbers edits.
  const seededRef = useRef(false);
  useEffect(() => {
    if (seededRef.current || members.length === 0) return;
    if (isEdit) return; // edit seeds from the expense instead — see the hydrate effect below
    seededRef.current = true;
    dispatch({ type: "reseed", members, date: today(), viewerMemberId });
  }, [members, viewerMemberId, isEdit]);

  // Select the first category as soon as the list arrives, so the common case stays one tap
  // shorter. Runs once (a ref, not a `categoryId === 0` test) so a refetch mid-entry can never
  // silently undo the user's choice.
  const categorySeededRef = useRef(false);
  useEffect(() => {
    if (categorySeededRef.current || categories.length === 0) return;
    // EDIT: the expense already HAS a category; picking the first one for the user would silently
    // re-file the bill under «Еда» the moment the list resolved.
    if (isEdit) return;
    categorySeededRef.current = true;
    const first = categories[0];
    dispatch({
      type: "setCategory",
      categoryId: first.id,
      supportsAlcohol: first.supports_alcohol,
    });
  }, [categories, isEdit]);

  // The chosen row — the summary rail renders the trip's OWN name for it, not a translated label.
  const selectedCategory = categories.find((c) => c.id === state.categoryId);
  // The submit gate. It used to ask "has an authoritative category source resolved?", because the
  // id in state could still be the hardcoded 1/2/3 guess. The honest question now is whether the
  // selected id is actually one of the trip's SELECTABLE categories — which covers both the cold
  // deep-link window (list not arrived, nothing selected) and the case where the category was
  // removed in another tab while this form was open (the server would reject that expense).
  const categoryChosen = selectedCategory !== undefined;

  const {
    register,
    handleSubmit,
    watch,
    reset,
    formState: { errors },
  } = useForm<AddExpenseFormValues>({
    resolver: zodResolver(addExpenseSchema),
    defaultValues: { date: state.date, total: "" },
  });

  // EDIT: hydrate the whole draft from the recorded expense, ONCE, after BOTH the roster and the
  // detail have arrived. Both are needed — the participation map is keyed by roster member, so
  // hydrating against an empty roster would mark everyone excluded.
  const hydratedRef = useRef(false);
  const detail = detailQuery.data;
  // The CATEGORY LIST is a third prerequisite, and leaving it out was a silent data-corruption
  // bug rather than a loading glitch. `hydrate` freezes `categorySupportsAlcohol` once; if the
  // list has not arrived, the recorded category cannot be found and the fallback
  // (`alcohol_lines.length > 0`) says FALSE for any food bill without wine. That hides steps C/D
  // and makes toPayload send `ate: true` for every included member — so an untouched save of a
  // bill where someone did not eat silently re-splits it over everyone, with the field that
  // changed never shown on screen.
  const categoriesResolved = categoriesQuery.isSuccess || cachedCategories !== undefined;
  useEffect(() => {
    if (!isEdit || hydratedRef.current || members.length === 0 || !detail) return;
    if (!categoriesResolved) return;
    hydratedRef.current = true;
    // The category may since have been REMOVED, so look it up in the FULL list (tombstones
    // included): the branch must still render the way the bill was actually entered. Whether it is
    // still a legal choice is a separate question, answered by `categoryChosen`.
    const recorded = (categoriesQuery.data ?? cachedCategories ?? []).find(
      (c) => c.id === detail.expense.category,
    );
    dispatch({
      type: "hydrate",
      members,
      categoryId: detail.expense.category,
      categorySupportsAlcohol: recorded?.supports_alcohol ?? detail.alcohol_lines.length > 0,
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
        // `qty` is a DecimalField(decimal_places=4), so the server returns a whole by-item COUNT
        // as "3.0000". The submit guard validates a by-item quantity with /^\d+$/ — correctly, a
        // count of shots is a whole number — so the string the server itself produced fails it and
        // an untouched edit of any «Поштучно» line could not be saved at all. Trimming an all-zero
        // fraction is a FORMAT fix at the boundary, not money math: the value is unchanged, and
        // the stepper renders a count rather than "3.0000".
        // by-item: "3.0000" -> "3" (the stepper renders a count). by-volume: "2.0000" -> "2",
        // "1.5000" -> "1.5" -- trailing zeros only, so the value is untouched and 1.05 survives.
        qty:
          l.kind === "item"
            ? l.qty.replace(/\.0+$/, "")
            : l.qty.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, ""),
      })),
      payers: detail.payments.map((pay) => ({
        memberId: pay.payer,
        amount: pay.amount,
        // Ф6 — carry the recorded day so a full-replace edit cannot flatten a booking's two
        // payments onto one date.
        paidOn: pay.paid_on ?? null,
      })),
    });
    // Ф6 — hydrate the booking half. The SUM field shows the PRICE (that is what the field means
    // once a booking exists), and the recorded total is held aside so the edit can send it back
    // unchanged. `on` is true whenever the booking is not yet paid in full: that is exactly when
    // the price and the recorded total differ, and therefore when the field has to read «Цена
    // брони».
    const recordedBooking = detail.booking;
    if (recordedBooking) {
      setRecordedTotal(detail.expense.total);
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
    }

    // RHF owns date + total (the live tally reads `watch("total")` and submit uses `values.total`),
    // so they must be seeded there too, not only in the reducer. With a booking the field carries
    // the PRICE, not the recorded total — see the hydrate note above.
    reset({
      date: detail.expense.date,
      total: recordedBooking ? recordedBooking.full_price : detail.expense.total,
    });
  }, [isEdit, members, detail, categoriesResolved, categoriesQuery.data, cachedCategories, reset]);

  // Ф6 — the booking half of the draft. Held OUTSIDE the survey reducer deliberately: it is a
  // self-contained block with its own fields and its own validation, and the reducer's job is the
  // participant/alcohol branch reveal. Keeping them apart also means the pre-Ф6 survey is
  // untouched by this phase.
  const [booking, setBooking] = useState<BookingDraft>(emptyBookingDraft);
  const [bookingErrors, setBookingErrors] = useState<Partial<Record<keyof BookingDraft, string>>>(
    {},
  );
  // EDIT of a booking: the total the SERVER recorded (== the sum of its payments). Held verbatim
  // so the edit can send it back without the client ever adding the payments up itself.
  const [recordedTotal, setRecordedTotal] = useState<string | null>(null);
  const patchBooking = (patch: Partial<BookingDraft>) => setBooking((b) => ({ ...b, ...patch }));

  // A STABLE Idempotency-Key per submit ATTEMPT. Minted once on first submit, reused across retries
  // (network blip / 5xx) so the server replays (200) instead of duplicating; reset after success.
  const idempotencyKeyRef = useRef<string | null>(null);

  // Per-step inline error text (keyed by the error SurveyStep) + a retry/conflict banner.
  const [stepError, setStepError] = useState<{ step: ErrorStep; message: string } | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [showToast, setShowToast] = useState(false);
  // EDIT: the validated body waiting for its audit reason. Holding it here (rather than
  // re-deriving on confirm) means the sheet confirms exactly what was validated — the survey
  // cannot be edited behind the open sheet and change what gets sent.
  const [pendingEdit, setPendingEdit] = useState<ReturnType<typeof toPayload> | null>(null);

  const included = includedMembers(state);
  // FEAT-1: the bill total is owned by RHF (register("total")), NOT the survey reducer, so the live
  // tally must read the RHF value — `state.total` is never written during entry and stays "", which
  // pinned the LiveTally / «Итого по чеку» echo at €0.00 and made it read "over" the moment any payer
  // amount was typed. Submit already recomputes from `values.total`, so only the live echo was wrong.
  const totalValue = watch("total");
  const tally = computeTally(totalValue ?? "", state.payers, minorUnits);

  // Ф6 — which entry shape this category uses. DATA, not a name match (see Category.kind).
  const isBookingCategory = selectedCategory ? supportsBooking(selectedCategory) : false;
  const isStayCategory = selectedCategory ? supportsStay(selectedCategory) : false;
  // A booking row is written when the prepayment is on OR the stay fields carry anything — a villa
  // with dates and an address is a booking even when it was paid in full up front.
  //
  // `recordedTotal !== null` means this expense ALREADY has a booking, and then it stays one
  // regardless: a fully-paid booking hydrates with the disclosure closed and no stay fields, so
  // without this clause an edit that only fixed the title would silently delete its price, its
  // dates and its deposit. Turning a booking back into a plain expense is an API-level operation,
  // not something the edit form should do as a side effect of a closed accordion.
  const bookingActive =
    isBookingCategory && (recordedTotal !== null || bookingDraftIsMeaningful(booking));
  // The live echo: nights, €/night, what is left, and the two per-head orientation figures. The
  // form's sum field is the PRICE while a prepayment is on, which is why it feeds `fullPrice`.
  const bookingHints = computeBookingHints({
    fullPrice: totalValue ?? "",
    // EDIT locks the payments, so the echo reads the recorded total rather than an input.
    paidNow: recordedTotal ?? booking.paidNow,
    members: included.length,
    minorUnits,
    checkIn: booking.checkIn,
    checkOut: booking.checkOut,
  });
  // «Цена брони» exactly while the deposit is smaller than the price — the brief's own rule. A
  // booking paid in full is just a bill, and its field says so.
  const sumIsBookingPrice = booking.on && !bookingHints.settled;
  // The payer step is the survey's way of splitting a total across wallets. With a prepayment on
  // there is exactly one payment — the deposit — and «Кто внёс» inside the booking block IS that
  // question, so asking it twice would be two controls fighting over the same fact.
  const payerStepHidden = booking.on;

  // Pre-format the tally display strings via Intl (display only — the integers come from computeTally).
  // Build the decimal string from the integer minor units with NO float arithmetic (CR-03 — the
  // "never float in the money path" rule covers display helpers that round-trip through IEEE-754).
  // e.g. minor=18641, minorUnits=2 -> "186.41" exactly (the old `/ 10 ** minorUnits` gave
  // 186.41000000000001). For a 0-minor-unit currency there is no fraction, so emit no trailing dot.
  const fmt = (minor: number) => {
    const sign = minor < 0 ? "-" : "";
    const digits = String(Math.abs(minor)).padStart(minorUnits + 1, "0");
    const cut = digits.length - minorUnits;
    const intPart = digits.slice(0, cut);
    const fracPart = digits.slice(cut);
    const decimal = minorUnits > 0 ? `${sign}${intPart}.${fracPart}` : `${sign}${intPart}`;
    const parts = formatParts(decimal, currency || "EUR", minorUnits);
    return `${parts.cur}${parts.integer}${parts.fraction}`;
  };

  /**
   * The failure vocabulary shared by both modes: a domain 400 routes focus back to the survey step
   * that caused it, a DRF field 400 does the same best-effort, and everything else becomes a
   * banner. The typed input is never discarded.
   */
  function onSurveyError(e: unknown) {
    const ui = toUiError(e);
    if (ui.kind === "domain") {
      // A blank audit reason is refused by the server on an edit. It cannot route to a survey step
      // (it belongs to the confirm sheet, not the form), so it gets its own banner.
      if (ui.code === "AUDIT_ACTOR_REASON_REQUIRED") {
        setBannerError("Нужна причина правки — откройте «Сохранить изменения» и укажите её.");
        return;
      }
      // Otherwise route focus back to its survey step. AMBIGUOUS_MULTI_PAYER_NETTING maps to step G
      // (payer) — RECOVERABLE, we NEVER auto-decompose the split (rejected v2 anti-feature; the
      // server is the arbiter).
      const step = domainCodeToStep(ui.code);
      if (step) {
        setStepError({ step, message: ui.detail || stepMessageFor(ui.code) });
        safeScrollToStep(step);
      } else {
        setBannerError(ui.detail || "Не удалось сохранить расход");
      }
      return;
    }
    if (ui.kind === "fields") {
      // A DRF field 400 → map each field to its step (best-effort), else a generic banner.
      for (const [key, msgs] of Object.entries(ui.fields)) {
        const msg = Array.isArray(msgs) ? msgs.join(" ") : String(msgs);
        const step = fieldToStep(key);
        if (step) {
          setStepError({ step, message: msg });
          safeScrollToStep(step);
          return;
        }
      }
      setBannerError("Проверьте введённые данные");
      return;
    }
    if (ui.kind === "conflict") {
      // Same-key / different-payload (or already-disabled) → a conflict banner, NOT a field error.
      setConflict(true);
      return;
    }
    if (ui.kind === "forbidden") {
      setBannerError("У вас нет доступа к этой поездке");
      return;
    }
    // 5xx / network (and the 401 fallback — the axios interceptor handles the real refresh/redirect)
    // → retryable banner; the typed input is preserved and, on create, the SAME key is reused.
    setBannerError("Сервер не ответил. Введённое сохранено — попробуйте ещё раз.");
  }

  const mutation = useMutation({
    mutationFn: (body: ReturnType<typeof toPayload>) =>
      createExpense(body, idempotencyKeyRef.current ?? newIdempotencyKey()),
    onSuccess: async () => {
      // The split/breakdown/balances are all server-owned — invalidate so every dependent view
      // re-fetches. Never compute the split locally.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.balances(tripId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.history(tripId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.reports(tripId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.trip(tripId) }),
      ]);
      idempotencyKeyRef.current = null; // next attempt mints a fresh key
      setShowToast(true);
      window.setTimeout(() => navigate(`/trips/${tripId}/balances`), TOAST_BEFORE_NAV_MS);
    },
    onError: onSurveyError,
  });

  // EDIT: a full-replace PUT. No Idempotency-Key — the request is idempotent by construction
  // (a replay writes the same end state), so the only guard needed is "do not fire twice at once",
  // which the disabled button provides. Failure handling is shared with create via `onSurveyError`.
  const editMutation = useMutation({
    mutationFn: (args: { body: ReturnType<typeof toPayload>; reason: string }) =>
      editExpense(expenseId as number, args.body, args.reason),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.balances(tripId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.history(tripId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.reports(tripId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.trip(tripId) }),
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
      // Where the user can fix it decides where they stay.
      //
      // A rejection that belongs to a SURVEY STEP (payers that do not add up, a missing drinker)
      // is fixed behind the sheet, so the sheet closes and focus moves to that step. Everything
      // else — a rejected reason, a network blip, a 5xx — is fixed or retried from the sheet
      // itself, and closing it would throw away the reason just typed.
      const ui = toUiError(e);
      const belongsToAStep =
        (ui.kind === "domain" && ui.code !== "AUDIT_ACTOR_REASON_REQUIRED") || ui.kind === "fields";
      if (belongsToAStep) setPendingEdit(null);
      onSurveyError(e);
    },
  });

  function clearErrors() {
    setStepError(null);
    setBannerError(null);
    setConflict(false);
  }

  /**
   * Validate the booking half, returning the per-field errors (empty === valid).
   *
   * All of it is FIELD-DOMAIN validation — is this a number, is a person chosen, is the check-out
   * after the check-in. The arithmetic question («does the deposit exceed the price?») is checked
   * only as a live HINT and is decided authoritatively by the server (BOOKING_OVERPAID), because
   * the client is not the arbiter of money.
   */
  function validateBooking(): Partial<Record<keyof BookingDraft, string>> {
    const errs: Partial<Record<keyof BookingDraft, string>> = {};
    if (!bookingActive) return errs;

    if (booking.on && recordedTotal === null) {
      // CREATE only — in edit mode the recorded payments are not re-typed (see BookingSection).
      if (!isValidMoney(booking.paidNow, minorUnits)) {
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
      if (!isValidMoney(booking.depositAmount, minorUnits) || !booking.depositAmount.trim()) {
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
   * BookingOverlay for the three cases and why each one overrides what it does.
   */
  function bookingOverlay(values: AddExpenseFormValues): BookingOverlay | null {
    if (!bookingActive) return null;
    const trimmedDeposit = booking.depositOn ? booking.depositAmount.trim().replace(",", ".") : null;
    const overlay: BookingOverlay = {
      booking: {
        // The sum field IS the price whenever a booking is attached.
        full_price: values.total.trim().replace(",", "."),
        due_date: booking.dueDate || null,
        check_in: booking.checkIn || null,
        check_out: booking.checkOut || null,
        address: booking.address.trim(),
        listing_url: booking.listingUrl.trim(),
        deposit_amount: trimmedDeposit,
        deposit_holder: booking.depositOn ? booking.depositHolder : null,
      },
    };
    if (recordedTotal !== null) {
      // EDIT: the expense keeps the total the server recorded; the payments ride back untouched.
      overlay.total = recordedTotal;
    } else if (booking.on) {
      // CREATE with a prepayment: the ledger records the deposit, from the person who put it down.
      const amount = booking.paidNow.trim().replace(",", ".");
      overlay.total = amount;
      overlay.payments = [{ payer: booking.payer, amount, paid_on: values.date }];
    }
    return overlay;
  }

  function submit(values: AddExpenseFormValues) {
    clearErrors();
    setBookingErrors({});

    // Never submit without a real, chosen category (WR-04's successor). On a cold deep-link the
    // list is still in flight and nothing is selected; the button is already disabled, so this is
    // the belt-and-braces half — it guarantees `category: 0` can never reach the server.
    if (!categoryChosen) {
      setBannerError("Выберите категорию — список поездки ещё загружается.");
      return;
    }

    // Ф6 — the booking half first: its errors sit inside the block, not on a survey step.
    const bookingIssues = validateBooking();
    if (Object.keys(bookingIssues).length > 0) {
      setBookingErrors(bookingIssues);
      safeScrollToStep("P");
      return;
    }

    // Re-validate the tally (the single client check). If the payers don't sum to the total exactly,
    // reveal the payer field-error and scroll to step G — submit NOTHING, preserve all input.
    //
    // SKIPPED with a prepayment on: the payer rows are not what gets sent then. The single deposit
    // payment is built in `bookingOverlay`, and it balances the recorded total by construction —
    // checking the survey's untouched payer rows against the PRICE would fail every booking.
    const liveTally = computeTally(values.total, state.payers, minorUnits);
    if (!payerStepHidden && liveTally.status !== "exact") {
      setStepError({
        step: "G",
        message:
          "Сумма плательщиков не сходится с итогом. Поправьте суммы — введённое сохранено.",
      });
      safeScrollToStep("G");
      return;
    }

    // FE-ADD-EXPENSE-2: the tally TRUNCATES fractions and honors a sign, so an over-precise
    // ("2.001") or negative payer amount can pass the exact check yet 400 server-side. Validate the
    // free-typed money strings CLIENT-SIDE so the problem is a calm step error, not a raw DRF 400.
    if (!payerStepHidden && state.payers.some((p) => !isValidMoney(p.amount, minorUnits))) {
      setStepError({
        step: "G",
        message: "Проверьте суммы плательщиков: число без минуса и без лишних знаков после запятой.",
      });
      safeScrollToStep("G");
      return;
    }
    if (state.categorySupportsAlcohol && state.alcohol) {
      const badAlcohol = state.alcoholLines.some(
        (l) =>
          !isValidMoney(l.unitPrice, minorUnits) ||
          !isValidMoney(l.qty, l.mode === "by-volume" ? 4 : 0),
      );
      if (badAlcohol) {
        setStepError({
          step: "F",
          message:
            "Проверьте цену и количество алкоголя: число без минуса и без лишних знаков после запятой.",
        });
        safeScrollToStep("F");
        return;
      }
    }

    // Build the real composite body. The RHF values (date/total) are authoritative for those fields;
    // the reducer owns the category, participations, alcohol and payments. `state.categoryId` is a
    // real fetched id by construction (see `categoryChosen`), so there is nothing to re-resolve.
    const body = toPayload(
      { ...state, date: values.date, total: values.total },
      tripId,
      bookingOverlay(values),
    );

    if (isEdit) {
      // An edit is accountable: hold the validated body and ask for the reason. Nothing is sent
      // until the sheet is confirmed, so «Сохранить» here is genuinely reversible.
      setPendingEdit(body);
      return;
    }

    // Mint the stable per-attempt idempotency key ONCE (reused across retries of this attempt).
    if (idempotencyKeyRef.current === null) {
      idempotencyKeyRef.current = newIdempotencyKey();
    }
    mutation.mutate(body);
  }

  // One action carries both halves — the id that goes into the payload and the alcohol flag that
  // reveals steps C–F — so they can never disagree about which category is selected.
  //
  // Ф6 adds a third: switching to a category that cannot take a booking CLEARS the booking draft.
  // The section is hidden either way, and a half-filled hidden block would otherwise be submitted
  // — the same trap `setCategory` already avoids for the alcohol gate, for the same reason.
  function onCategory(category: CategoryT) {
    dispatch({
      type: "setCategory",
      categoryId: category.id,
      supportsAlcohol: category.supports_alcohol,
    });
    if (!supportsBooking(category)) {
      setBooking(emptyBookingDraft());
      setBookingErrors({});
    } else if (!supportsStay(category)) {
      // Booking, but not a stay: the roof-only fields no longer apply.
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

  const payerErr = stepError?.step === "G" ? stepError.message : null;
  const saving = mutation.isPending || editMutation.isPending;

  // What the CONFIRM SHEET shows. Only failures the user can act on without leaving it: a rejected
  // reason, or a request that never landed. Step-level rejections already closed the sheet.
  const editSheetError = ((): string | null => {
    if (!editMutation.isError) return null;
    const ui = toUiError(editMutation.error);
    if (ui.kind === "domain" && ui.code === "AUDIT_ACTOR_REASON_REQUIRED") {
      return "Сервер не принял пустую причину — опишите правку и повторите.";
    }
    return "Проверьте соединение и попробуйте ещё раз — причина сохранена.";
  })();

  // EDIT: the recorded category may since have been REMOVED. It stays visible in the summary and
  // the branch still renders as entered, but it is no longer a legal target, so say so plainly
  // instead of letting the user hit a 400 on submit.
  const recordedCategoryGone =
    isEdit && state.categoryId > 0 && !categoryChosen && categoriesQuery.isSuccess;

  // EDIT: hold the form until BOTH the expense and the roster are in. Rendering the survey early
  // would show `initialSurveyState`'s all-included default — a participant set the user did not
  // enter, on a screen whose whole job is to preserve what they did.
  // C6: the gate below waits for the expense AND the roster AND the categories. Any of the three
  // failing used to leave «Загружаем расход…» on screen forever, because the only exit was a
  // successful hydrate. Treat a failure of any of them as an error state with a way out.
  const editLoadFailed =
    isEdit &&
    !hydratedRef.current &&
    (detailQuery.isError ||
      categoriesQuery.isError ||
      (!tripLoading && members.length === 0));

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

      <form onSubmit={handleSubmit(submit)} noValidate>
        <div className={`ae-layout ${styles.aeLayout}`}>
          {/* LEFT — the survey column */}
          <div className="ae-main">
            {/* A — category + date + total */}
            <StepCard
              step="A"
              question="Что за расход?"
              hint={
                // The tiles ARE the trip's fetched categories now, so there is a real (brief) window
                // with none to show — say so rather than rendering a bare empty grid. The "none at
                // all" case is not reachable through the API (a trip's last category cannot be
                // removed), but a blank step with no explanation would be the worst way to find out.
                categories.length > 0
                  ? "Категория задаёт, какие шаги появятся ниже."
                  : categoriesQuery.isSuccess
                    ? "В поездке нет ни одной категории — добавьте её в настройках."
                    : "Загружаем категории поездки…"
              }
              done={categoryChosen}
            >
              <CategoryGrid
                categories={categories}
                value={state.categoryId}
                onChange={onCategory}
                manageHref={`/trips/${tripId}/settings`}
              />
              {/* UX-08 — the bill's name. Optional and uncontrolled by RHF (there is nothing to
                  validate): without it every history row read «Еда · 2026-08-20 · €120.00», so
                  after a week nobody could find "that dinner at the taverna" or tell two
                  identical-looking rows apart. Placed directly under the category, because that is
                  where the user is already thinking about what this bill WAS. */}
              <Field htmlFor="f-title" label="Название (необязательно)">
                <Input
                  id="f-title"
                  type="text"
                  autoComplete="off"
                  maxLength={120}
                  placeholder="напр. Таверна у порта"
                  value={state.title}
                  onChange={(e) => dispatch({ type: "setTitle", title: e.target.value })}
                />
              </Field>
              <div className="two-col" style={{ marginTop: "var(--sp-4)" }}>
                <Field htmlFor="f-date" label="Дата" error={errors.date?.message}>
                  <input
                    id="f-date"
                    type="date"
                    className={`input${errors.date ? " input-error" : ""}`}
                    aria-invalid={errors.date != null || undefined}
                    {...register("date")}
                  />
                </Field>
                {/* Ф6 — «Цена брони» exactly while the deposit is smaller than the price: the
                    field stops meaning "what this bill cost" and starts meaning "what this thing
                    costs", and the label is the only thing that says so. */}
                <Field
                  htmlFor="f-total"
                  label={sumIsBookingPrice ? "Цена брони" : "Сумма по чеку"}
                  error={errors.total?.message}
                >
                  <Input
                    id="f-total"
                    type="text"
                    inputMode="decimal"
                    money
                    placeholder="0.00"
                    invalid={errors.total != null}
                    {...register("total")}
                  />
                </Field>
              </div>
              <div className="step-hint">
                {currency || "EUR"} · {sumIsBookingPrice ? "цена брони целиком" : "итого по счёту"}
              </div>
            </StepCard>

            {/* B — participants (all pre-selected; toggle off to exclude) */}
            <StepCard
              step="B"
              question="Кто участвует?"
              hint="Все включены. Снимите того, кого расход не касается — он платит €0."
              done={included.length > 0}
            >
              <div className="chip-wrap" role="group" aria-label="Участники">
                {members.map((m) => {
                  const on = state.included[m.id];
                  return (
                    <button
                      key={m.id}
                      type="button"
                      className={`chip ${on ? "is-on" : "is-off"}`}
                      role="switch"
                      aria-checked={on}
                      onClick={() => dispatch({ type: "toggleIncluded", memberId: m.id })}
                    >
                      {/* Ф1 §3 — the same duet the person wears everywhere else. The chip predates
                          the Avatar primitive and hand-rolled the span; it now goes through the
                          primitive so the colour cannot drift from the balances screen. */}
                      <Avatar
                        size="sm"
                        payer={m.isPayerNode}
                        personId={m.id}
                        aria-hidden="true"
                      >
                        {m.name.slice(0, 2)}
                      </Avatar>
                      <span className="nm">{m.name}</span>
                      {on ? (
                        <svg
                          className="check"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth={1.75}
                          width={16}
                          height={16}
                          aria-hidden="true"
                        >
                          <path d="M5 12l4 4L19 7" />
                        </svg>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </StepCard>

            {/* Ф6 — the booking block. Placed after «Кто участвует» and before «Кто платил»,
                matching Э1/Ж1: you decide who is in, then how it is being paid for. Hidden
                entirely for a category that does not take bookings — there is no disabled state,
                the question simply is not asked (the same rule the alcohol branch follows). */}
            {isBookingCategory ? (
              <StepCard
                // NOT "G": `safeScrollToStep` resolves `[data-step=…]` with querySelector, which
                // takes the FIRST match — sharing the payer step's id would send a payer error to
                // the booking block instead. "P" is outside the A–H survey alphabet on purpose;
                // this section is not one of the survey's numbered steps.
                step="P"
                question={isStayCategory ? "Жильё и предоплата" : "Бронь и предоплата"}
                hint="В балансы попадёт только то, что уже внесено."
                done={bookingActive}
              >
                <BookingSection
                  draft={booking}
                  onChange={patchBooking}
                  members={members}
                  isStay={isStayCategory}
                  hints={bookingHints}
                  paidLocked={recordedTotal ?? undefined}
                  currency={currency || "EUR"}
                  minorUnits={minorUnits}
                  errors={bookingErrors}
                />
              </StepCard>
            ) : null}

            {/* C — кто ел (only where a drinker/eater split is possible; hidden branch truly absent) */}
            {state.categorySupportsAlcohol ? (
              <StepCard
                step="C"
                question="Кто ел?"
                hint="По умолчанию ели все участники."
                done
              >
                <PersonSwitchList
                  members={members}
                  included={state.included}
                  values={state.ate}
                  onToggle={(id) => dispatch({ type: "toggleAte", memberId: id })}
                />
              </StepCard>
            ) : null}

            {/* D — alcohol gate (only for a category that supports alcohol) */}
            {state.categorySupportsAlcohol ? (
              <StepCard
                step="D"
                question="Алкоголь в счёте?"
                hint="Делится отдельно — только между пившими."
              >
              <div className="gate">
                <div>
                  <div className="gate-q">Есть алкоголь?</div>
                  <div className="step-hint">Делим его только между теми, кто пил.</div>
                </div>
                <div className="segmented" role="group" aria-label="Алкоголь в счёте">
                  <button
                    type="button"
                    className={state.alcohol ? undefined : "active"}
                    aria-pressed={!state.alcohol}
                    onClick={() => dispatch({ type: "setAlcohol", on: false })}
                  >
                    Нет
                  </button>
                  <button
                    type="button"
                    className={state.alcohol ? "active" : undefined}
                    aria-pressed={state.alcohol}
                    onClick={() => dispatch({ type: "setAlcohol", on: true })}
                  >
                    Да
                  </button>
                </div>
              </div>
              </StepCard>
            ) : null}

            {/* E — кто пил (alcohol only; the category supports it + gate on) */}
            {state.categorySupportsAlcohol && state.alcohol ? (
              <StepCard
                step="E"
                question="Кто пил?"
                hint="Независимо от того, кто ел — отдельный слой."
                done
              >
                <PersonSwitchList
                  members={members}
                  included={state.included}
                  values={state.drank}
                  onToggle={(id) => dispatch({ type: "toggleDrank", memberId: id })}
                />
              </StepCard>
            ) : null}

            {/* F — alcohol lines + trust anchor (alcohol only; the category supports it + gate on) */}
            {state.categorySupportsAlcohol && state.alcohol ? (
              <StepCard
                step="F"
                question="Алкогольные позиции"
                hint="По объёму (цена × литры) или поштучно (цена × количество)."
                done
              >
                <AlcoholLineList
                  lines={state.alcoholLines}
                  onMode={(id, mode) => dispatch({ type: "setAlcoholLineMode", id, mode })}
                  onUnitPrice={(id, value) =>
                    dispatch({ type: "setAlcoholLineField", id, field: "unitPrice", value })
                  }
                  onQty={(id, value) => dispatch({ type: "setAlcoholLineField", id, field: "qty", value })}
                  onRemove={(id) => dispatch({ type: "removeAlcoholLine", id })}
                  onAdd={() => dispatch({ type: "addAlcoholLine" })}
                />
                <div style={{ marginTop: "var(--sp-3)" }}>
                  <TrustAnchor />
                </div>
              </StepCard>
            ) : null}

            {/* G — кто платил + live tally + payer field-error.
                Ф6: hidden while a prepayment is on — «Кто внёс» in the booking block above IS this
                question then, and there is exactly one payment to record. */}
            <StepCard
              step="G"
              question="Кто платил?"
              hint="По умолчанию — один плательщик на весь счёт. Можно разбить."
              done={tally.status === "exact"}
              hidden={payerStepHidden}
            >
              <PayerRowList
                payers={state.payers}
                options={included}
                invalid={payerErr != null && tally.status !== "exact"}
                onMember={(index, memberId) => dispatch({ type: "setPayerMember", index, memberId })}
                onAmount={(index, amount) => dispatch({ type: "setPayerAmount", index, amount })}
                onRemove={(index) => dispatch({ type: "removePayer", index })}
                onAdd={() => dispatch({ type: "addPayer" })}
              />
              <LiveTally
                tally={tally}
                paidText={fmt(tally.paidMinor)}
                totalText={fmt(tally.totalMinor)}
                remainingText={fmt(Math.abs(tally.remainingMinor))}
              />
              {payerErr != null ? (
                <span className="field-error" role="alert" style={{ marginTop: "var(--sp-2)" }}>
                  {payerErr}
                </span>
              ) : null}
            </StepCard>

            {conflict ? (
              <Banner kind="error" title="Похоже, расход уже сохранён" className={styles.banner}>
                Этот расход мог быть записан в прошлой попытке. Обновите балансы — если он там есть,
                повторять не нужно.
              </Banner>
            ) : null}
            {bannerError != null ? (
              <Banner kind="error" title="Не удалось сохранить расход" className={styles.banner}>
                {bannerError}
              </Banner>
            ) : null}
          </div>

          {/* RIGHT — sticky summary rail + the real submit (desktop) */}
          <aside className="ae-rail" aria-label="Сводка расхода">
            <div className="card card-pad">
              <div className="t-kicker" style={{ marginBottom: "var(--sp-3)" }}>
                Сводка
              </div>
              <div className="sum-row">
                <span>Категория</span>
                <b>{selectedCategory?.name ?? "—"}</b>
              </div>
              <div className="sum-row">
                <span>Участников</span>
                <b>
                  {included.length} из {members.length}
                </b>
              </div>
              <hr className="divider" style={{ margin: "var(--sp-3) 0" }} />
              <div className="sum-row total">
                {/* Ф6 — the rail names what the number IS. Calling the price «Итого по чеку»
                    while only a deposit is being recorded is the exact confusion this phase
                    removes. */}
                <span>{sumIsBookingPrice ? "Цена брони" : "Итого по чеку"}</span>
                <b>{fmt(tally.totalMinor)}</b>
              </div>
              {sumIsBookingPrice ? (
                <div className="sum-row">
                  <span>Внесено сейчас</span>
                  <b>{fmt(bookingHints.paidMinor)}</b>
                </div>
              ) : null}
            </div>
            <Button
              type="submit"
              variant="primary"
              block
              size="lg"
              disabled={saving || !categoryChosen}
            >
              {submitLabel(isEdit, saving, sumIsBookingPrice ? fmt(bookingHints.paidMinor) : null)}
            </Button>
            <p className="hint" style={{ textAlign: "center", marginTop: "var(--sp-1)" }}>
              {sumIsBookingPrice
                ? bookingCtaSubtext(bookingHints, included.length, currency || "EUR", minorUnits)
                : "Клиент не считает деньги — суммы подтверждает сервер"}
            </p>
          </aside>
        </div>

        {/* H — sticky submit bar (mobile) */}
        <div className="submit-bar">
          <Button
            type="submit"
            variant="primary"
            block
            disabled={saving || !categoryChosen}
          >
            {submitLabel(isEdit, saving, sumIsBookingPrice ? fmt(bookingHints.paidMinor) : null)}
          </Button>
        </div>
      </form>

      {showToast ? (
        <div className={styles.toastHost}>
          <div className="toast" role="status">
            {isEdit ? EDIT_SUCCESS_TOAST : SUCCESS_TOAST}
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
          // Also clear the MUTATION, not just the draft: `editSheetError` reads
          // `editMutation.isError`, which survives the close, so reopening showed the previous
          // attempt's failure over a form the user had not submitted yet.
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

/**
 * The submit button's label — the same control, named for what it will actually do.
 *
 * Ф6 adds the booking wording: «Записать бронь · внесено €50.00». It is not decoration — the
 * button is the last place to say that the €240 in the field above is NOT what is about to be
 * recorded, and the amount beside it is the one that is.
 */
function submitLabel(isEdit: boolean, saving: boolean, bookingPaid?: string | null): string {
  if (saving) return "Сохраняю…";
  if (isEdit) return "Сохранить изменения";
  if (bookingPaid) return `Записать бронь · внесено ${bookingPaid}`;
  return "Добавить расход";
}

/** `/trips/:tripId/expenses/new` — the create mode (EXP-02). */
export function AddExpensePage() {
  return <ExpenseSurveyPage />;
}

/**
 * `/trips/:tripId/expenses/:expenseId/edit` — the edit mode (UX-04).
 *
 * A non-numeric `:expenseId` yields NaN, which would disable the detail query and leave the screen
 * on its loading state forever; bounce it to the trip list instead, matching the sibling guards on
 * ExpenseDetailPage and the trip layout.
 */
export function EditExpensePage() {
  const { tripId, expenseId } = useParams<{ tripId: string; expenseId: string }>();
  const navigate = useNavigate();
  const id = Number(expenseId);
  useEffect(() => {
    if (!Number.isFinite(id)) navigate(`/trips/${tripId}/history`, { replace: true });
  }, [id, tripId, navigate]);
  if (!Number.isFinite(id)) return null;
  return <ExpenseSurveyPage expenseId={id} />;
}

/** A human message for a domain code with no server `detail`. */
function stepMessageFor(code: string): string {
  switch (code) {
    case "AMBIGUOUS_MULTI_PAYER_NETTING":
      return "Несколько должников и несколько получателей — упростите, кто кому платит, и повторите.";
    case "PAYMENTS_SUM_MISMATCH":
      return "Сумма плательщиков не сходится с итогом. Поправьте суммы — введённое сохранено.";
    case "PAYMENT_AMOUNT_NOT_POSITIVE":
      return "У каждого плательщика сумма должна быть больше нуля.";
    case "ALCOHOL_REQUIRES_DRINKER":
      return "В счёте есть алкоголь — отметьте хотя бы одного, кто пил.";
    case "ALCOHOL_EXCEEDS_TOTAL":
      return "Алкоголь не может быть дороже всего счёта.";
    case "FOOD_REQUIRES_EATER":
      return "Отметьте хотя бы одного, кто ел.";
    case "NO_PARTICIPANTS":
      return "Выберите хотя бы одного участника.";
    case "NEGATIVE_TOTAL":
      return "Сумма по чеку не может быть отрицательной.";
    default:
      return "Поправьте этот шаг и повторите.";
  }
}

/** Map a DRF serializer field name onto its survey step (best-effort). */
function fieldToStep(field: string): ErrorStep | undefined {
  switch (field) {
    case "total":
      return "A";
    case "participations":
      return "B";
    case "alcohol":
      return "F";
    case "payments":
      return "G";
    default:
      return undefined;
  }
}

export default AddExpensePage;
