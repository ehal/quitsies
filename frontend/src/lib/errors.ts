// errors.ts — map an HTTP error (status + body) to a safe UiError, and a domain code to the
// add-expense survey step. The raw server text never reaches the UI verbatim (T-05-05 / ASVS V7);
// the SPA renders only these typed kinds.
//
// The 400 branch is load-bearing and replaces the design's (non-existent) 422:
//   - domain rejection  → 400 {code, detail}                  (apps/expenses/exceptions.py L22-28)
//   - serializer errors → 400 {field: [msgs]}                 (DRF default)
//   - conflict carve-out→ 409 {code}                          (views.py _CONFLICT_CODES L79-98:
//                                                              ALREADY_DISABLED / NOT_DISABLED /
//                                                              IDEMPOTENCY_KEY_PAYLOAD_MISMATCH)
//   - 403 → no access to this trip;  401 → interceptor refresh/redirect;  5xx/network → retry.
//
// A LOGIN-endpoint 400 is invalid-credentials (DRF non-field error), NEVER a refresh trigger — the
// auth form distinguishes it via isLoginCredentialsError (Pitfall 2: two 401s/400s conflated).

/** The safe UI-facing error union. Never carries a raw server stack/trace. */
export type UiError =
  | { kind: "domain"; code: string; detail: string } // 400 {code, detail} (engine rejection)
  | { kind: "fields"; fields: Record<string, string[]> } // 400 DRF serializer field errors
  | { kind: "conflict"; code: string } // 409 ALREADY_DISABLED / NOT_DISABLED / IDEMPOTENCY_KEY_PAYLOAD_MISMATCH
  | { kind: "forbidden" } // 403 → "no access to this trip"
  | { kind: "unauthorized" } // 401 → interceptor handles refresh-once / redirect
  | { kind: "retry" }; // 5xx / network → retryable

/** Minimal shape we read off an axios-style error (avoids an axios type dependency here). */
interface HttpErrorLike {
  response?: { status?: number; data?: unknown; config?: { url?: string } };
  config?: { url?: string };
}

function asRecord(data: unknown): Record<string, unknown> {
  return data && typeof data === "object" ? (data as Record<string, unknown>) : {};
}

/**
 * Map an HTTP/network error to a safe {@link UiError}.
 *
 * The order matters: 409+code is the conflict carve-out; a 400 WITH a `code` is a domain
 * rejection; a 400 WITHOUT a `code` is a DRF field-error map; then 403 / 401; everything else
 * (5xx, or no response at all = network) is retryable.
 */
export function toUiError(e: unknown): UiError {
  const err = (e ?? {}) as HttpErrorLike;
  const status = err.response?.status;
  const data = asRecord(err.response?.data);
  const code = typeof data.code === "string" ? data.code : undefined;

  if (status === 409 && code) return { kind: "conflict", code };
  if (status === 400 && code) {
    const detail = typeof data.detail === "string" ? data.detail : "";
    return { kind: "domain", code, detail };
  }
  if (status === 400) return { kind: "fields", fields: data as Record<string, string[]> };
  if (status === 403) return { kind: "forbidden" };
  if (status === 401) return { kind: "unauthorized" };
  return { kind: "retry" }; // 5xx or no response (network)
}

/** The HTTP status carried by an axios-style error, if there is a response at all. */
export function httpStatus(e: unknown): number | undefined {
  return (e as HttpErrorLike | null | undefined)?.response?.status;
}

/**
 * True for the 404 a membership-scoped lookup returns for a row that is missing OR foreign.
 *
 * The two are INDISTINGUISHABLE on purpose: apps/common/permissions.py raises `Http404("trip not
 * found")` rather than returning False, so a stranger cannot confirm a trip exists. Any screen that
 * renders this must therefore MERGE the two readings — «удалили ИЛИ нет доступа» — because the
 * client genuinely cannot tell, and picking one would be a guess printed as a fact.
 *
 * Deliberately NOT a new `UiError` kind: adding one would silently re-route every `ui.kind` call
 * site, and one of them (`useTickQueue`'s `kind === "retry"`) decides whether an offline shopping
 * tick is re-queued or dropped. The status is read directly instead, exactly as ExpenseDetailPage
 * and ShoppingError already do.
 */
export function isNotFound(e: unknown): boolean {
  return httpStatus(e) === 404;
}

