// CreateTripPage.tsx — the guided trip-setup screen (route /trips/new). Collects a trip name,
// currency, and participants-with-payer-overlay, then submits POST /api/trips/setup/ (managed
// persons + settled_by_index overlay) and navigates to the new trip on success. This is the ONLY
// place the payer overlay is authored in v1.
//
// Architecture (two cooperating state owners):
//   - react-hook-form + zod (createTripSchema) owns the validated STATIC fields {name, currency}
//     — non-blank name, allowlisted currency, mirroring the server (a 400 maps field errors back).
//   - useReducer(createTripReducer) owns the PARTICIPANTS + settled_by_index overlay (presentation
//     state with index hygiene). The live <PayerPreview> is a STRUCTURAL grouping of the draft
//     (payerGrouping) — names only, NO money (create-trip.md "No money on this screen").
//
// Submit: build the payload from the RHF {name,currency} + the reducer participants (toPayload owns
// the participant mapping + the settled_by_index omission for self-settling rows), call setupTrip,
// then on success invalidate ['trips'], fire the «Поездка создана» Toast, and navigate to
// /trips/:newId (→ balances). On a 400 → field errors; on 5xx → a retryable Banner with the draft
// KEPT in memory. No account/link field is sent — only managed persons (CR-03; the registered-user
// invitation clause is deferred, MEMBER-02). Never scrollIntoView (focus new rows via a ref).

