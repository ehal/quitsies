// AddExpensePage.tsx — the HERO screen: the guided A→H expense-entry survey (route
// /trips/:tripId/expenses/new, EXP-02). One job: capture ONE shared expense as a branching survey
// and submit it in a SINGLE POST /api/expenses/. The server computes the split (food/alcohol
// components, per-person shares, per-payer roll-up, reconciliation) and returns it — the client
// NEVER derives money. The one exception is the LiveTally echo (the user's own typed payer amounts
// vs the typed total), the single permitted client arithmetic (CLAUDE.md §5).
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

import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";

import { createExpense } from "../../api/expenses";
import { listCategories, selectableCategories } from "../../api/trips";
import { queryKeys } from "../../api/queryKeys";
import type { CategoryT } from "../../api/dto";
import { domainCodeToStep, toUiError } from "../../lib/errors";
import type { SurveyStep as ErrorStep } from "../../lib/errors";
import { newIdempotencyKey } from "../../lib/idempotency";
import { formatParts } from "../../lib/money";
import { useActiveTrip } from "../../app/ActiveTripProvider";
import { useSession } from "../../app/SessionProvider";
import { AppShell, Banner, Button, Field, Input } from "../../components";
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
  stepNumber,
  surveyReducer,
} from "./surveyReducer";
import type { SurveyMember } from "./surveyReducer";
import { computeTally } from "./tally";
import { toPayload } from "./toPayload";
import { addExpenseSchema, isValidMoney } from "./addExpenseSchema";
import type { AddExpenseFormValues } from "./addExpenseSchema";
import styles from "./AddExpensePage.module.css";

const SUCCESS_TOAST = "Расход добавлен";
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

