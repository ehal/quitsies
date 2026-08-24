// SettlePage.tsx — the record-payment sheet (route /trips/:tripId/settle), opened over the Balances
// home and PRE-FILLED from a balances edge (design/settle-up.html). One job: record a settle-up
// CLAIM — a single payer (debtor) → single payer (creditor) → amount — for money that already moved
// OUTSIDE the app. It is NOT a transfer; it is a ledger entry that nets down a balances edge. The new
// netted balances come back from the server (re-fetched via invalidation), never computed here.
//
// Prefill (real payer ids, NOT slugs): the «Записать оплату» edge on BalancesPage navigates here with
// router state { from, to, amt } — the REAL debtor/creditor person ids + the edge amount string. We
// resolve display names from the ActiveTrip persons; the pickers offer the trip's payer NODES only
// (Галя/Вика/Юля settle via their payer and never appear). RHF + settleSchema (NO `note` field).
//
// Submit → createSettlement({trip, from_payer, to_payer, amount, date}) under an Idempotency-Key
// held per attempt → on success invalidate the whole ledger set (invalidateLedger: balances +
// history + reports + reminders) plus ['settlements', id], fire the «Платёж записан» Toast, and
// close the sheet (navigate back to balances). A 400 maps field errors (incl. same-trip /
// from != to); a 400 {code} is translated through domainMessage, never printed raw. A 5xx shows a retryable
// Banner inside the sheet (stay on the form). The forbidden scroll-on-focus API is never used — the
// Sheet primitive focuses with { preventScroll: true } so opening never yanks the viewport.

import { useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";

import { createSettlement } from "../../api/settlements";
import type { SettlementWriteBody } from "../../api/settlements";
import { invalidateLedger, queryKeys } from "../../api/queryKeys";
import { newIdempotencyKey } from "../../lib/idempotency";
import { domainMessage, toUiError } from "../../lib/errors";
import { useActiveTrip } from "../../app/ActiveTripProvider";
import { Avatar, Banner, Button, Field, Icon, Select, Sheet, Toast } from "../../components";
import { settleSchema } from "./settleSchema";
import type { SettleFormValues } from "./settleSchema";
import styles from "./SettlePage.module.css";

const SUCCESS_TOAST = "Платёж записан";

/** Today as YYYY-MM-DD (local) — the default transfer date. */
function today(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** The prefill carried from a balances edge (real payer ids + the edge amount string). */
interface SettlePrefill {
  from?: number;
  to?: number;
  amt?: string;
}

export function SettlePage() {
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const { tripId, persons, payerNodes, currency } = useActiveTrip();

  const prefill = (location.state ?? {}) as SettlePrefill;

  // Resolve a default directed pair: the prefilled edge if present, else the first two payer nodes.
  const fallbackFrom = payerNodes[0]?.id;
  const fallbackTo = payerNodes.find((p) => p.id !== (prefill.from ?? fallbackFrom))?.id;
  const defaultFrom = prefill.from ?? fallbackFrom;
  const defaultTo = prefill.to ?? fallbackTo;

  const {
    register,
    handleSubmit,
    watch,
    setError,
    reset,
    formState: { errors },
  } = useForm<SettleFormValues>({
    resolver: zodResolver(settleSchema),
    defaultValues: {
      from_payer: defaultFrom,
      to_payer: defaultTo,
      amount: prefill.amt ?? "",
      date: today(),
    },
  });

  // The payer-node <select> options mount only AFTER the persons query resolves; RHF freezes its
  // defaultValues at mount (before any option exists), so a native select would snap to its first
  // option. Re-apply the prefilled pair ONCE, after the payer nodes are first available, so the
  // selects reflect the real prefilled debtor/creditor (not the first option). Guarded by a ref so
  // it never clobbers subsequent user edits.
  const seededRef = useRef(false);
  useEffect(() => {
    if (seededRef.current || payerNodes.length === 0) return;
    seededRef.current = true;
    const from = prefill.from ?? payerNodes[0]?.id;
    const to = prefill.to ?? payerNodes.find((p) => p.id !== from)?.id;
    reset({
      from_payer: from,
      to_payer: to,
      amount: prefill.amt ?? "",
      date: today(),
    });
  }, [payerNodes, prefill.from, prefill.to, prefill.amt, reset]);

  /**
   * A 5xx / network failure on the POST — the typed draft stays under the banner.
   *
   * It is called AMBIGUOUS, not "failed", and that word is still exact: a transfer has no natural
   * uniqueness rule (two identical payments are legitimate — people really do pay the same person
   * the same amount twice), so a request that got no answer may well have COMMITTED, and this
   * screen cannot see which.
   *
   * What it no longer means is "do not touch it". The POST carries an `Idempotency-Key` (see
   * `keyForAttempt`), and `SettlementViewSet.create` honours it: the same key with the same body
   * REPLAYS the original settlement as a 200 and writes nothing new. So re-sending an untouched
   * draft cannot produce a second transfer, and the banner says exactly that instead of the old
   * warning about two indistinguishable rows in the ledger — a threat the key had already removed,
   * addressed to the one person who most needs to press the button.
   *
   * The gate stays for the case the key deliberately does NOT cover: an EDITED draft is a
   * different payment, mints a fresh key, and would be recorded on top of a first attempt that may
   * have landed. Hence one deliberate tap rather than a re-armed primary CTA — and that tap sends,
   * because that is what its label promises.
   */
  const [ambiguous, setAmbiguous] = useState(false);
  const [showToast, setShowToast] = useState(false);

  const nameById = useMemo(() => new Map(persons.map((p) => [p.id, p.display_name])), [persons]);
  const nameOf = (id: number | undefined) => (id == null ? "" : (nameById.get(id) ?? `#${id}`));

  // The live direction visual reads the selected ids (presentation only — mirrors the mockup syncFlow).
  const fromId = Number(watch("from_payer"));
  const toId = Number(watch("to_payer"));

  /**
   * The Idempotency-Key for the CURRENT attempt, keyed by the payload it was minted for.
   *
   * One key per submit attempt (lib/idempotency's contract): the same body re-sent after an
   * unanswered POST carries the same key, so a server that dedupes replays the original transfer
   * rather than recording a second one. Editing the draft — a corrected amount, the other
   * direction — is a DIFFERENT payment, so it mints a fresh key: re-using the old one would make
   * the server either replay the wrong amount or reject the whole thing as a payload mismatch.
   *
   * Held in a ref, never in render: a key minted in the render body would be new on every
   * re-render, which is the one thing that turns a retry back into a duplicate.
   */
  const attemptRef = useRef<{ payload: string; key: string } | null>(null);
  function keyForAttempt(body: SettlementWriteBody): string {
    const payload = JSON.stringify(body);
    if (attemptRef.current?.payload !== payload) {
      attemptRef.current = { payload, key: newIdempotencyKey() };
    }
    return attemptRef.current.key;
  }

  const mutation = useMutation({
    mutationFn: (body: SettlementWriteBody) => createSettlement(body, keyForAttempt(body)),
    onSuccess: async () => {
      // The new netted edges/positions are server-owned — invalidate so the ledger views re-fetch.
      // Never subtract the amount locally.
      // MON-2: HistoryPage merges a SEPARATE ['settlements'] list into the ledger, so the settlements
      // query must be invalidated too — without it the just-recorded transfer is missing from History
      // for up to the 30s staleTime. The ledger set alone does not cover the settlements tuple.
      // The rest is `invalidateLedger` (api/queryKeys): balances + history + reports + reminders,
      // named in ONE place. This site used to list three of the four by hand, so «По людям» could
      // keep showing a net position the transfer had already changed.
      await Promise.all([
        invalidateLedger(queryClient, tripId),
        queryClient.invalidateQueries({ queryKey: queryKeys.settlements(tripId) }),
      ]);
      // A successful write ends the attempt: the next one is a new payment and needs its own key.
      attemptRef.current = null;
      // Show «Платёж записан», then close the sheet back to balances on the next tick so the toast
      // is briefly visible before the route changes.
      setShowToast(true);
      window.setTimeout(() => navigate(`/trips/${tripId}/balances`), 700);
    },
    onError: (e) => {
      const ui = toUiError(e);
      if (ui.kind === "fields") {
        // Map server field errors back onto the form (from_payer / to_payer / amount / date / non-field).
        for (const [key, msgs] of Object.entries(ui.fields)) {
          const msg = Array.isArray(msgs) ? msgs.join(" ") : String(msgs);
          if (key === "from_payer" || key === "to_payer" || key === "amount" || key === "date") {
            setError(key, { message: msg });
          } else {
            // A non-field error (e.g. same-trip / from==to) → surface on to_payer (the directed end).
            setError("to_payer", { message: msg });
          }
        }
        return;
      }
      if (ui.kind === "domain" || ui.kind === "conflict") {
        // A domain rejection (e.g. from==to mirror) → surface on the directed end, in RUSSIAN.
        // `ui.detail` is the ENGINE's own sentence: English, and — for the money codes — with the
        // amounts printed in raw minor units («12000 > 5000» about a €120 transfer). Printing it
        // under a field label is the money-mis-statement this product exists to prevent, arriving
        // through the error channel. domainMessage maps the code and falls back to a true-but-vague
        // Russian sentence for a code the map does not know yet (lib/errors).
        setError("to_payer", { message: domainMessage(ui.code, "Не удалось записать платёж") });
        return;
      }
      // 5xx / network → the write may or may not have landed (see `ambiguous`).
      setAmbiguous(true);
    },
  });

  /**
   * The wire body for a draft, built in ONE place so the retry sends byte-identical JSON — that
   * identity is what `keyForAttempt` compares, and therefore what keeps the Idempotency-Key (and
   * with it the server-side replay) across the second attempt.
   */
  function bodyOf(values: SettleFormValues): SettlementWriteBody {
    return {
      trip: tripId,
      from_payer: values.from_payer,
      to_payer: values.to_payer,
      // Normalize the locale-tolerant decimal comma to a dot for the wire (server wants a dot string).
      amount: values.amount.trim().replace(",", "."),
      date: values.date,
    };
  }

  function submit(values: SettleFormValues) {
    // Belt and braces: the CTA is disabled while `ambiguous`, and a submit that slipped through
    // anyway (Enter in a field, an assistive click) must not send either.
    if (ambiguous || mutation.isPending) return;
    mutation.mutate(bodyOf(values));
  }

  /**
   * «Отправить ещё раз» inside the ambiguity banner — ONE tap that actually sends. It goes through
   * `handleSubmit`, so a draft corrected in the meantime is re-validated before it leaves and the
   * body is built from what is on screen NOW: unchanged, it keeps its key and the server replays
   * the first attempt; edited, it mints a fresh key because it is a different payment.
   */
  function resend(values: SettleFormValues) {
    if (mutation.isPending) return;
    setAmbiguous(false);
    mutation.mutate(bodyOf(values));
  }

  function close() {
    navigate(`/trips/${tripId}/balances`);
  }

  return (
    <Sheet open onClose={close} aria-labelledby="settleTitle" className="settle-sheet">
      <div className={styles.sheetHead}>
        <h2 className={styles.sheetTitle} id="settleTitle">
          Записать оплату
        </h2>
      </div>

      <form className={styles.sheetBody} onSubmit={handleSubmit(submit)} noValidate>
        {/* "claim, not a transfer" reassurance band — the ONE place the sheet explains itself.
            A subtitle above said the same thing in different words («это не перевод и не
            списание») directly before this band said it again; two explanations of one fact,
            back to back, read as the interface not trusting itself (fix 7). */}
        <div className={styles.ledgerNote}>
          <Icon name="check-circle" size={17} />
          <span>
            Деньги уже переведены вне приложения. Это запись в реестре долгов, а не платёж — внутри
            приложения деньги не двигаются.
          </span>
        </div>

        {/* direction visual: debtor → creditor (presentation only) */}
        <div className={styles.flow}>
          <div className={styles.node}>
            {/* Number("") is NaN before a payer is picked — no person, so no duet. */}
            <Avatar
              payer
              name={nameOf(fromId)}
              personId={Number.isFinite(fromId) ? fromId : undefined}
              size="lg"
            />
            <span className={styles.nm}>{nameOf(fromId) || "—"}</span>
            <span className={styles.role}>платит</span>
          </div>
          <div className={styles.arrowWrap} aria-hidden="true">
            <Icon name="arrow" size={28} />
            <span className={styles.arrowLbl}>отдаёт</span>
          </div>
          <div className={styles.node}>
            <Avatar
              payer
              name={nameOf(toId)}
              personId={Number.isFinite(toId) ? toId : undefined}
              size="lg"
            />
            <span className={styles.nm}>{nameOf(toId) || "—"}</span>
            <span className={styles.role}>получает</span>
          </div>
        </div>

        {/* payer pickers (single from → single to) — payer NODES only */}
        <div className={styles.pickers}>
          <Field htmlFor="settle-from" label="Кто платит" error={errors.from_payer?.message}>
            <Select
              id="settle-from"
              invalid={errors.from_payer != null}
              {...register("from_payer", { valueAsNumber: true })}
            >
              {payerNodes.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.display_name}
                </option>
              ))}
            </Select>
          </Field>
          <Field htmlFor="settle-to" label="Кому" error={errors.to_payer?.message}>
            <Select
              id="settle-to"
              invalid={errors.to_payer != null}
              {...register("to_payer", { valueAsNumber: true })}
            >
              {payerNodes.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.display_name}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        {/* amount — large, calm; a decimal STRING (no client math) */}
        <Field
          htmlFor="settle-amount"
          label="Сумма"
          error={errors.amount?.message}
          className={styles.amountField}
        >
          <div className="input-affix">
            <span className="affix">{currency || "€"}</span>
            <input
              id="settle-amount"
              className={`input money-input ${errors.amount ? "input-error" : ""}`}
              inputMode="decimal"
              autoComplete="off"
              aria-invalid={errors.amount != null || undefined}
              {...register("amount")}
            />
          </div>
        </Field>

        {/* date (required) */}
        <Field htmlFor="settle-date" label="Дата перевода" error={errors.date?.message}>
          <input
            id="settle-date"
            type="date"
            className={`input ${errors.date ? "input-error" : ""}`}
            aria-invalid={errors.date != null || undefined}
            {...register("date")}
          />
        </Field>

        {ambiguous ? (
          <Banner kind="error" title="Сервер не ответил" className={styles.sheetErr}>
            <p>
              Платёж мог сохраниться, а мог и нет — отсюда этого не видно. Отправить ещё раз
              безопасно: запрос уйдёт с тем же ключом, и если первая попытка всё-таки записалась,
              сервер вернёт ту же запись, а не добавит второй перевод. Второй появится только если
              изменить сумму, направление или дату — это уже другой платёж.
            </p>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void handleSubmit(resend)()}
              disabled={mutation.isPending}
            >
              Отправить ещё раз
            </Button>
          </Banner>
        ) : null}

        <div className={styles.sheetActions}>
          <Button type="submit" variant="primary" block disabled={mutation.isPending || ambiguous}>
            {mutation.isPending ? "Записываю…" : "Записать оплату"}
          </Button>
          <Button type="button" variant="ghost" block onClick={close}>
            Отмена
          </Button>
        </div>
      </form>

      {/* Success toast «Платёж записан» (the server-tallied new balances arrive via invalidation). */}
      {showToast ? (
        <div className={styles.toastHost}>
          <Toast onDismiss={() => setShowToast(false)}>{SUCCESS_TOAST}</Toast>
        </div>
      ) : null}
    </Sheet>
  );
}

export default SettlePage;