import { useReducer, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";

import { setupTrip } from "../../api/trips";
import { queryKeys } from "../../api/queryKeys";
import { toUiError } from "../../lib/errors";
import { pluralRu } from "../../lib/plural";
import {
  AppShell,
  Banner,
  Button,
  Field,
  Input,
  Select,
  Toast,
} from "../../components";
import {
  createTripReducer,
  initialCreateTripState,
  payerGrouping,
  toPayloadNamed,
} from "./createTripReducer";
import {
  ALLOWED_CURRENCIES,
  CURRENCY_LABELS,
  createTripSchema,
} from "./createTripSchema";
import type { CreateTripFormValues, CurrencyCode } from "./createTripSchema";
import styles from "./CreateTripPage.module.css";

const TRIPS_ROUTE = "/trips";
const SUCCESS_TOAST = "Поездка создана";
const NETWORK_ERROR_TITLE = "Не удалось создать поездку";
/** Brief delay so the «Поездка создана» toast is visible before the route changes. */
const TOAST_BEFORE_NAV_MS = 700;

/** The currency symbol for the glyph chip — data-driven via Intl (no hardcoded symbol table). */
function currencySymbol(currency: string): string {
  try {
    const parts = new Intl.NumberFormat("ru-RU", { style: "currency", currency }).formatToParts(0);
    return parts.find((p) => p.type === "currency")?.value ?? currency;
  } catch {
    return currency;
  }
}

export function CreateTripPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  // Static fields (validated) ⟂ participants (reducer). The reducer's name/currency are unused at
  // submit — RHF is the authoritative source for those — but it seeds two blank participant rows.
  const [draft, dispatch] = useReducer(createTripReducer, undefined, initialCreateTripState);

  const {
    register,
    handleSubmit,
    watch,
    setError,
    formState: { errors },
  } = useForm<CreateTripFormValues>({
    resolver: zodResolver(createTripSchema),
    defaultValues: { name: "", currency: "EUR" },
  });

  const currency = (watch("currency") ?? "EUR") as CurrencyCode;

  // A flash error for the "no named participant" case (not an RHF field).
  const [participantsError, setParticipantsError] = useState<string | null>(null);
  // A retryable network/5xx banner (the draft stays in memory underneath it).
  const [networkError, setNetworkError] = useState(false);
  const [showToast, setShowToast] = useState(false);

  // Focus the newest participant's name input via ref (NEVER scrollIntoView).
  const lastNameInputRef = useRef<HTMLInputElement | null>(null);

  const mutation = useMutation({
    mutationFn: setupTrip,
    onSuccess: async (result) => {
      // Cache the setup-returned categories so the add-expense form can resolve the REAL slug→id
      // map for this just-created trip (WR-01) — there is no GET categories endpoint in v1.
      queryClient.setQueryData(queryKeys.tripCategories(result.trip.id), result.categories);
      await queryClient.invalidateQueries({ queryKey: queryKeys.trips() });
      // Show «Поездка создана», THEN navigate on the next tick so the success toast is briefly
      // visible on this screen before the route changes (navigating synchronously would unmount
      // the toast host immediately). The route table redirects /trips/:id → …/balances.
      setShowToast(true);
      window.setTimeout(() => navigate(`/trips/${result.trip.id}`), TOAST_BEFORE_NAV_MS);
    },
    onError: (e) => {
      const ui = toUiError(e);
      if (ui.kind === "fields") {
        // Map server field errors back onto the form. FE-CREATE-TRIP-1: a many=True nested field
        // (participants) returns an ARRAY OF OBJECTS, so only render when the value is a flat
        // string[]; otherwise fall back to a generic translated message — NEVER String(obj), which
        // produced the literal "[object Object]" that leaked raw server shape to the UI.
        for (const [key, msgs] of Object.entries(ui.fields)) {
          const flat =
            Array.isArray(msgs) && msgs.every((m) => typeof m === "string")
              ? msgs.join(" ")
              : null;
          if (key === "name" || key === "currency") {
            setError(key, { message: flat ?? "Проверьте это поле" });
          } else if (key === "participants") {
            setParticipantsError(flat ?? "Проверьте имена участников");
          }
        }
        return;
      }
      // 5xx / network → retryable; the draft is preserved (we do not reset anything).
      setNetworkError(true);
    },
  });

  function submit(values: CreateTripFormValues) {
    // FE-CREATE-TRIP-3: close the rapid-double-click window (the «Повторить» path, and async
    // validation latency on the primary button) — never fire a second non-idempotent setup.
    if (mutation.isPending) return;
    setParticipantsError(null);
    setNetworkError(false);

    // Mirror the server's participants rule: at least one NAMED participant.
    const named = draft.participants.filter((p) => p.display_name.trim().length > 0);
    if (named.length === 0) {
      setParticipantsError("Добавьте хотя бы одного человека");
      return;
    }

    // FE-CREATE-TRIP-1: build from toPayloadNamed, which DROPS blank-name rows and re-indexes the
    // overlay — so the seeded/extra blank rows never reach the server as display_name:"" (which 400s
    // and rendered as "[object Object]"). The named-count guard above still catches an all-blank draft.
    const participants = toPayloadNamed(draft).participants;
    mutation.mutate({ name: values.name.trim(), currency: values.currency, participants });
  }

  /** Clear the participants flash when the user edits a row, so a stale error does not linger. */
  function clearParticipantsError() {
    if (participantsError !== null) setParticipantsError(null);
  }

  function addPerson() {
    dispatch({ type: "addParticipant" });
    // Focus the freshly-added row's name input after it renders (ref set on the last row).
    window.requestAnimationFrame(() => lastNameInputRef.current?.focus());
  }

  const groups = payerGrouping(draft);
  const payerCount = groups.length;

  return (
    <AppShell
      variant="form-back"
      active="trips"
      title="Новая поездка"
      subtitle="Название, валюта и кто едет — справа сразу видно, как сложатся плательщики"
      onBack={() => navigate(TRIPS_ROUTE)}
      onCancel={() => navigate(TRIPS_ROUTE)}
    >
      {networkError ? (
        <div className="page-narrow">
          <Banner kind="error" title={NETWORK_ERROR_TITLE}>
            Сервер не ответил. Черновик сохранён — проверьте связь и попробуйте ещё раз.
          </Banner>
          <div className="cluster" style={{ marginTop: "var(--sp-6)", gap: "var(--sp-3)" }}>
            <Button variant="primary" disabled={mutation.isPending} onClick={handleSubmit(submit)}>
              Повторить
            </Button>
            <Button as="a" variant="secondary" href={TRIPS_ROUTE}>
              К списку поездок
            </Button>
          </div>
        </div>
      ) : null}

      <form onSubmit={handleSubmit(submit)} noValidate>
        <div className="dash-2col aside">
          {/* LEFT: the guided form */}
          <div>
            {/* STEP 01 — name */}
            <section className={styles.stepSec}>
              <div className={styles.stepHead}>
                <span className={styles.idx}>01</span>
                <h2>Как называется поездка?</h2>
              </div>
              <p className={styles.stepNote}>Можно поменять позже в настройках.</p>

              <Field htmlFor="trip-name" label="Название" error={errors.name?.message}>
                <Input
                  id="trip-name"
                  type="text"
                  autoComplete="off"
                  placeholder="Например, Греция весной"
                  invalid={errors.name != null}
                  {...register("name")}
                />
              </Field>
            </section>

            {/* STEP 02 — currency */}
            <section className={styles.stepSec}>
              <div className={styles.stepHead}>
                <span className={styles.idx}>02</span>
                <h2>Основная валюта</h2>
              </div>
              <p className={styles.stepNote}>В ней считаются все балансы и итоги поездки.</p>

              <div className={styles.curRow}>
                <span className={styles.curGlyph} aria-hidden="true">
                  {currencySymbol(currency)}
                </span>
                <Select
                  aria-label="Валюта поездки"
                  invalid={errors.currency != null}
                  {...register("currency")}
                >
                  {ALLOWED_CURRENCIES.map((code) => (
                    <option key={code} value={code}>
                      {CURRENCY_LABELS[code]}
                    </option>
                  ))}
                </Select>
              </div>
            </section>

            {/* STEP 03 — people (the heart) */}
            <section className={styles.stepSec}>
              <div className={styles.stepHead}>
                <span className={styles.idx}>03</span>
                <h2>Кто едет</h2>
              </div>
              <p className={styles.stepNote}>
                У каждого свой кошелёк. Если кто-то платит за другого — выберите его в «оплата
                через», и человек встанет под своим плательщиком справа.
              </p>

              <Banner kind="info" role="note">
                Перенастройка плательщиков позже повлияет только на будущие расходы — уже
                записанное не пересчитается.
              </Banner>

              <div className={styles.people} style={{ marginTop: "var(--sp-4)" }}>
                {draft.participants.map((p, index) => (
                  <PersonRow
                    key={p.tempId}
                    index={index}
                    name={p.display_name}
                    settledByIndex={p.settledByIndex}
                    participants={draft.participants}
                    isLast={index === draft.participants.length - 1}
                    nameRef={index === draft.participants.length - 1 ? lastNameInputRef : undefined}
                    onName={(name) => {
                      clearParticipantsError();
                      dispatch({ type: "setParticipantName", index, name });
                    }}
                    onPayer={(settledByIndex) => {
                      clearParticipantsError();
                      dispatch({ type: "setParticipantPayer", index, settledByIndex });
                    }}
                    onRemove={() => {
                      clearParticipantsError();
                      dispatch({ type: "removeParticipant", index });
                    }}
                  />
                ))}
              </div>

              {participantsError != null ? (
                <span className="field-error" role="alert" style={{ marginTop: "var(--sp-2)" }}>
                  {participantsError}
                </span>
              ) : null}

              {/* The «без аккаунта» suffix is a note ABOUT the button, not part of its name: with
                  no separator between them a screen reader announced «Добавить человекабез
                  аккаунта» as one word. An explicit aria-label fixes the name; aria-hidden keeps
                  the suffix out of the name computation so the two can never fuse again (fix 8).
                  The suffix stays fully visible — it is only removed from the ACCESSIBLE name, and
                  it carries no information the button's own label does not. */}
              <button
                type="button"
                className={styles.addRow}
                onClick={addPerson}
                aria-label="Добавить человека"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
                  <path d="M12 5v14M5 12h14" />
                </svg>
                Добавить человека
                <span className={styles.sub} aria-hidden="true">
                  без аккаунта
                </span>
              </button>
            </section>

            {/* create footer */}
            <div className={styles.ctFooter}>
              <p className={styles.summary}>
                <b>{draft.participants.length}</b>{" "}
                {pluralRu(draft.participants.length, "участник", "участника", "участников")} ·{" "}
                <b>{payerCount}</b>{" "}
                {pluralRu(payerCount, "плательщик", "плательщика", "плательщиков")} · <b>{currency}</b>
              </p>
              <Button type="submit" variant="primary" block disabled={mutation.isPending}>
                {mutation.isPending ? "Создаём…" : "Создать поездку"}
              </Button>
            </div>
          </div>

          {/* RIGHT: live structural payer-grouping preview (no money) */}
          <div className={styles.previewCol}>
            <PayerPreview groups={groups} participantCount={draft.participants.length} />
          </div>
        </div>
      </form>

      {showToast ? (
        <div className={styles.toastHost}>
          <Toast onDismiss={() => setShowToast(false)}>{SUCCESS_TOAST}</Toast>
        </div>
      ) : null}
    </AppShell>
  );
}

