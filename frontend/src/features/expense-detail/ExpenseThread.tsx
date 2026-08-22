// ExpenseThread.tsx — «Обсуждение»: the card's mini-chat and its one pinned reminder (Ф6, Ж2).
//
// The first thing in this product that is not money, and it earns its place for a specific reason:
// the facts a group needs about a booked villa — the check-out time, where the keys go, that the
// deposit was handed over in cash — have nowhere else to live. They are not an audit reason (that
// explains a correction), not a bill title, and not a note on a split. Before this they lived in a
// chat app where nobody could find them next to the booking they were about.
//
// THE PIN is what turns a message into a reminder. A long-press on the bubble (touch) or the bell
// button beside it (mouse and keyboard, always visible to a screen reader) opens a date+time, and
// from that moment the message rides at the top of the thread AND as a banner on everyone's
// balances screen. Both routes exist because a long-press is invisible to anyone without a
// touchscreen, so it can never be the only way to reach a feature. Exactly one pin per expense,
// server-enforced by a partial unique index — two banners for one booking is a state the balances
// screen has no layout for.
//
// REALTIME, honestly: Ф5's live-list mechanism is not in this branch, so the thread POLLS while the
// card is open (`refetchInterval`) and stops the moment it is not. That is the fallback the brief
// itself names, and it is stated here rather than dressed up: a message from another member shows
// up within a few seconds, not instantly.

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { listMessages, pinMessage, postMessage } from "../../api/expenses";
import { queryKeys } from "../../api/queryKeys";
import { toUiError } from "../../lib/errors";
import { Avatar, Banner, Button, Icon, Input, Sheet, Skeleton } from "../../components";
import type { ExpenseMessageT, PersonT } from "../../api/dto";

/** How often an OPEN card re-reads the thread. Long enough not to hammer, short enough to feel live. */
const POLL_MS = 8000;

export interface ExpenseThreadProps {
  expenseId: number;
  tripId: number;
  persons: PersonT[];
}

