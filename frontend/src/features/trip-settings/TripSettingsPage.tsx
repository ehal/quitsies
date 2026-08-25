// TripSettingsPage.tsx — «Настройки поездки» at /trips/:tripId/settings (UX-05 + UX-10).
//
// The create-trip wizard has always promised «можно поменять позже в настройках». There was no
// later: no settings screen existed, so a mistyped participant name was permanent, a seventh
// person who joined on day three could not be added at all, a wrong «кто за кого платит» could
// only be fixed by starting the trip over, and the three seeded categories were the entire
// vocabulary a trip would ever have. The API could do all of it; nothing called it.
//
// Three sections, in the order they matter on a live trip:
//
//   1. ПОЕЗДКА — rename. Currency is deliberately NOT offered: it is the scale every stored amount
//      was split on, so changing it after the fact would silently reinterpret the whole ledger.
//   2. УЧАСТНИКИ — add / rename / re-point the payer overlay / remove.
//   3. КАТЕГОРИИ — add / rename / flip the alcohol gate / set the ENTRY SHAPE (Ф6 `kind`) / remove.
//
// WHY EDITING THE ROSTER MID-TRIP IS SAFE, and worth saying out loud on the screen itself: every
// expense froze its own payer overlay at write time (CC-23), so re-pointing «кто за кого платит»
// changes FUTURE bills only — the past replays its own snapshot. A rename is purely cosmetic (the
// ledger keys on the person id, so every past expense follows the new name). The two edits that
// are NOT safe after the fact are refused by the server, and each gets its own plain-Russian
// message here: removing a payer who still has dependents (PAYER_HAS_DEPENDENTS) and turning a
// category's alcohol gate off once bills are filed under it (CATEGORY_ALCOHOL_LOCKED). Ф6 adds a
// third: DEMOTING a category that already carries bookings (CATEGORY_KIND_LOCKED) — promoting one
// is always free.
//
// Every removal is the project's audited soft-delete and therefore needs a reason. The screen
// supplies a descriptive constant rather than interrogating the user — the accountability the rule
// exists for is "who did this and in what context", and "убрано в настройках поездки" answers it,
// while a free-text prompt on a two-tap action would only ever collect empty strings.

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import {
  createCategory,
  createPerson,
  deleteCategory,
  deletePerson,
  listCategories,
  renameTrip,
  updateCategory,
  updatePerson,
} from "../../api/trips";
import { queryKeys } from "../../api/queryKeys";
import type { CategoryKindT, CategoryT, PersonT } from "../../api/dto";
import { useActiveTrip } from "../../app/ActiveTripProvider";
import { tripHrefFor } from "../../lib/tripNav";
import { useShoppingBadge } from "../shopping/useShoppingBadge";
import { useSession } from "../../app/SessionProvider";
import { domainMessage, toUiError } from "../../lib/errors";
import { participantsWord } from "../../lib/plural";
import { useLogout } from "../../lib/useLogout";
import {
  AppShell,
  Banner,
  Button,
  Card,
  Field,
  Icon,
  Input,
  Row,
  Select,
  Sheet,
  Skeleton,
  Tag,
  Toast,
} from "../../components";
import styles from "./TripSettingsPage.module.css";


const SELF_SETTLED = "self";

// Removal reasons. Descriptive and constant — see the header note on why the screen does not ask.
const PERSON_REMOVED_REASON = "участник убран в настройках поездки";
const CATEGORY_REMOVED_REASON = "категория убрана в настройках поездки";

const NETWORK_ERROR = "Сервер не ответил. Попробуйте ещё раз.";
// The fallback for a DOMAIN rejection whose code neither map knows yet. NOT `NETWORK_ERROR`: a 400
// with a code is the server having read the request and refused it, so blaming the connection sends
// the user to retry something that will be refused again. Same sentence MembersPage uses.
const ACTION_REFUSED = "Действие не выполнено — обновите страницу и попробуйте ещё раз.";