// --------------------------------------------------------------------------- //
// PersonRow — avatar + inline name input + "оплата через" payer select + remove. The payer select
// drives settledByIndex; its options are "сам платит" (null) + every OTHER self-paying participant.
// --------------------------------------------------------------------------- //
function PersonRow({
  index,
  name,
  settledByIndex,
  participants,
  isLast,
  nameRef,
  onName,
  onPayer,
  onRemove,
}: {
  index: number;
  name: string;
  settledByIndex: number | null;
  participants: { tempId: string; display_name: string; settledByIndex: number | null }[];
  isLast: boolean;
  nameRef?: React.Ref<HTMLInputElement>;
  onName: (name: string) => void;
  onPayer: (settledByIndex: number | null) => void;
  onRemove: () => void;
}) {
  void isLast;
  const isPayer = settledByIndex === null;
  const initials = (name.trim() || "?").slice(0, 2);

  // The other self-payers (by index) this participant may roll up to.
  const payerOptions = participants
    .map((p, i) => ({ i, p }))
    .filter(({ i, p }) => i !== index && p.settledByIndex === null);

  return (
    <div className={styles.prow}>
      <span className={`avatar${isPayer ? " payer" : ""}`} aria-hidden="true">
        {initials}
      </span>
      <input
        ref={nameRef}
        className={styles.pname}
        type="text"
        value={name}
        placeholder="Имя"
        aria-label="Имя участника"
        onChange={(e) => onName(e.target.value)}
      />
      <div className={styles.settledWrap}>
        <span className={styles.lab}>оплата через</span>
        <Select
          className={styles.settled}
          aria-label="Оплата через — за кого считается этот человек"
          value={settledByIndex === null ? "self" : String(settledByIndex)}
          onChange={(e) => {
            const v = e.target.value;
            onPayer(v === "self" ? null : Number(v));
          }}
        >
          <option value="self">сам платит</option>
          {payerOptions.map(({ i, p }) => (
            <option key={p.tempId} value={String(i)}>
              → {p.display_name.trim() || "—"}
            </option>
          ))}
        </Select>
        <button
          type="button"
          className={styles.rm}
          aria-label="Убрать участника"
          onClick={onRemove}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true">
            <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" />
          </svg>
        </button>
      </div>
    </div>
  );
}