/** «21.08, 14:02» — the bubble's timestamp. A real instant, so `new Date` is correct here. */
function messageTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${dd}.${mm}, ${hh}:${mi}`;
}

/** «26.08 в 9:00» — how the pin states when it will surface. */
function pinWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return `${dd}.${mm} в ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** An ISO instant → the `datetime-local` input's `YYYY-MM-DDTHH:mm`, in LOCAL time. */
function toLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(
    d.getMinutes(),
  )}`;
}

/** Tomorrow at 09:00 local — the default a pin opens with (the mockup's «напомнит … в 9:00»). */
function defaultPinAt(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return toLocalInput(d);
}

export function ExpenseThread({ expenseId, tripId, persons }: ExpenseThreadProps) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pinTarget, setPinTarget] = useState<ExpenseMessageT | null>(null);
  const [pinAt, setPinAt] = useState(defaultPinAt());
  // The long-press timer. A ref, not state: it must survive re-renders without causing one, and a
  // stale timer firing after the finger lifts is exactly how a scroll becomes an accidental pin.
  const pressTimer = useRef<number | null>(null);

  const query = useQuery({
    queryKey: queryKeys.messages(tripId, expenseId),
    queryFn: () => listMessages(expenseId),
    enabled: Number.isFinite(expenseId),
    // See the header: polling is the honest fallback for Ф5's live mechanism.
    refetchInterval: POLL_MS,
  });

  const messages = query.data ?? [];
  const pinned = messages.find((m) => m.pin_at !== null) ?? null;
  // The pinned message is shown ONCE, in the banner — a pin that also sits in the list is the same
  // sentence twice, and the banner exists precisely to lift it out of the scroll (Ж2 shows the pin
  // above two bubbles, not above three). The COUNT still says «3 сообщения»: the pin is a message,
  // it has just been promoted.
  const bubbles = messages.filter((m) => m.pin_at === null);
  const byId = new Map(persons.map((p) => [p.id, p]));

  const send = useMutation({
    mutationFn: (text: string) => postMessage(expenseId, text),
    onSuccess: async () => {
      setDraft("");
      await queryClient.invalidateQueries({ queryKey: queryKeys.messages(tripId, expenseId) });
    },
    onError: (e) => {
      const ui = toUiError(e);
      setError(
        ui.kind === "forbidden"
          ? "У вас нет доступа к этой поездке."
          : "Сообщение не отправилось. Текст сохранён — попробуйте ещё раз.",
      );
    },
  });

  const pin = useMutation({
    mutationFn: (args: { messageId: number; at: string | null }) =>
      pinMessage(expenseId, args.messageId, args.at),
    onSuccess: async () => {
      setPinTarget(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.messages(tripId, expenseId) }),
        // The pin becomes a banner on the balances screen the moment its day comes, so the
        // reminders read has to know about it.
        queryClient.invalidateQueries({ queryKey: queryKeys.reminders(tripId) }),
      ]);
    },
    onError: () => setError("Не удалось закрепить. Попробуйте ещё раз."),
  });

  // Clean up a pending long-press if the component unmounts mid-press (navigating away while
  // holding a bubble would otherwise fire the timer against a dead component).
  useEffect(() => () => {
    if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
  }, []);

  function startPress(message: ExpenseMessageT) {
    if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
    pressTimer.current = window.setTimeout(() => openPin(message), 500);
  }
  function endPress() {
    if (pressTimer.current !== null) window.clearTimeout(pressTimer.current);
    pressTimer.current = null;
  }
  function openPin(message: ExpenseMessageT) {
    endPress();
    setPinTarget(message);
    setPinAt(message.pin_at ? toLocalInput(new Date(message.pin_at)) : defaultPinAt());
  }

  function submit() {
    setError(null);
    const text = draft.trim();
    if (!text) return;
    send.mutate(text);
  }

  return (
    <section className="card thread-panel" aria-label="Обсуждение">
      <div className="thread-head">
        <h3 className="t-heading" style={{ fontSize: 17 }}>
          Обсуждение
        </h3>
        <span className="t-caption">
          {query.isLoading ? "" : `${messages.length} ${messagesWord(messages.length)}`}
        </span>
      </div>

      {/* The pin rides above the thread, always visible, whether or not its day has come. */}
      {pinned ? (
        <div className="thread-pin">
          <Icon name="bell" size={16} className="thread-pin-ico" />
          <span className="thread-pin-body">
            <b>{pinned.text}</b>
            <span className="t-caption">
              {pinned.author_name ? `закрепил ${pinned.author_name} · ` : ""}
              напомнит всем {pinWhen(pinned.pin_at as string)}
            </span>
          </span>
          {/* Two controls, because the pin has two things you might want to do to it: move the
              day it fires, or take it down. «Изменить» reopens the same sheet the bell opens. */}
          <Button
            as="button"
            variant="ghost"
            size="sm"
            onClick={() => openPin(pinned)}
            disabled={pin.isPending}
          >
            Изменить
          </Button>
          <Button
            as="button"
            variant="ghost"
            size="sm"
            onClick={() => pin.mutate({ messageId: pinned.id, at: null })}
            disabled={pin.isPending}
          >
            Снять
          </Button>
        </div>
      ) : null}

      {query.isLoading ? (
        <div className="thread-body">
          <Skeleton width="70%" height={38} radius={12} />
          <Skeleton width="55%" height={38} radius={12} />
        </div>
      ) : query.isError ? (
        <div className="thread-body">
          <Banner kind="error" title="Обсуждение не загрузилось">
            Проверьте соединение — остальная карточка работает.
          </Banner>
        </div>
      ) : bubbles.length === 0 && !pinned ? (
        <p className="thread-empty t-caption">
          Пока тихо. Здесь удобно держать то, что нужно всем: во сколько выезд, где ключи, кто с
          хозяином на связи.
        </p>
      ) : (
        <ul className="thread-body">
          {bubbles.map((message) => {
            const person =
              message.author_person != null ? byId.get(message.author_person) : undefined;
            const name = message.author_name ?? person?.display_name ?? "Участник";
            return (
              <li
                key={message.id}
                className="thread-msg"
                onTouchStart={() => startPress(message)}
                onTouchEnd={endPress}
                onTouchMove={endPress}
              >
                <Avatar
                  size="sm"
                  payer={person ? person.settled_by === null : false}
                  personId={message.author_person ?? undefined}
                  aria-hidden="true"
                >
                  {name.slice(0, 2)}
                </Avatar>
                <div className="thread-bubble">
                  <span className="thread-meta">
                    {name} · {messageTime(message.created_at)}
                  </span>
                  <span className="thread-text">{message.text}</span>
                </div>
                {/* The keyboard/desktop route to the same action the long-press provides. A
                    long-press is invisible to anyone not using a touchscreen, so it can never be
                    the only way to reach a feature. */}
                <button
                  type="button"
                  className="thread-pin-btn"
                  aria-label={
                    message.pin_at ? "Изменить напоминание" : "Закрепить напоминанием"
                  }
                  onClick={() => openPin(message)}
                >
                  <Icon name="bell" size={15} />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {error ? (
        <div className="thread-body">
          <Banner kind="error" title="Не отправилось">
            {error}
          </Banner>
        </div>
      ) : null}

      <div className="thread-compose">
        <Input
          type="text"
          aria-label="Написать сообщение"
          placeholder="Написать…"
          maxLength={1000}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <button
          type="button"
          className="thread-send"
          aria-label="Отправить"
          onClick={submit}
          disabled={send.isPending || !draft.trim()}
        >
          <Icon name="send" size={17} />
        </button>
      </div>

      {/* The pin sheet: one datetime, one confirm. */}
      <Sheet
        open={pinTarget !== null}
        onClose={() => setPinTarget(null)}
        aria-labelledby="pinTitle"
      >
        <div className="stack-3" style={{ padding: "var(--sp-2) 0" }}>
          <div>
            <h2 className="t-heading" id="pinTitle" style={{ fontSize: 18 }}>
              Закрепить напоминанием
            </h2>
            <p className="t-caption" style={{ marginTop: "var(--sp-2)" }}>
              «{pinTarget?.text}» — в назначенный день покажем баннером на Балансах у всех
              участников.
            </p>
          </div>
          <label className="field">
            <span className="label">Когда напомнить</span>
            <input
              type="datetime-local"
              className="input"
              value={pinAt}
              onChange={(e) => setPinAt(e.target.value)}
            />
          </label>
          <div style={{ display: "flex", gap: "var(--sp-2)" }}>
            <Button
              type="button"
              variant="ghost"
              block
              onClick={() => setPinTarget(null)}
              disabled={pin.isPending}
            >
              Отмена
            </Button>
            <Button
              type="button"
              variant="primary"
              block
              disabled={pin.isPending || !pinAt}
              onClick={() => {
                if (!pinTarget) return;
                // `datetime-local` gives a LOCAL wall-clock string with no zone. `new Date(...)`
                // reads it as local — which is what the user meant — and `toISOString` hands the
                // server the corresponding instant. Skipping that round-trip and posting the raw
                // string would make «9:00» mean 9:00 UTC for a phone in Athens.
                pin.mutate({ messageId: pinTarget.id, at: new Date(pinAt).toISOString() });
              }}
            >
              {pin.isPending ? "Закрепляем…" : "Закрепить"}
            </Button>
          </div>
        </div>
      </Sheet>
    </section>
  );
}

/** «N сообщение/сообщения/сообщений». */
function messagesWord(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return "сообщение";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "сообщения";
  return "сообщений";
}

export default ExpenseThread;
