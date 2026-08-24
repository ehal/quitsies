// InvitePage.tsx — the PUBLIC invite screen at /invite/:token (MEMBER-02).
//
// The one screen a person may reach having never used the app, while logged out, from a link in
// a group chat. Three things follow from that:
//
//   1. It lives in the PUBLIC route block, NOT under ProtectedRoute. Inside the protected subtree
//      a logged-out visitor would be bounced to /login with `replace`, which destroys the token
//      in the history entry — the link would be unusable exactly once, silently.
//   2. The logged-out path reuses the existing ?next= round trip (AuthPage.safeNext): we send the
//      visitor to /register?next=/invite/<token>, and they land back here authenticated. No new
//      routing machinery, and the open-redirect guard is already written and tested.
//   3. Every failure of the preview is the SAME server code (INVITATION_INVALID) whether the link
//      is unknown, revoked, expired or already used — the endpoint refuses to be an oracle. So the
//      UI renders ONE honest "this link no longer works" state instead of pretending to know which.

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router-dom";

import { acceptInvitation, previewInvitation } from "../../api/invitations";
import { queryKeys } from "../../api/queryKeys";
import { useSession } from "../../app/SessionProvider";
import { toUiError } from "../../lib/errors";
import { Banner, BrandLockup, Button, Skeleton } from "../../components";
import styles from "./InvitePage.module.css";

const DEAD_LINK_TITLE = "Ссылка больше не действует";
const DEAD_LINK_BODY =
  "Приглашение могло быть отозвано, уже использовано или просрочено. Попросите новую ссылку.";
const NETWORK_ERROR = "Не удалось связаться с сервером. Проверьте связь и попробуйте ещё раз.";
const ALREADY_MEMBER = "Вы уже участник этой поездки.";
const MAYBE_JOINED_TITLE = "Проверьте список поездок";
const MAYBE_JOINED_BODY =
  "Первая попытка не получила ответа, а сейчас сервер говорит, что ссылка уже использована — " +
  "возможно, вы уже присоединились ею сами. Откройте список поездок и посмотрите, появилась ли " +
  "поездка, прежде чем просить новую ссылку.";

/**
 * True only when the SERVER rejected the token. Every invalidity — revoked, expired, already
 * used, never existed — collapses to the single INVITATION_INVALID code on purpose (so the
 * endpoint cannot be used as an oracle), and that 400 is the ONLY answer that means the link is
 * dead. A 5xx, a throttle or a dropped connection says nothing about the invitation.
 */
function isDeadLink(error: unknown): boolean {
  const ui = toUiError(error);
  return ui.kind === "domain" || ui.kind === "fields";
}