// Ф0 fix 9: these three buttons used to sit DISABLED until their field had text in it, which on
// the cream surface renders as a washed-out control that reads broken rather than waiting — and
// says nothing about what it is waiting for. The server can do all three at any time, so the
// buttons are live at any time; an empty field answers with a calm field error instead. Disabled
// now means one thing only: a request is in flight.
const BLANK_TRIP_NAME = "Введите новое название поездки.";
const BLANK_PERSON_NAME = "Введите имя участника.";
const BLANK_CATEGORY_NAME = "Введите название категории.";

/** Plain-Russian text for the domain codes these three surfaces can actually raise. */
const DOMAIN_MESSAGES: Record<string, string> = {
  OVERLAY_INVALID:
    "Так платить друг за друга нельзя: цепочки не поддерживаются — тот, кто платит за другого, " +
    "должен платить за себя.",
  PAYER_HAS_DEPENDENTS:
    "За этим участником закреплены другие — сначала переведите их на себя или на другого " +
    "плательщика.",
  PERSON_IN_LEDGER:
    "Этот участник уже есть в записанных расходах или переводах — убрать его нельзя, иначе его " +
    "доля молча разошлась бы по остальным, а балансы перестали бы называть его по имени.",
  // Its twin, PAYER_IN_LEDGER (the «Оплата через» select below raises it), lives in the SHARED map
  // in lib/errors.ts — `handleError` falls through to it. Deliberately not copied here: one code,
  // one sentence, and the shared map is where a screen that is not this one would look.
  CATEGORY_NAME_TAKEN: "Категория с таким названием в поездке уже есть.",
  CATEGORY_LAST_ACTIVE:
    "Это последняя категория — без неё расход будет некуда записать. Сначала добавьте другую.",
  CATEGORY_KIND_LOCKED:
    "По этой категории уже есть брони — понизить её тип нельзя: цена, даты и залог перестали бы " +
    "показываться и стали бы нередактируемыми. Заведите новую категорию.",
  CATEGORY_ALCOHOL_LOCKED:
    "По этой категории уже есть расходы, поэтому отключить алкоголь нельзя — иначе доли в " +
    "прошлых счетах пересчитались бы задним числом. Заведите новую категорию.",
  REASON_REQUIRED: "Не удалось записать причину изменения — обновите страницу и повторите.",
};

// Ф6 — «тип расходов» (Category.kind). The SECOND semantic choice a category carries, on a
// different axis from the alcohol gate: it decides which ENTRY SHAPE the expense form offers.
// Until this screen sent it, every category a trip invented was born `plain`, so a group that
// filed its two apartments under «Апартаменты Наксос» / «Вилла Ханья» got no price, no deadline,
// no check-in/out, no address and no refundable deposit for either of them — and no way back,
// because the patch did not carry `kind` either. The server has always accepted it on both.
//
// PROMOTING is always safe (an expense simply gains fields it does not use). DEMOTING a category
// that already carries bookings is refused server-side (CATEGORY_KIND_LOCKED) — see the map above.
const CATEGORY_KINDS: { value: CategoryKindT; label: string }[] = [
  { value: "plain", label: "обычный расход" },
  { value: "booking", label: "бронь с предоплатой" },
  { value: "stay", label: "жильё: бронь, даты и залог" },
];

/** The entry shape as a row reads it — `null` for a plain category, which needs no explaining. */
function kindLabel(kind: CategoryKindT): string | null {
  if (kind === "plain") return null;
  return CATEGORY_KINDS.find((k) => k.value === kind)?.label ?? null;
}

/** «Сам за себя» or the payer's name — the overlay as a person reads it. */
function settlesLabel(person: PersonT, persons: PersonT[]): string {
  if (person.settled_by === null) return "платит за себя";
  const payer = persons.find((p) => p.id === person.settled_by);
  return payer ? `оплата через: ${payer.display_name}` : "оплата через: другой участник";
}