/**
 * A 403/404 — the server ANSWERED; repeating the question cannot change the answer.
 *
 * THIS IS THE RETRY PREDICATE'S ENTIRE VOCABULARY, AND 401 IS DELIBERATELY OUT OF IT. Not because
 * a 401 must be retried for the session refresh to work — it must not: the refresh-once-then-replay
 * lives wholly inside the axios response interceptor (api/client.ts), which settles the promise
 * only after it has already refreshed and re-sent, so react-query never sees the 401 that a good
 * refresh cured. It is out because of the LAST-CHANCE path that interceptor documents: a second tab
 * can rotate the refresh cookie a millisecond before ours does, and an outer retry is the final
 * opportunity to pick the fresh cookie up instead of evicting a live session to /login.
 *
 * Widening this to «never retry any 4xx» would delete that rescue for no gain — 400/409 do not
 * reach a QUERY at all (they are mutation rejections, and mutations already default to no retry).
 */
export function isClientAnswer(e: unknown): boolean {
  const status = httpStatus(e);
  return status === 404 || status === 403;
}

/**
 * Plain-Russian text for the domain rejection codes the app can actually surface.
 *
 * WHY THIS LIVES HERE. `UiError.detail` is the SERVER's own sentence: English, and — for the money
 * codes — with the amounts printed in RAW MINOR UNITS. Rendering it under a field showed a
 * Russian-speaking user «a booking cannot be paid beyond its full price (paid 55000 > price
 * 24000)» about a €550 attempt on a €240 booking: two numbers a hundred times off, unlabelled, in
 * the wrong language. That is the money-mis-statement this product exists to prevent, arriving
 * through the error channel.
 *
 * The idiom is the one `TripSettingsPage` already uses — `DOMAIN_MESSAGES[code] ?? <a Russian
 * fallback the caller supplies>` — lifted here so every screen shares one map instead of each
 * growing its own. `detail` is NOT the fallback: a caller that knows its own screen can always say
 * something truer than an untranslated engine string, and an unmapped code is a bug to fix in this
 * map, not a licence to leak the raw text.
 */