export function InvitePage() {
  const { token = "" } = useParams<{ token: string }>();
  const { user, isLoading: sessionLoading } = useSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState<"dead" | "already" | "network" | "maybe-joined" | null>(
    null,
  );
  // A PREVIOUS ATTEMPT WHOSE ANSWER NEVER CAME BACK. `acceptInvitation` is not retried
  // automatically, so the only way a second POST goes out is a human tapping again — and the only
  // reason to tap again is the network banner. That makes this flag an exact record of "a write
  // may already have committed under this token", which is the one thing that changes what a
  // subsequent refusal MEANS. It is deliberately not cleared by a successful-looking anything:
  // only an answer that settles the question (a 200, or ALREADY_MEMBER) ends the ambiguity.
  const [answerLost, setAnswerLost] = useState(false);

  const preview = useQuery({
    queryKey: queryKeys.invitePreview(token),
    queryFn: () => previewInvitation(token),
    enabled: Boolean(token),
    // An invalid token is a settled fact, not a transient failure — retrying would just burn the
    // shared `invitation` throttle scope and delay the honest answer.
    retry: false,
  });

  const accept = useMutation({
    mutationFn: () => acceptInvitation(token),
    onSuccess: async (trip) => {
      // The trip list gains a row and the roster gains a claimed person (the server links the
      // invited Person to this account), so both caches are stale. `me` is untouched.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.trips() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.persons(trip.id) }),
      ]);
      navigate(`/trips/${trip.id}/balances`, { replace: true });
    },
    onError: (e) => {
      const ui = toUiError(e);
      if (ui.kind === "domain" && ui.code === "INVITATION_ALREADY_MEMBER") {
        setAnswerLost(false);
        setFailure("already");
        return;
      }
      if (ui.kind === "domain" || ui.kind === "conflict") {
        // A REFUSED TOKEN AFTER A LOST ANSWER IS NOT NEWS ABOUT THE LINK — it is very likely news
        // about the FIRST tap. `accept_invitation` stamps `accepted_at` inside the same
        // transaction as the Membership, and `resolve_invitation` checks that stamp BEFORE the
        // already-member branch, so a write that committed and lost its response answers the
        // repeat with the same INVITATION_INVALID an expired link gets. The screen cannot tell
        // those apart, and «Ссылка больше не действует» told a person who had just become a
        // member to go and ask for a link they do not need. So it stops asserting and names the
        // one action that settles it — the trip list, where the answer actually is.
        setFailure(answerLost ? "maybe-joined" : "dead");
        return;
      }
      // A 5xx or a dropped connection: from here, indistinguishable from a write that committed
      // and whose answer never arrived. Remember that, because it changes what the NEXT refusal
      // means (above).
      setAnswerLost(true);
      setFailure("network");
    },
  });

  const nextParam = encodeURIComponent(`/invite/${token}`);

  return (
    <div className={styles.wrap}>
      {/* Ф1 §1 — the invite landing is the first thing a person sees who has never used the app,
          and it used to open with a bare card that named someone else's trip. The sign says whose
          app they have been sent to before they decide whether to join it. */}
      <div className={styles.brand}>
        <BrandLockup />
      </div>
      <section className={`card ${styles.card}`}>
        <div className="card-pad">
          {preview.isLoading || sessionLoading ? (
            <>
              <Skeleton />
              <Skeleton />
            </>
          ) : preview.isError ? (
            // Only a REJECTED token means the link is dead. A 5xx, a throttle or a dropped
            // connection says nothing about the invitation — and telling someone their link is
            // expired when it is not is the one error here that cannot be recovered from, because
            // they will not try again and the inviter cannot re-send what they never saw fail.
            isDeadLink(preview.error) ? (
              <Banner kind="error" title={DEAD_LINK_TITLE}>
                {DEAD_LINK_BODY}
              </Banner>
            ) : (
              <Banner
                kind="error"
                title="Не удалось открыть приглашение"
                action={
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => preview.refetch()}
                    disabled={preview.isFetching}
                  >
                    {preview.isFetching ? "Пробую…" : "Повторить"}
                  </Button>
                }
              >
                Сервер не ответил. Ссылка, скорее всего, в порядке — проверьте соединение и
                попробуйте ещё раз.
              </Banner>
            )
          ) : preview.data ? (
            <>
              <p className={styles.kicker}>Вас приглашают в поездку</p>
              <h1 className={styles.tripName}>{preview.data.trip_name}</h1>
              {preview.data.person_display_name ? (
                <p className={styles.slot}>
                  Вы будете участвовать как <b>{preview.data.person_display_name}</b>
                </p>
              ) : (
                <p className={styles.slot}>
                  Участника выберете сами после того, как присоединитесь.
                </p>
              )}

              {failure === "already" ? (
                <Banner
                  kind="info"
                  action={
                    <Button as="a" href="/trips" variant="secondary" size="sm">
                      К поездкам
                    </Button>
                  }
                >
                  {ALREADY_MEMBER}
                </Banner>
              ) : failure === "dead" ? (
                <Banner kind="error" title={DEAD_LINK_TITLE}>
                  {DEAD_LINK_BODY}
                </Banner>
              ) : failure === "maybe-joined" ? (
                <Banner
                  kind="info"
                  title={MAYBE_JOINED_TITLE}
                  action={
                    <Button as="a" href="/trips" variant="secondary" size="sm">
                      К поездкам
                    </Button>
                  }
                >
                  {MAYBE_JOINED_BODY}
                </Banner>
              ) : failure === "network" ? (
                <Banner kind="error">{NETWORK_ERROR}</Banner>
              ) : null}

              <div className={styles.actions}>
                {user ? (
                  <Button
                    block
                    onClick={() => {
                      setFailure(null);
                      accept.mutate();
                    }}
                    disabled={accept.isPending}
                  >
                    {accept.isPending ? "Присоединяюсь…" : "Присоединиться"}
                  </Button>
                ) : (
                  <>
                    {/* The token rides along in ?next= so registration returns here, still valid. */}
                    <Button as="a" href={`/register?next=${nextParam}`} block>
                      Зарегистрироваться и присоединиться
                    </Button>
                    <Link className="btn btn-secondary btn-block" to={`/login?next=${nextParam}`}>
                      У меня уже есть аккаунт
                    </Link>
                  </>
                )}
              </div>

              {/* THE SINGLE-USE RULE, STATED THE WAY THE SERVER ACTUALLY ENFORCES IT. What spends an
                  invitation is ACCEPTING it: `accept_invitation` stamps `accepted_at`, and that is the
                  only write that makes `resolve_invitation` refuse the token afterwards. Signing in and
                  registering do not touch the row at all. This line used to say the link "stops working
                  after you log in" — while both buttons directly above it send the visitor to do exactly
                  that, with the token in `?next=`. It frightened people away from the one action the
                  screen offers, over something that never happens. (A link also lapses on its own after
                  `INVITATION_TTL`; the dead-link banner above already names that case.) */}
              <p className={styles.foot}>
                Ссылка одноразовая: она перестанет работать, когда по ней присоединятся к поездке.
                {user ? null : " Вход и регистрация её не расходуют — вы вернётесь сюда."}
              </p>
            </>
          ) : null}
        </div>
      </section>
    </div>
  );
}

export default InvitePage;
