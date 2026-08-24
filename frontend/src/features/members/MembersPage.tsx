// MembersPage.tsx — «Участники и приглашения» at /trips/:tripId/members (MEMBER-02).
//
// The screen that turns a single-operator ledger into a group one. It does three jobs that were
// previously impossible from the UI:
//
//   1. CLAIM — "this participant is me". Guided setup creates every Person unlinked, and the
//      balances hero resolves the viewer as `persons.find(p => p.user === userId)`, so before
//      this the personal «Ваш баланс» card could never render for anyone, ever.
//   2. INVITE — mint a single-use link bound to a specific participant, so the invitee lands
//      already resolved to their own row.
//   3. REVOKE — an audited soft-delete with a required reason, like every other removal here.
//
// The minted token is shown ONCE, in the response to creating it. There is no "show me that link
// again" affordance because there is nothing to show: the server stores only its SHA-256. If the
// inviter loses it they mint a new one, which is also the safer default.

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { createInvitation, listInvitations, revokeInvitation } from "../../api/invitations";
import { claimPerson } from "../../api/trips";
import { queryKeys } from "../../api/queryKeys";
import type { PersonT } from "../../api/dto";
import { useActiveTrip } from "../../app/ActiveTripProvider";
import { tripHrefFor } from "../../lib/tripNav";
import { useShoppingBadge } from "../shopping/useShoppingBadge";
import { useSession } from "../../app/SessionProvider";
import { domainMessage, toUiError } from "../../lib/errors";
import { participantsWord } from "../../lib/plural";
import { useLogout } from "../../lib/useLogout";
import { AppShell, Avatar, Banner, Button, Card, Row, Skeleton, Tag, Toast } from "../../components";
import styles from "./MembersPage.module.css";


const CLAIM_TOAST = "Отмечено — теперь виден ваш личный баланс";
const INVITE_TOAST = "Приглашение создано";
const REVOKE_TOAST = "Приглашение отозвано";
const NETWORK_ERROR = "Сервер не ответил. Попробуйте ещё раз.";
const CLAIM_TAKEN = "Этого участника уже занял другой аккаунт.";
const ALREADY_LINKED = "Вы уже отмечены как другой участник в этой поездке.";
const COPY_FAILED = "Не удалось скопировать — выделите ссылку и скопируйте вручную.";
/**
 * What an UNMAPPED domain rejection says here.
 *
 * Never `ui.detail`: that is the server's own sentence — English, and for the money codes with the
 * amounts printed in raw minor units. This screen's three writes (claim / invite / revoke) are all
 * audited state changes on the roster, so a refusal that has no entry in `DOMAIN_MESSAGES` yet is
 * best described by what the user should DO, in their own language. An unmapped code is a line to
 * add to that map, not a licence to print the raw text.
 */
const ACTION_REFUSED = "Действие не выполнено — обновите страницу и попробуйте ещё раз.";


/** Absolute link for sharing — the invite path is a FRONTEND route on this same origin. */
function shareUrl(invitePath: string): string {
  return `${window.location.origin}${invitePath}`;
}