// --------------------------------------------------------------------------- //
// PayerPreview — read-only STRUCTURAL grouping mirror (payer node + nested dependents). NO money.   //
// --------------------------------------------------------------------------- //
function PayerPreview({
  groups,
  participantCount,
}: {
  groups: ReturnType<typeof payerGrouping>;
  participantCount: number;
}) {
  return (
    <div className="card">
      <div className={styles.previewHead}>
        <div className={styles.pvTitle}>Как сложатся плательщики</div>
        <div className={styles.pvSub}>
          {participantCount} {pluralRu(participantCount, "человек", "человека", "человек")} ·{" "}
          {groups.length} {pluralRu(groups.length, "кошелёк", "кошелька", "кошельков")}
        </div>
      </div>
      <div className={styles.previewBody}>
        {groups.map((g) => (
          <div key={g.payer.tempId} className={styles.pvGroup}>
            <div className={styles.pvPayer}>
              {/* Ф1: deliberately NOT duet-coloured. These people do not exist on the server yet,
                  so the only id available is a local tempId — and it would hash to a different
                  colour than the real id does two seconds later, on the very next screen. A
                  neutral avatar that stays neutral beats a colour that changes. */}
              <span className="avatar payer" aria-hidden="true">
                {(g.payer.display_name.trim() || "?").slice(0, 2)}
              </span>
              <div>
                <div className={styles.pvName}>{g.payer.display_name.trim() || "Без имени"}</div>
                <div className={styles.pvRole}>Плательщик · свой кошелёк</div>
              </div>
            </div>
            {g.dependents.length > 0 ? (
              <div className={styles.pvDeps}>
                {g.dependents.map((d) => (
                  <div key={d.tempId} className={styles.pvDep}>
                    <span className="avatar sm" aria-hidden="true">
                      {(d.display_name.trim() || "?").slice(0, 2)}
                    </span>
                    <span className={styles.pvArrow} aria-hidden="true">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
                        <path d="M5 12h14M13 6l6 6-6 6" />
                      </svg>
                    </span>
                    <span className={styles.pvDname}>{d.display_name.trim() || "Без имени"}</span>
                    <span className={styles.pvVia}>
                      оплата через {g.payer.display_name.trim() || "—"}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ))}
        <div className={styles.pvFoot}>
          <span>
            Балансы сводятся к <b>{groups.length}</b>{" "}
            {pluralRu(groups.length, "плательщику", "плательщикам", "плательщикам")}
          </span>
        </div>
      </div>
    </div>
  );
}

export default CreateTripPage;