export function AddExpensePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { tripId, trip, persons, currency, minorUnits } = useActiveTrip();
  const { user } = useSession();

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
    seededRef.current = true;
    dispatch({ type: "reseed", members, date: today(), viewerMemberId });
  }, [members, viewerMemberId]);

  // Select the first category as soon as the list arrives, so the common case stays one tap
  // shorter. Runs once (a ref, not a `categoryId === 0` test) so a refetch mid-entry can never
  // silently undo the user's choice.
  const categorySeededRef = useRef(false);
  useEffect(() => {
    if (categorySeededRef.current || categories.length === 0) return;
    categorySeededRef.current = true;
    const first = categories[0];
    dispatch({
      type: "setCategory",
      categoryId: first.id,
      supportsAlcohol: first.supports_alcohol,
    });
  }, [categories]);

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
    formState: { errors },
  } = useForm<AddExpenseFormValues>({
    resolver: zodResolver(addExpenseSchema),
    defaultValues: { date: state.date, total: "" },
  });

  // A STABLE Idempotency-Key per submit ATTEMPT. Minted once on first submit, reused across retries
  // (network blip / 5xx) so the server replays (200) instead of duplicating; reset after success.
  const idempotencyKeyRef = useRef<string | null>(null);

  // Per-step inline error text (keyed by the error SurveyStep) + a retry/conflict banner.
  const [stepError, setStepError] = useState<{ step: ErrorStep; message: string } | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [showToast, setShowToast] = useState(false);

  const included = includedMembers(state);
  // FEAT-1: the bill total is owned by RHF (register("total")), NOT the survey reducer, so the live
  // tally must read the RHF value — `state.total` is never written during entry and stays "", which
  // pinned the LiveTally / «Итого по чеку» echo at €0.00 and made it read "over" the moment any payer
  // amount was typed. Submit already recomputes from `values.total`, so only the live echo was wrong.
  const totalValue = watch("total");
  const tally = computeTally(totalValue ?? "", state.payers, minorUnits);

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
    onError: (e) => {
      const ui = toUiError(e);
      if (ui.kind === "domain") {
        // A domain rejection → route focus back to its survey step. AMBIGUOUS_MULTI_PAYER_NETTING
        // maps to step G (payer) — RECOVERABLE, we NEVER auto-decompose the split (rejected v2
        // anti-feature; the server is the arbiter).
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
      // → retryable banner; the typed input is preserved and the SAME key is reused on retry.
      setBannerError("Сервер не ответил. Введённое сохранено — попробуйте ещё раз.");
    },
  });

  function clearErrors() {
    setStepError(null);
    setBannerError(null);
    setConflict(false);
  }

  function submit(values: AddExpenseFormValues) {
    clearErrors();

    // Never submit without a real, chosen category (WR-04's successor). On a cold deep-link the
    // list is still in flight and nothing is selected; the button is already disabled, so this is
    // the belt-and-braces half — it guarantees `category: 0` can never reach the server.
    if (!categoryChosen) {
      setBannerError("Выберите категорию — список поездки ещё загружается.");
      return;
    }

    // Re-validate the tally (the single client check). If the payers don't sum to the total exactly,
    // reveal the payer field-error and scroll to step G — submit NOTHING, preserve all input.
    const liveTally = computeTally(values.total, state.payers, minorUnits);
    if (liveTally.status !== "exact") {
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
    if (state.payers.some((p) => !isValidMoney(p.amount, minorUnits))) {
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

    // Mint the stable per-attempt idempotency key ONCE (reused across retries of this attempt).
    if (idempotencyKeyRef.current === null) {
      idempotencyKeyRef.current = newIdempotencyKey();
    }

    // Build the real composite body. The RHF values (date/total) are authoritative for those fields;
    // the reducer owns the category, participations, alcohol and payments. `state.categoryId` is a
    // real fetched id by construction (see `categoryChosen`), so there is nothing to re-resolve.
    const body = toPayload({ ...state, date: values.date, total: values.total }, tripId);
    mutation.mutate(body);
  }

  // One action carries both halves — the id that goes into the payload and the alcohol flag that
  // reveals steps C–F — so they can never disagree about which category is selected.
  function onCategory(category: CategoryT) {
    dispatch({
      type: "setCategory",
      categoryId: category.id,
      supportsAlcohol: category.supports_alcohol,
    });
  }

  const sNum = (step: string) => stepNumber(state, step as never);
  const payerErr = stepError?.step === "G" ? stepError.message : null;

  return (
    <AppShell
      variant="form-back"
      active="add"
      title="Новый расход"
      subtitle="Запишите расход — доли и кто-кому-должен посчитает сервер"
      tripName={trip?.name}
      currency={currency || "EUR"}
      hrefFor={tripHrefFor(tripId)}
      onBack={() => navigate(-1)}
      onCancel={() => navigate(`/trips/${tripId}/balances`)}
    >
      <form onSubmit={handleSubmit(submit)} noValidate>
        <div className={`ae-layout ${styles.aeLayout}`}>
          {/* LEFT — the survey column */}
          <div className="ae-main">
            {/* A — category + date + total */}
            <StepCard
              step="A"
              stepNumber={sNum("A")}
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
                <Field htmlFor="f-total" label="Сумма по чеку" error={errors.total?.message}>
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
              <div className="step-hint">{currency || "EUR"} · итого по счёту</div>
            </StepCard>

            {/* B — participants (all pre-selected; toggle off to exclude) */}
            <StepCard
              step="B"
              stepNumber={sNum("B")}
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
                      <span className={`avatar${m.isPayerNode ? " payer" : ""}`} aria-hidden="true">
                        {m.name.slice(0, 2)}
                      </span>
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

            {/* C — кто ел (only where a drinker/eater split is possible; hidden branch truly absent) */}
            {state.categorySupportsAlcohol ? (
              <StepCard
                step="C"
                stepNumber={sNum("C")}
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
                stepNumber={sNum("D")}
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
                stepNumber={sNum("E")}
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
                stepNumber={sNum("F")}
                question="Алкогольные позиции"
                hint="По объёму (цена × литры) или поштучно (цена × количество)."
                done
              >
                <AlcoholLineList
                  lines={state.alcoholLines}
                  onName={(id, value) => dispatch({ type: "setAlcoholLineField", id, field: "name", value })}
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

            {/* G — кто платил + live tally + payer field-error */}
            <StepCard
              step="G"
              stepNumber={sNum("G")}
              question="Кто платил?"
              hint="По умолчанию — один плательщик на весь счёт. Можно разбить."
              done={tally.status === "exact"}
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
                <span>Итого по чеку</span>
                <b>{fmt(tally.totalMinor)}</b>
              </div>
            </div>
            <Button
              type="submit"
              variant="primary"
              block
              size="lg"
              disabled={mutation.isPending || !categoryChosen}
            >
              {mutation.isPending ? "Сохраняю…" : "Добавить расход"}
            </Button>
            <p className="hint" style={{ textAlign: "center", marginTop: "var(--sp-1)" }}>
              Клиент не считает деньги — суммы подтверждает сервер
            </p>
          </aside>
        </div>

        {/* H — sticky submit bar (mobile) */}
        <div className="submit-bar">
          <Button
            type="submit"
            variant="primary"
            block
            disabled={mutation.isPending || !categoryChosen}
          >
            {mutation.isPending ? "Сохраняю…" : "Добавить расход"}
          </Button>
        </div>
      </form>

      {showToast ? (
        <div className={styles.toastHost}>
          <div className="toast" role="status">
            {SUCCESS_TOAST}
          </div>
        </div>
      ) : null}
    </AppShell>
  );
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