export function MembersPage() {
  const {
    tripId,
    trip,
    persons,
    currency,
    isLoading,
    // THE ROSTER'S OWN FAILURE. This screen used to read only `persons`, and a failed
    // GET /api/persons/ hands it the same `[]` an empty trip does — so a 500 was rendered as
    // three confident statements about a roster nobody had seen: «все участники уже заняты»,
    // «0 участников», «все участники уже привязаны к аккаунтам». For the reader this screen is
    // FOR — an invitee looking for their own row — that reads as «there is no row for you», it
    // reads final, and it offered no retry.
    isError: rosterFailed,
    retry: retryRoster,
    isRetrying: rosterRetrying,
  } = useActiveTrip();
  const { user } = useSession();
  const queryClient = useQueryClient();
  const signOut = useLogout();
  // Ф5 — the «Покупки» nav cell carries the number of unbought rows, and it has to move while
  // someone else is shopping, so it is a query rather than a prop threaded from anywhere.
  const badges = useShoppingBadge(tripId);

  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [freshLink, setFreshLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const me: PersonT | undefined = user ? persons.find((p) => p.user === user.id) : undefined;
  const unclaimed = persons.filter((p) => p.user === null);

  const invites = useQuery({
    queryKey: queryKeys.invitations(tripId),
    queryFn: () => listInvitations(tripId),
    enabled: Number.isFinite(tripId),
  });

  function handleError(e: unknown) {
    const ui = toUiError(e);
    if (ui.kind === "domain" && ui.code === "PERSON_ALREADY_CLAIMED") return setError(CLAIM_TAKEN);
    if (ui.kind === "domain" && ui.code === "USER_ALREADY_LINKED") return setError(ALREADY_LINKED);
    if (ui.kind === "domain") return setError(domainMessage(ui.code, ACTION_REFUSED));
    setError(NETWORK_ERROR);
  }

  const claim = useMutation({
    mutationFn: (personId: number) => claimPerson(personId),
    onSuccess: async () => {
      // The roster drives the balances hero, so both caches must re-read.
      //
      // NOT `invalidateLedger`: a claim moves no money, and history/reports resolve their names
      // from the roster CLIENT-side, so neither can have gone stale. `reminders` is the one
      // ledger-adjacent read that can: compute_trip_reminders builds its author map from the
      // trip's persons that HAVE a user (`name_by_user`), so a reminder pinned by this account
      // before the claim comes back with `pinned_by: null` and the banner drops its
      // "закрепил <name>" clause until something else evicts the key.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.persons(tripId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.balances(tripId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.reminders(tripId) }),
      ]);
      setError(null);
      setToast(CLAIM_TOAST);
    },
    onError: handleError,
  });

  const invite = useMutation({
    mutationFn: (personId: number | null) => createInvitation(tripId, personId),
    onSuccess: async (created) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.invitations(tripId) });
      setError(null);
      setCopied(false);
      setFreshLink(shareUrl(created.invite_path));
      setToast(INVITE_TOAST);
    },
    onError: handleError,
  });

  const revoke = useMutation({
    mutationFn: (id: number) => revokeInvitation(tripId, id, "отозвано владельцем поездки"),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.invitations(tripId) });
      setError(null);
      setToast(REVOKE_TOAST);
    },
    onError: handleError,
  });

  async function copyLink(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      // Clipboard is unavailable over plain http and in some in-app browsers — say so instead of
      // failing silently; the link is on screen and selectable either way.
      setError(COPY_FAILED);
    }
  }

  return (
    <AppShell
      active="trips"
      title="Участники"
      subtitle={trip?.name ? `Кто едет и кого позвать — ${trip.name}` : "Кто едет и кого позвать"}
      tripName={trip?.name}
      currency={currency || undefined}
      tripMeta={currency ? `${currency} · ${persons.length} ${participantsWord(persons.length)}` : undefined}
      accountName="Аккаунт"
      accountEmail={user?.email}
      hrefFor={tripHrefFor(tripId)}
      badges={badges}
      settingsHref={`/trips/${tripId}/settings`}
      onLogout={signOut.run}
    >
      {error ? <Banner kind="error">{error}</Banner> : null}

      {/* The roster is this screen's subject, not a decoration on it — so when it fails to arrive,
          say so once at the top and offer the retry, instead of letting three separate cards
          describe an empty array as a fact about the trip. */}
      {rosterFailed ? (
        <Banner
          kind="error"
          title="Участники не загрузились"
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={retryRoster}
              disabled={rosterRetrying}
            >
              {rosterRetrying ? "Обновляю…" : "Повторить"}
            </Button>
          }
        >
          Список участников не пришёл — это не значит, что их нет. Ничего не потеряно.
        </Banner>
      ) : null}

      {/* ── 1. Who am I ─────────────────────────────────────────────────────── */}
      <section className={styles.block}>
        <div className="section-label">
          <h2 className="t-heading">Кто вы</h2>
        </div>
        <Card>
          {me ? (
            <div className="card-pad">
              Вы — <b>{me.display_name}</b>
            </div>
          ) : isLoading ? (
            // Saying «все участники уже заняты» before the roster has arrived tells a brand-new
            // invitee the exact opposite of the truth, on the one screen whose whole job is to let
            // them claim their row — and it reads as final, so they stop.
            <div className="card-pad t-caption" role="status" aria-live="polite">
              Загружаем участников…
            </div>
          ) : rosterFailed ? (
            // …and the same sentence over a FAILED roster is the identical lie, just louder: the
            // banner above owns the failure, this card only refuses to claim anything about a list
            // it has not seen.
            <div className="card-pad t-caption">
              Пока список не загрузится, отметить себя нельзя.
            </div>
          ) : persons.length === 0 ? (
            // `unclaimed.length === 0` is true for BOTH «every row is taken» and «there are no
            // rows» — opposite facts, one condition. An empty roster gets its own sentence, and
            // points at the screen that can fix it.
            <div className="card-pad">
              В поездке пока нет участников — добавьте их в настройках поездки, и тогда сможете
              отметить, кто из них вы.
            </div>
          ) : unclaimed.length === 0 ? (
            <div className="card-pad">
              Все участники уже заняты. Если среди них есть вы — попросите владельца поездки
              добавить вас отдельно.
            </div>
          ) : (
            <>
              <div className="card-pad">
                Отметьте, кто вы в этой поездке — тогда на экране балансов появится ваш личный
                итог.
              </div>
              {unclaimed.map((p) => (
                <Row
                  key={p.id}
                  // Ф4 §P3 lists «участники» among the cascade surfaces and this screen had no
                  // avatars at all — which made it the one roster where you could not tell people
                  // apart at a glance, on the screen whose whole job is «кто из них я».
                  leading={<Avatar size="sm" name={p.display_name} personId={p.id} />}
                  title={p.display_name}
                  trailing={
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => claim.mutate(p.id)}
                      disabled={claim.isPending}
                    >
                      Это я
                    </Button>
                  }
                />
              ))}
            </>
          )}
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
          {/* An empty <Card> is not a reading. Whatever the reason the list is empty, the card
              says which reason it is rather than presenting a blank frame under «0 участников». */}
          {persons.length === 0 ? (
            <div className="card-pad t-caption">
              {isLoading
                ? "Загружаем участников…"
                : rosterFailed
                  ? "Список не загрузился."
                  : "Участников пока нет."}
            </div>
          ) : null}
          {persons.map((p) => (
            <Row
              key={p.id}
              leading={<Avatar size="sm" name={p.display_name} personId={p.id} />}
              title={p.display_name}
              trailing={
                p.user === null ? (
                  <Tag>без аккаунта</Tag>
                ) : p.user === user?.id ? (
                  <Tag>это вы</Tag>
                ) : (
                  <Tag>с аккаунтом</Tag>
                )
              }
            />
          ))}
        </Card>
      </section>

      {/* ── 3. Invitations ──────────────────────────────────────────────────── */}
      <section className={styles.block}>
        <div className="section-label">
          <h2 className="t-heading">Приглашения</h2>
        </div>

        {freshLink ? (
          <Banner
            kind="info"
            title="Ссылка готова — скопируйте её сейчас"
            action={
              <Button size="sm" variant="secondary" onClick={() => copyLink(freshLink)}>
                {copied ? "Скопировано" : "Копировать"}
              </Button>
            }
          >
            <code className={styles.link}>{freshLink}</code>
            <br />
            Ссылка одноразовая и показывается только один раз — сервер её не хранит.
          </Banner>
        ) : null}

        <Card>
          <div className="card-pad">
            Создайте ссылку для участника — тот, кто её откроет, зарегистрируется и сразу
            увидит свой баланс.
          </div>
          {/* Same trap as the «Кто вы» card, and it used to answer it the same wrong way: an empty
              `unclaimed` means «everyone is linked» ONLY when the roster is known and non-empty.
              While it is loading, failed, or genuinely empty there is simply nobody to invite yet,
              and each of those is a different sentence. */}
          {isLoading ? (
            <div className="card-pad t-caption">Загружаем участников…</div>
          ) : rosterFailed ? (
            <div className="card-pad t-caption">
              Пока список участников не загрузится, приглашать некого.
            </div>
          ) : persons.length === 0 ? (
            <div className="card-pad t-caption">
              Приглашать пока некого: в поездке нет участников.
            </div>
          ) : unclaimed.length === 0 ? (
            <div className="card-pad t-caption">Все участники уже привязаны к аккаунтам.</div>
          ) : (
            unclaimed.map((p) => (
              <Row
                key={p.id}
                title={p.display_name}
                trailing={
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => invite.mutate(p.id)}
                    disabled={invite.isPending}
                  >
                    Пригласить
                  </Button>
                }
              />
            ))
          )}
        </Card>

        <div className={styles.pending}>
          {invites.isLoading ? (
            <Skeleton />
          ) : invites.isError ? (
            <Banner kind="error" action={<Button size="sm" variant="secondary" onClick={() => invites.refetch()}>Повторить</Button>}>
              Не удалось загрузить приглашения.
            </Banner>
          ) : invites.data && invites.data.length > 0 ? (
            <Card>
              {invites.data.map((inv) => (
                <Row
                  key={inv.id}
                  title={inv.person_display_name ?? "Без участника"}
                  sub={`действует до ${new Date(inv.expires_at).toLocaleDateString("ru-RU")}`}
                  trailing={
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => revoke.mutate(inv.id)}
                      disabled={revoke.isPending}
                    >
                      Отозвать
                    </Button>
                  }
                />
              ))}
            </Card>
          ) : (
            <p className="t-caption">Непринятых приглашений нет.</p>
          )}
        </div>
      </section>

      {toast ? <Toast kind="success" onDismiss={() => setToast(null)}>{toast}</Toast> : null}
    </AppShell>
  );
}

export default MembersPage;