export function TripSettingsPage() {
  const { tripId, trip, persons, currency } = useActiveTrip();
  const { user } = useSession();
  const queryClient = useQueryClient();
  const signOut = useLogout();
  // Ф5 — the «Покупки» nav cell carries the number of unbought rows, and it has to move while
  // someone else is shopping, so it is a query rather than a prop threaded from anywhere.
  const badges = useShoppingBadge(tripId);

  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Per-field messages for the empty-input case (fix 9), keyed by control: 'trip',
  // 'new-person', 'new-category', `person-${id}`, `category-${id}`.
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  // Draft state for the two "add" forms and for whichever row is being renamed. Only ONE row is
  // editable at a time: two half-finished renames on one screen is a way to lose the other.
  const [tripName, setTripName] = useState<string>("");
  const [newPersonName, setNewPersonName] = useState("");
  const [newPersonPayer, setNewPersonPayer] = useState<string>(SELF_SETTLED);
  const [newCategoryName, setNewCategoryName] = useState("");
  const [newCategoryAlcohol, setNewCategoryAlcohol] = useState(false);
  const [newCategoryKind, setNewCategoryKind] = useState<CategoryKindT>("plain");
  const [editingPersonId, setEditingPersonId] = useState<number | null>(null);
  const [editingPersonName, setEditingPersonName] = useState("");
  // The person «Убрать» was tapped for, held until the confirm sheet answers. The WHOLE person and
  // not just an id: the sheet names them, and reading the name back out of `persons` would blank
  // the heading mid-animation on the refetch that follows a successful removal.
  const [personPendingRemoval, setPersonPendingRemoval] = useState<PersonT | null>(null);
  const [editingCategoryId, setEditingCategoryId] = useState<number | null>(null);
  const [editingCategoryName, setEditingCategoryName] = useState("");

  const categoriesQuery = useQuery({
    queryKey: queryKeys.categories(tripId),
    queryFn: () => listCategories(tripId),
    enabled: Number.isFinite(tripId),
  });
  const allCategories = categoriesQuery.data ?? [];
  // Tombstones stay in the API response so history can still name them; this screen manages the
  // live list and shows the removed ones separately, as a record rather than as something to edit.
  const activeCategories = allCategories.filter((c) => c.status === "active");
  const removedCategories = allCategories.filter((c) => c.status !== "active");

  // Only a self-settling person may be named as someone else's payer — the overlay is
  // single-level, and offering a dependent here would just produce an OVERLAY_INVALID round-trip.
  const payerOptions = persons.filter((p) => p.settled_by === null);

  /** Clear one field's message — called as the user types, so the error never outlives it. */
  function clearFieldError(key: string) {
    setFieldErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  /**
   * Trimmed text, or null after recording `message` under `key`. The caller submits only on a
   * non-null result, so a blank field is answered on the field itself rather than by a control
   * that refuses to look pressable.
   */
  function requireText(key: string, value: string, message: string): string | null {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      setFieldErrors((prev) => ({ ...prev, [key]: message }));
      return null;
    }
    clearFieldError(key);
    return trimmed;
  }

  function handleError(e: unknown) {
    const ui = toUiError(e);
    if (ui.kind === "domain") {
      // NEVER `ui.detail`. That is the SERVER's own sentence — English, and for the money codes
      // with the amounts printed in raw minor units. It used to be the second link of this chain,
      // which is how «Оплата через» answered a PAYER_IN_LEDGER rejection with «This participant
      // already appears in recorded expenses or transfers while settling for themselves…» to a
      // Russian-speaking user. The chain is now local copy → the SHARED map (lib/errors) → a
      // true-but-vague Russian sentence; an unmapped code is a line to add to one of the two maps.
      setError(DOMAIN_MESSAGES[ui.code] ?? domainMessage(ui.code, ACTION_REFUSED));
      return;
    }
    if (ui.kind === "fields") {
      // A DRF field map — surface the first message rather than a generic banner, because these
      // are the blank-name / too-long cases the user can fix by reading them.
      const first = Object.values(ui.fields)[0];
      setError(Array.isArray(first) ? first.join(" ") : String(first ?? NETWORK_ERROR));
      return;
    }
    if (ui.kind === "forbidden") {
      setError("У вас нет доступа к этой поездке.");
      return;
    }
    setError(NETWORK_ERROR);
  }

  /** Everything a roster change can be visible in. Names appear in balances, history and reports. */
  async function invalidateRoster() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.persons(tripId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.balances(tripId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.history(tripId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.reports(tripId) }),
    ]);
  }

  /** A category change renames rows in history/detail and relabels the reports bars. */
  async function invalidateCategories() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.categories(tripId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.tripCategories(tripId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.history(tripId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.reports(tripId) }),
    ]);
  }

  const rename = useMutation({
    mutationFn: (name: string) => renameTrip(tripId, name),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.trip(tripId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.trips() }),
      ]);
      setError(null);
      setTripName("");
      setToast("Название поездки обновлено");
    },
    onError: handleError,
  });

  const addPerson = useMutation({
    mutationFn: () =>
      createPerson({
        trip: tripId,
        display_name: newPersonName.trim(),
        settled_by: newPersonPayer === SELF_SETTLED ? null : Number(newPersonPayer),
      }),
    onSuccess: async () => {
      await invalidateRoster();
      setError(null);
      setNewPersonName("");
      setNewPersonPayer(SELF_SETTLED);
      setToast("Участник добавлен");
    },
    onError: handleError,
  });

  const editPerson = useMutation({
    mutationFn: (patch: {
      id: number;
      display_name?: string;
      settled_by?: number | null;
      /** Close the inline editor afterwards — only the explicit "save the name" action does. */
      closeEditor?: boolean;
    }) =>
      updatePerson(patch.id, { display_name: patch.display_name, settled_by: patch.settled_by }),
    onSuccess: async (_data, variables) => {
      await invalidateRoster();
      setError(null);
      // Closing on EVERY success threw away work: the payer <select> saves the moment it changes,
      // so picking a payer while halfway through retyping the name collapsed the editor and lost
      // the half-typed name. Only the explicit «Сохранить имя» closes it.
      if (variables.closeEditor) setEditingPersonId(null);
      setToast("Изменения сохранены");
    },
    onError: handleError,
  });

  const removePerson = useMutation({
    mutationFn: (id: number) => deletePerson(id, PERSON_REMOVED_REASON),
    onSuccess: async () => {
      await invalidateRoster();
      setError(null);
      setPersonPendingRemoval(null);
      setToast("Участник убран");
    },
    // The sheet stays OPEN on failure, deliberately, and repeats the banner inside itself. The
    // refusals this call gets are the interesting ones — PERSON_IN_LEDGER and
    // PAYER_HAS_DEPENDENTS — and the page-level banner `handleError` sets renders BEHIND the
    // scrim, where nothing can be read. Closing instead would drop the reader onto the roster to
    // hunt for a sentence about a person they are no longer looking at.
    onError: handleError,
  });

  const addCategory = useMutation({
    mutationFn: () =>
      createCategory({
        trip: tripId,
        name: newCategoryName.trim(),
        supports_alcohol: newCategoryAlcohol,
        // Ф6 — WITHOUT THIS KEY THE ROW IS BORN `plain` AND STAYS THAT WAY. DRF ignores what the
        // body does not carry, so an omitted `kind` is not "leave it to the user later": it is the
        // booking block being unreachable for every category this screen ever created.
        kind: newCategoryKind,
      }),
    onSuccess: async () => {
      await invalidateCategories();
      setError(null);
      setNewCategoryName("");
      setNewCategoryAlcohol(false);
      setNewCategoryKind("plain");
      setToast("Категория добавлена");
    },
    onError: handleError,
  });

  const editCategory = useMutation({
    mutationFn: (patch: {
      id: number;
      name?: string;
      supports_alcohol?: boolean;
      kind?: CategoryKindT;
      /** Close the inline editor afterwards — only the explicit "save the name" action does. */
      closeEditor?: boolean;
    }) =>
      updateCategory(patch.id, {
        name: patch.name,
        supports_alcohol: patch.supports_alcohol,
        kind: patch.kind,
      }),
    onSuccess: async (_data, variables) => {
      await invalidateCategories();
      setError(null);
      // Same reason as the roster editor: the alcohol checkbox saves on change, and collapsing
      // the editor would discard a name the user was still typing beside it.
      if (variables.closeEditor) setEditingCategoryId(null);
      setToast("Изменения сохранены");
    },
    onError: handleError,
  });

  const removeCategory = useMutation({
    mutationFn: (id: number) => deleteCategory(id, CATEGORY_REMOVED_REASON),
    onSuccess: async () => {
      await invalidateCategories();
      setError(null);
      setToast("Категория убрана");
    },
    onError: handleError,
  });

  const busy =
    rename.isPending ||
    addPerson.isPending ||
    editPerson.isPending ||
    removePerson.isPending ||
    addCategory.isPending ||
    editCategory.isPending ||
    removeCategory.isPending;

  function startPersonRename(p: PersonT) {
    setError(null);
    setEditingCategoryId(null);
    setEditingPersonId(p.id);
    setEditingPersonName(p.display_name);
  }

  function startCategoryRename(c: CategoryT) {
    setError(null);
    setEditingPersonId(null);
    setEditingCategoryId(c.id);
    setEditingCategoryName(c.name);
  }

  return (
    <AppShell
      active="trips"
      title="Настройки поездки"
      subtitle={
        trip?.name
          ? `Участники, кто за кого платит и категории — ${trip.name}`
          : "Участники, кто за кого платит и категории"
      }
      tripName={trip?.name}
      currency={currency || undefined}
      tripMeta={
        currency
          ? `${currency} · ${persons.length} ${participantsWord(persons.length)}`
          : undefined
      }
      accountName="Аккаунт"
      accountEmail={user?.email}
      hrefFor={tripHrefFor(tripId)}
      badges={badges}
      onLogout={signOut.run}
    >
      {/* Hidden while the removal sheet is up, because the sheet renders this same sentence
          itself: behind the scrim this copy is unreadable but still in the accessibility tree, so
          leaving both would read the refusal twice and match twice. The sheet is the only thing
          that can be open over this screen, so the error it would hide is always its own. */}
      {error && personPendingRemoval == null ? <Banner kind="error">{error}</Banner> : null}

      {/* ── 1. The trip itself ──────────────────────────────────────────────── */}
      <section className={styles.block}>
        <div className="section-label">
          <h2 className="t-heading">Поездка</h2>
        </div>
        <Card>
          <div className="card-pad">
            <Field
              htmlFor="s-trip-name"
              label="Название"
              hint={`Валюта поездки — ${currency || "…"}. Её нельзя изменить: все записанные суммы уже посчитаны в ней.`}
              error={fieldErrors.trip}
            >
              <Input
                id="s-trip-name"
                type="text"
                maxLength={200}
                placeholder={trip?.name ?? ""}
                value={tripName}
                invalid={fieldErrors.trip != null}
                onChange={(e) => {
                  clearFieldError("trip");
                  setTripName(e.target.value);
                }}
              />
            </Field>
            <div className={styles.actions}>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  const name = requireText("trip", tripName, BLANK_TRIP_NAME);
                  if (name) rename.mutate(name);
                }}
              >
                Переименовать
              </Button>
            </div>
          </div>
        </Card>
      </section>

      {/* ── 2. The roster ───────────────────────────────────────────────────── */}
      <section className={styles.block}>
        <div className="section-label">
          <h2 className="t-heading">Участники</h2>
          <span className="t-caption">
            {persons.length} {participantsWord(persons.length)}
          </span>
        </div>

        <Card>
          <div className="card-pad t-caption">
            Переименовать можно в любой момент — прошлые расходы подхватят новое имя. «Кто за кого
            платит» действует только на новые расходы: каждый записанный счёт помнит, как было в
            момент записи. Чтобы позвать участника в приложение,{" "}
            {/* A router <Link>, not a bare <a href>: an anchor to an in-app route is a full
                DOCUMENT navigation — React is torn down and the SPA boots from zero (blank
                screen, a fresh `/auth/user/` probe, an empty cache) where a client-side
                transition would have been instant, and on a dead mobile connection it is the
                browser's own error page instead of a running app. Button.tsx makes that decision
                for its own callers; this sentence is prose with a link inside it and goes
                through <Link> directly. */}
            <Link to={`/trips/${tripId}/members`}>создайте приглашение</Link>.
          </div>
          {persons.map((p) => (
            <Row key={p.id}>
              {editingPersonId === p.id ? (
                <div className={styles.editRow}>
                  <Field
                    htmlFor={`s-person-${p.id}`}
                    label="Имя"
                    error={fieldErrors[`person-${p.id}`]}
                  >
                    <Input
                      id={`s-person-${p.id}`}
                      type="text"
                      maxLength={120}
                      value={editingPersonName}
                      invalid={fieldErrors[`person-${p.id}`] != null}
                      onChange={(e) => {
                        clearFieldError(`person-${p.id}`);
                        setEditingPersonName(e.target.value);
                      }}
                    />
                  </Field>
                  <Field htmlFor={`s-person-payer-${p.id}`} label="Оплата через">
                    <Select
                      id={`s-person-payer-${p.id}`}
                      value={p.settled_by === null ? SELF_SETTLED : String(p.settled_by)}
                      onChange={(e) =>
                        editPerson.mutate({
                          id: p.id,
                          settled_by:
                            e.target.value === SELF_SETTLED ? null : Number(e.target.value),
                        })
                      }
                    >
                      <option value={SELF_SETTLED}>платит за себя</option>
                      {payerOptions
                        .filter((o) => o.id !== p.id)
                        .map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.display_name}
                          </option>
                        ))}
                    </Select>
                  </Field>
                  <div className={styles.actions}>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => {
                        const name = requireText(
                          `person-${p.id}`,
                          editingPersonName,
                          BLANK_PERSON_NAME,
                        );
                        if (name) {
                          editPerson.mutate({ id: p.id, display_name: name, closeEditor: true });
                        }
                      }}
                    >
                      Сохранить имя
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setEditingPersonId(null)}>
                      Готово
                    </Button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="row-main">
                    <div className="row-title">
                      {p.display_name}{" "}
                      {p.user === user?.id ? <Tag>это вы</Tag> : null}
                    </div>
                    <div className="row-sub">{settlesLabel(p, persons)}</div>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => startPersonRename(p)}
                  >
                    Изменить
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      setError(null);
                      setPersonPendingRemoval(p);
                    }}
                  >
                    Убрать
                  </Button>
                </>
              )}
            </Row>
          ))}
        </Card>

        <Card className={styles.addCard}>
          <div className="card-pad">
            <div className="t-kicker">Добавить участника</div>
            <Field htmlFor="s-new-person" label="Имя" error={fieldErrors["new-person"]}>
              <Input
                id="s-new-person"
                type="text"
                maxLength={120}
                placeholder="напр. Костя"
                value={newPersonName}
                invalid={fieldErrors["new-person"] != null}
                onChange={(e) => {
                  clearFieldError("new-person");
                  setNewPersonName(e.target.value);
                }}
              />
            </Field>
            <Field
              htmlFor="s-new-person-payer"
              label="Оплата через"
              hint="Если платит за себя — оставьте «платит за себя»."
            >
              <Select
                id="s-new-person-payer"
                value={newPersonPayer}
                onChange={(e) => setNewPersonPayer(e.target.value)}
              >
                <option value={SELF_SETTLED}>платит за себя</option>
                {payerOptions.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.display_name}
                  </option>
                ))}
              </Select>
            </Field>
            <div className={styles.actions}>
              <Button
                size="sm"
                variant="primary"
                disabled={busy}
                onClick={() => {
                  if (requireText("new-person", newPersonName, BLANK_PERSON_NAME)) {
                    addPerson.mutate();
                  }
                }}
              >
                Добавить участника
              </Button>
            </div>
          </div>
        </Card>
      </section>

      {/* ── 3. Categories ───────────────────────────────────────────────────── */}
      <section className={styles.block}>
        <div className="section-label">
          <h2 className="t-heading">Категории</h2>
          <span className="t-caption">{activeCategories.length}</span>
        </div>

        {categoriesQuery.isLoading ? (
          <Skeleton />
        ) : categoriesQuery.isError ? (
          <Banner
            kind="error"
            action={
              <Button size="sm" variant="secondary" onClick={() => categoriesQuery.refetch()}>
                Повторить
              </Button>
            }
          >
            Не удалось загрузить категории.
          </Banner>
        ) : (
          <Card>
            <div className="card-pad t-caption">
              «Со счёта можно пить» решает, спросит ли форма «кто ел» и «кто пил» — алкоголь делится
              отдельно, только между пившими. Включить можно когда угодно; выключить — только пока
              по категории нет расходов. «Тип расходов» решает другое: появятся ли в форме расхода
              цена брони, срок оплаты, даты заезда, адрес и возвратный залог.
            </div>
            {activeCategories.map((c) => (
              <Row key={c.id}>
                {editingCategoryId === c.id ? (
                  <div className={styles.editRow}>
                    <Field
                      htmlFor={`s-cat-${c.id}`}
                      label="Название"
                      error={fieldErrors[`category-${c.id}`]}
                    >
                      <Input
                        id={`s-cat-${c.id}`}
                        type="text"
                        maxLength={80}
                        value={editingCategoryName}
                        invalid={fieldErrors[`category-${c.id}`] != null}
                        onChange={(e) => {
                          clearFieldError(`category-${c.id}`);
                          setEditingCategoryName(e.target.value);
                        }}
                      />
                    </Field>
                    <label className={styles.check} htmlFor={`s-cat-alc-${c.id}`}>
                      <input
                        id={`s-cat-alc-${c.id}`}
                        type="checkbox"
                        checked={c.supports_alcohol}
                        disabled={busy}
                        onChange={(e) =>
                          editCategory.mutate({ id: c.id, supports_alcohol: e.target.checked })
                        }
                      />
                      Со счёта можно пить
                    </label>
                    {/* Ф6 — saves on change, like the alcohol gate beside it: it is a single
                        choice, and a separate «сохранить тип» button would be a second way to
                        lose it. Promoting is free; demoting a category that already carries
                        bookings comes back as CATEGORY_KIND_LOCKED with its own sentence. */}
                    <Field htmlFor={`s-cat-kind-${c.id}`} label="Тип расходов">
                      <Select
                        id={`s-cat-kind-${c.id}`}
                        value={c.kind}
                        disabled={busy}
                        onChange={(e) =>
                          editCategory.mutate({
                            id: c.id,
                            kind: e.target.value as CategoryKindT,
                          })
                        }
                      >
                        {CATEGORY_KINDS.map((k) => (
                          <option key={k.value} value={k.value}>
                            {k.label}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <div className={styles.actions}>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => {
                          const name = requireText(
                            `category-${c.id}`,
                            editingCategoryName,
                            BLANK_CATEGORY_NAME,
                          );
                          if (name) {
                            editCategory.mutate({ id: c.id, name, closeEditor: true });
                          }
                        }}
                      >
                        Сохранить название
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setEditingCategoryId(null)}>
                        Готово
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="row-main">
                      <div className="row-title">{c.name}</div>
                      <div className="row-sub">
                        {[c.supports_alcohol ? "со счёта можно пить" : "без алкоголя", kindLabel(c.kind)]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => startCategoryRename(c)}
                    >
                      Изменить
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => removeCategory.mutate(c.id)}
                    >
                      Убрать
                    </Button>
                  </>
                )}
              </Row>
            ))}
          </Card>
        )}

        {removedCategories.length > 0 ? (
          <Card className={styles.addCard}>
            <div className="card-pad t-caption">
              Убранные категории. Новые расходы в них записать нельзя, но прошлые остаются на месте
              и по-прежнему называются так же.
            </div>
            {removedCategories.map((c) => (
              <Row key={c.id} title={c.name} trailing={<Tag>убрана</Tag>} />
            ))}
          </Card>
        ) : null}

        <Card className={styles.addCard}>
          <div className="card-pad">
            <div className="t-kicker">Добавить категорию</div>
            <Field htmlFor="s-new-cat" label="Название" error={fieldErrors["new-category"]}>
              <Input
                id="s-new-cat"
                type="text"
                maxLength={80}
                placeholder="напр. Паром"
                value={newCategoryName}
                invalid={fieldErrors["new-category"] != null}
                onChange={(e) => {
                  clearFieldError("new-category");
                  setNewCategoryName(e.target.value);
                }}
              />
            </Field>
            <label className={styles.check} htmlFor="s-new-cat-alc">
              <input
                id="s-new-cat-alc"
                type="checkbox"
                checked={newCategoryAlcohol}
                onChange={(e) => setNewCategoryAlcohol(e.target.checked)}
              />
              Со счёта можно пить
            </label>
            <Field htmlFor="s-new-cat-kind" label="Тип расходов">
              <Select
                id="s-new-cat-kind"
                value={newCategoryKind}
                onChange={(e) => setNewCategoryKind(e.target.value as CategoryKindT)}
              >
                {CATEGORY_KINDS.map((k) => (
                  <option key={k.value} value={k.value}>
                    {k.label}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="t-caption">
              «Бронь с предоплатой» добавляет в форму расхода цену, срок и «внести остаток»;
              «жильё» — ещё и даты заезда, адрес и возвратный залог. Тип можно поменять потом —
              пока по категории нет броней.
            </div>
            <div className={styles.actions}>
              <Button
                size="sm"
                variant="primary"
                disabled={busy}
                onClick={() => {
                  if (requireText("new-category", newCategoryName, BLANK_CATEGORY_NAME)) {
                    addCategory.mutate();
                  }
                }}
              >
                Добавить категорию
              </Button>
            </div>
          </div>
        </Card>
      </section>

      {/* ── 4. Account (Ф4) ─────────────────────────────────────────────────── */}
      {/* The theme switch USED to live here, parked rather than owned: it is a property of this
          device and the person holding it, and trip settings was simply the only settings surface
          that existed. Ф4 built the profile, so it moved there — and this row is the other half of
          that move: the brief asks for the profile to be reachable from trip settings too, and a
          preference that silently relocates with no signpost is just a lost setting. */}
      <section className={styles.block}>
        <div className="section-label">
          <h2 className="t-heading">Аккаунт</h2>
        </div>
        <Card>
          <Link className={`row ${styles.profileRow}`} to="/profile">
            <div className="row-main">
              <div className="row-title">Профиль</div>
              <div className="row-sub">Имя, фото, тема оформления и выход</div>
            </div>
            <Icon name="chevron-right" size={18} />
          </Link>
        </Card>
      </section>

      {/* «Убрать» used to fire on the tap itself. On a phone, in a taverna, that is one mis-tap
          between a full roster and an empty one — and an empty roster is not cosmetic: the expense
          form has nobody to charge. The server refuses to remove anyone the ledger already names
          (PERSON_IN_LEDGER), so the taps that DO go through are exactly the ones nothing else
          would have caught. No reason field here, per the note at the top of this file: the
          question a confirm asks is «точно?», not «почему?». */}
      <Sheet
        open={personPendingRemoval != null}
        onClose={() => {
          if (!removePerson.isPending) setPersonPendingRemoval(null);
        }}
        aria-labelledby="ts-remove-person-title"
      >
        {/* The name is in the BODY, in the nominative, and not in the heading. «Убрать {name} из
            поездки?» needs the accusative — «Убрать Женю», not «Убрать Женя» — and the roster
            stores one string typed by a human, with no case machinery anywhere in the app. This
            screen already solves that class of problem the same way: «платит за себя» exists
            because «за него платит» was rendering under women's names. */}
        <h2 className="t-title" id="ts-remove-person-title">
          Убрать участника из поездки?
        </h2>
        <p className={styles.sheetBody}>
          <strong>{personPendingRemoval?.display_name}</strong> больше не появится в формах новых
          расходов. Уже записанные расходы, доли и балансы не изменятся. Если ошиблись — добавьте
          заново в списке ниже.
        </p>
        {error ? (
          <div className={styles.sheetBanner}>
            <Banner kind="error">{error}</Banner>
          </div>
        ) : null}
        <div className={styles.sheetActions}>
          <Button
            variant="danger"
            block
            disabled={removePerson.isPending}
            onClick={() => {
              if (personPendingRemoval) removePerson.mutate(personPendingRemoval.id);
            }}
          >
            {/* «Убрать из поездки», not a bare «Убрать»: every roster row behind the scrim carries
                that exact word, and two controls with one name is how a confirm gets tapped for
                the thing that opened it (the same rule ReceiptPanel's detach sheet records). */}
            {removePerson.isPending ? "Убираем…" : "Убрать из поездки"}
          </Button>
          <Button
            variant="ghost"
            block
            disabled={removePerson.isPending}
            onClick={() => setPersonPendingRemoval(null)}
          >
            Отмена
          </Button>
        </div>
      </Sheet>

      {toast ? (
        <Toast kind="success" onDismiss={() => setToast(null)}>
          {toast}
        </Toast>
      ) : null}
    </AppShell>
  );
}

export default TripSettingsPage;