const DOMAIN_MESSAGES: Record<string, string> = {
  // Ф6 — the booking lifecycle. BOOKING_OVERPAID is DESIGNED to be reachable: the client refuses
  // to do the amount-vs-remainder arithmetic (that is the ledger's job), so the only way to learn
  // about an overshoot is this rejection.
  BOOKING_OVERPAID: "Сумма больше, чем осталось внести по этой брони.",
  BOOKING_ABSENT: "Это обычный расход, а не бронь — вносить по нему нечего.",
  BOOKING_CLOSED: "Бронь уже закрыта — остаток внесён или бронь отменена.",
  DEPOSIT_ABSENT: "По этой брони залог не записан.",
  // ONE CODE, TWO ACTIONS — and this entry is the FACT, not the consequence. The server raises
  // DEPOSIT_ALREADY_RETURNED (409) from two places: the double tap on «Вернули»
  // (services.return_deposit) and an EDIT that would move, resize or drop a deposit already
  // returned (services._apply_booking — pinned by tests/backend/test_expenses_review_fixes.py
  // ::test_dropping_a_returned_deposit_is_a_clean_409_not_a_500). The fact is identical; what the
  // user must DO is not — after the tap there is nothing to do, after the edit the whole PUT was
  // refused and the deposit fields have to go back as they were. So the consequence is written by
  // the screen that fired the action (ExpenseDetailPage's toast, AddExpensePage's edit banner) and
  // this line stays the true-on-both-paths fallback for any screen that has nothing better to say.
  DEPOSIT_ALREADY_RETURNED: "Залог уже отмечен возвращённым — эту запись больше не изменить.",
  PAYMENT_AMOUNT_NOT_POSITIVE: "Сумма должна быть больше нуля.",
  // Ф5 — the shopping list. The archived-list rejection is a RACE (one person checks a row out
  // while another is at the till), so its wording explains what happened rather than blaming.
  SHOPPING_LIST_ARCHIVED_READONLY:
    "Список уже закрыт чеком — он хранит то, что было куплено, и не меняется.",
  SHOPPING_LIST_ALREADY_ARCHIVED: "Этот список уже закрыт чеком.",
  // The OTHER conflict the checkout can return (views.py::_CONFLICT_CODES holds exactly two), and
  // the two mean opposite things: ALREADY_ARCHIVED means a bill for this list EXISTS, GONE means
  // the list was removed between the resolve and the till and NOTHING was recorded. Saying «расход
  // создан» on this one sends someone looking through the history for a bill that is not there.
  SHOPPING_LIST_GONE: "Этот список удалили, пока вы были на кассе — расход не создан.",
  SHOPPING_CHECKOUT_NO_ITEMS: "Нечего проводить: в списке не отмечено ни одной покупки.",
  // The stay dates (domain/booking.py). The add-expense form already refuses check-out ≤ check-in
  // on the client, so this is the server having the last word — but it is the ENGINE's code, not a
  // field error, so it arrives with no step to point at and used to land on «Не удалось сохранить
  // расход», which names neither of the two fields the person has to look at.
  STAY_DATES_INVALID: "Выезд должен быть позже заезда — проверьте обе даты.",
  // Ф5 — a tick landing on a row that is no longer on the list. Another shopper removed it while
  // this phone was offline, so the tap is not a mistake and there is nothing to correct: the
  // wording says the row is gone, not that the tap failed.
  SHOPPING_ITEM_NOT_IN_LIST: "Этой позиции в списке больше нет — её убрали, пока вы были офлайн.",
  // Receipts (Ф4).
  RECEIPT_TOO_LARGE: "Файл больше 10 МБ — сожмите фото или снимите заново.",
  RECEIPT_INVALID_IMAGE: "Это не изображение или файл повреждён.",
  RECEIPT_UNSUPPORTED_FORMAT: "Такой формат не поддерживается — подойдут JPEG, PNG или WEBP.",
  // The roster (apps/trips/services.py). PAYER_IN_LEDGER is the twin of PERSON_IN_LEDGER — that
  // one refuses to REMOVE someone the ledger names, this one refuses to move their WALLET. It is
  // raised on exactly one move, NULL -> payer: every expense freezes its own overlay snapshot
  // (CC-23), so the bills recorded while this person settled for themselves keep landing on THEIR
  // node, while SettlementSerializer refuses any transfer naming a dependent — the balances screen
  // would go on offering an edge the settlements endpoint answers 400 to. The copy therefore has
  // to name the way OUT (stay self-settling, close the debt with a transfer), because the move
  // itself is refused for the rest of the trip and «нельзя» alone leaves the user stuck on a
  // screen whose select has already snapped back.
  PAYER_IN_LEDGER:
    "Этот участник уже есть в записанных расходах или переводах и платит сам за себя — " +
    "перевести его на чужой кошелёк больше нельзя: записанный на него долг стало бы нечем " +
    "закрыть. Оставьте «платит за себя», а расчёт проведите переводом на экране балансов.",
  // The category guards (apps/expenses/services.py::assert_category_kind_demotable). Only
  // TripSettingsPage can PATCH a category today, and it answers this one from its own local map —
  // this line is the code's BASELINE, for the day a second surface (the add-expense category
  // sheet, the bot) raises it. A domain code with no entry here is one screen away from a generic
  // «действие отклонено», and the local map is an exception for one screen rather than the place
  // domain codes live. Deliberately screen-neutral: the local copy ends with «Заведите новую
  // категорию», which is advice only the settings screen can act on.
  CATEGORY_KIND_LOCKED:
    "По этой категории уже есть брони — понизить её тип нельзя: цена, даты и залог перестали бы " +
    "показываться и стали бы нередактируемыми.",
  // The idempotency contract (apps/expenses/services.py). A 409, not a 400: the key was already
  // spent on a DIFFERENT body, so neither a replay nor a fresh write is possible under it. The
  // booking sheet cannot reach it — its repeat re-sends the recorded body verbatim from a ref —
  // but SettlePage routes conflicts through this map, and the generic «не удалось записать
  // платёж» left the one thing that matters unsaid: SOMETHING under this key may already be
  // recorded, so the answer is to look before re-sending, never to tap again.
  IDEMPOTENCY_KEY_PAYLOAD_MISMATCH:
    "Эта попытка уже была отправлена с другими данными. Обновите экран и посмотрите, что " +
    "записалось, прежде чем отправлять снова — иначе можно записать то же самое дважды.",
  // The audit channel, shared by every accountable write.
  REASON_REQUIRED: "Не удалось записать причину — обновите страницу и повторите.",
  AUDIT_ACTOR_REASON_REQUIRED: "Не удалось записать причину — обновите страницу и повторите.",
};

/**
 * The Russian text for a domain rejection, or `fallback` when the code has no entry yet.
 *
 * The raw `ui.detail` never comes back out of here — see {@link DOMAIN_MESSAGES}. Callers pass a
 * fallback that fits their own screen ("Проверьте сумму…"), so an unmapped code degrades to a
 * true-but-vague Russian sentence instead of an English one carrying cents.
 *
 * IT IS KEYED BY CODE, NOT BY STATUS. Some codes arrive as a 400 `domain` and some as a 409
 * `conflict` (views.py::_CONFLICT_CODES), and screens route both kinds here — SettlePage does,
 * because the code is the contract and the status is the transport. So a conflict code is as
 * legitimate an entry here as a rejection code.
 */
export function domainMessage(code: string, fallback: string): string {
  return DOMAIN_MESSAGES[code] ?? fallback;
}

/** The auth endpoints whose 400/401 must be surfaced to the form, never refreshed (Pitfall 2). */
const LOGIN_URL_FRAGMENT = "/auth/login/";

/**
 * True iff this error is a wrong-credentials failure from the LOGIN endpoint — a 400 (DRF
 * non-field validation) on a request whose url is `/auth/login/`. dj-rest-auth returns 400 (not
 * 401) for bad credentials, while an authed route returns 401 on access-token expiry; only the
 * latter triggers the refresh-once interceptor. The login form calls this to render an inline
 * "invalid credentials" banner instead of bouncing through refresh/redirect.
 */
export function isLoginCredentialsError(e: unknown, url?: string): boolean {
  const err = (e ?? {}) as HttpErrorLike;
  const requestUrl = url ?? err.response?.config?.url ?? err.config?.url ?? "";
  return err.response?.status === 400 && requestUrl.includes(LOGIN_URL_FRAGMENT);
}

/**
 * The visible add-expense survey sections a domain rejection can route focus back to.
 *
 * The letters are the survey's own `data-step` anchors. "DISH" — «Отдельные блюда», the Ф2 personal
 * line items — deliberately is NOT a letter: the letters are POSITIONAL, the dish section lands
 * between «Ели» and «Алкоголь», and every letter from there down shifts when it appears. Naming it
 * after a position would have pointed the three dish codes below at the alcohol gate until the
 * survey is renumbered — a wrong scroll is worse than none. The name says what the section IS, so
 * it survives the renumber.
 */
export type SurveyStep = "A" | "B" | "E" | "F" | "G" | "DISH";

/**
 * Map a domain rejection `code` (domain/errors.py) to the add-expense survey step that should
 * re-take focus, so the user fixes the offending input in place:
 *   A    — total            (NEGATIVE_TOTAL)
 *   B    — participants     (NO_PARTICIPANTS, FOOD_REQUIRES_EATER — who participated / ate)
 *   E    — alcohol present  (ALCOHOL_EXCEEDS_TOTAL — alcohol vs total)
 *   F    — drinkers/lines   (ALCOHOL_REQUIRES_DRINKER, ALCOHOL_LINE_INVALID)
 *   G    — payers           (PAYMENTS_SUM_MISMATCH, PAYMENT_AMOUNT_NOT_POSITIVE,
 *                            AMBIGUOUS_MULTI_PAYER_NETTING — return to the payer step, NEVER
 *                            auto-decompose an ambiguous multi-payer split)
 *   DISH — «Отдельные блюда» (PERSONAL_ITEM_NOT_POSITIVE, PERSONAL_ITEM_UNKNOWN_PERSON,
 *                            PERSONAL_EXCEEDS_TOTAL)
 * An unknown/unmapped code → undefined (no step jump; show a generic banner).
 *
 * THE THREE DISH CODES ARE HERE BECAUSE UNMAPPED IS NOT NEUTRAL. Ф2 gave the engine three new
 * rejections, and without a row each they fell through to the generic banner carrying the engine's
 * raw English `detail` — a Russian-speaking user reading «personal item owner 6 has no
 * participation row on this expense (its amount would vanish from the split)», with no scroll to
 * the row that caused it. All three are ABOUT A DISH ROW, whichever guard caught them
 * (`domain/split.py` resolve_personal_shares / the alcohol+personal ≤ total bound), so all three
 * come back to the dish section. Their Russian wording lives with the rest of the survey copy in
 * AddExpensePage's `stepMessageFor`; this file maps codes to sections and holds no copy.
 */
const DOMAIN_CODE_TO_STEP: Record<string, SurveyStep> = {
  NEGATIVE_TOTAL: "A",
  NO_PARTICIPANTS: "B",
  FOOD_REQUIRES_EATER: "B",
  ALCOHOL_EXCEEDS_TOTAL: "E",
  ALCOHOL_REQUIRES_DRINKER: "F",
  ALCOHOL_LINE_INVALID: "F",
  PAYMENTS_SUM_MISMATCH: "G",
  PAYMENT_AMOUNT_NOT_POSITIVE: "G",
  AMBIGUOUS_MULTI_PAYER_NETTING: "G",
  PERSONAL_ITEM_NOT_POSITIVE: "DISH",
  PERSONAL_ITEM_UNKNOWN_PERSON: "DISH",
  PERSONAL_EXCEEDS_TOTAL: "DISH",
};

export function domainCodeToStep(code: string): SurveyStep | undefined {
  return DOMAIN_CODE_TO_STEP[code];
}
