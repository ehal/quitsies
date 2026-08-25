// ProfilePage.tsx — the account screen (route /profile, Ф4 §P1).
//
// It closes the last two holes the audit left on mobile: there was no way to sign out (the group's
// workaround was sharing one login), and there was nowhere for anything that belongs to the PERSON
// rather than to a trip. The theme switch moves here from trip settings for exactly that reason —
// it was parked there because trip settings was the only settings surface that existed, and a
// per-device preference living under «Настройки поездки» reads as a promise it never made.
//
// «Сменить пароль» ARRIVED WITH ITS FLOW BEHIND IT, exactly on the terms this header used to set:
// the mockup drew it as a placeholder, the rule against shipping controls that do nothing kept it
// out, and it is here now because the flow is real. It is also the ONLY password recovery this
// product has — prod has no EMAIL_BACKEND, so there is no reset e-mail to fall back on and no
// «Забыли пароль?» on the login screen to fall back to. What makes it work is that the server
// asks for no old password (see api/auth.changePassword): being signed in IS the proof, so the
// person locked out of a second browser fixes it from the one that still has the cookie.
//
// WHAT IS STILL DELIBERATELY NOT HERE: «Удалить аккаунт». That flow does not exist, and the same
// rule keeps its row out until it does.
//
// The screen is deliberately shell-light: no bottom nav (the bar belongs to a trip and this is
// above trips), a back chevron in the header, and no active nav item — «Без нижней навигации
// активного пункта; назад — шеврон в шапке».

import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";

import {
  changePassword,
  deleteProfilePhoto,
  revokeAllSessions,
  updateProfile,
  uploadProfilePhoto,
} from "../../api/auth";
import { queryKeys } from "../../api/queryKeys";
import type { UserT } from "../../api/dto";
import { useSession } from "../../app/SessionProvider";
import { httpStatus, toUiError } from "../../lib/errors";
import { useLogout } from "../../lib/useLogout";
import {
  cropFileToSquareJpeg,
  PHOTO_REJECTION_TEXT,
  validatePhotoFile,
} from "../../lib/photo";
import {
  AppShell,
  Avatar,
  Banner,
  Button,
  Card,
  Field,
  Icon,
  Input,
  RevealButton,
  Sheet,
  ThemeChoice,
  Toast,
} from "../../components";
import styles from "./ProfilePage.module.css";

/** The photo flow's states (Ф4 §P2: пусто → кадр → кольцо-прогресс → готово / ошибка). */
type PhotoStage =
  | { kind: "idle" }
  | { kind: "preview"; url: string; blob: Blob }
  | { kind: "uploading"; url: string; blob: Blob; progress: number }
  | { kind: "error"; message: string; retry: Blob | null; url: string | null };

export function ProfilePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useSession();
  const signOut = useLogout();
  // The same teardown, pointed at the endpoint that kills EVERY device's refresh token.
  const signOutEverywhere = useLogout(revokeAllSessions);

  const fileInput = useRef<HTMLInputElement>(null);
  const [photo, setPhoto] = useState<PhotoStage>({ kind: "idle" });
  const [name, setName] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  // The two password boxes. Local, never seeded from anywhere, and wiped on success — a password
  // has no server value to fall back to and nothing else on this screen should be able to read it.
  const [pw1, setPw1] = useState("");
  const [pw2, setPw2] = useState("");
  // Client-side complaints are shown only AFTER a submit attempt, so the field does not turn red
  // while someone is still typing the eighth character of a perfectly good password.
  const [pwTouched, setPwTouched] = useState(false);
  // ONE toggle for BOTH boxes, the same way the register form does it: the pair only helps if you
  // can compare them, and revealing one while the other stays masked is the worst of both.
  const [pwShown, setPwShown] = useState(false);

  // The name field is UNCONTROLLED-until-touched: `null` means "show whatever the server says",
  // so a background ['me'] refetch is not fighting the cursor of someone mid-edit, and a rename
  // saved on another device shows up here until this one starts typing.
  //
  // Which is also why the field is NOT disabled while the ['me'] probe is in flight: typing into
  // it sets `name`, and from then on the arriving server value is only ever compared against, not
  // written over. Disabling would have swallowed the first keystrokes of anyone who reached the
  // field before a slow probe returned, for a race the design already handles.
  const serverName = user?.display_name ?? "";
  const draftName = name ?? serverName;
  const nameDirty = name !== null && name.trim() !== serverName;

  // Every object URL made for a preview has to be released, or the decoded bitmap behind it stays
  // resident for the life of the document — and this screen is used repeatedly, by design.
  const previewUrl = photo.kind === "idle" ? null : photo.url;
  useEffect(() => {
    if (!previewUrl) return;
    return () => URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  /**
   * Push the server's fresh user object into the ['me'] cache, and retire every cached roster.
   *
   * The second half is what makes «фото появляется везде сразу после загрузки» true rather than
   * true-in-30-seconds. A participant's photo travels on the PERSON row (`photo_url`), and the
   * app's default `staleTime` is 30s — so without this, walking back into a trip right after
   * uploading would serve the cached roster and every avatar there would still be initials, for
   * exactly as long as it takes to doubt the feature worked.
   *
   * A PREFIX key (`["persons"]`, not `queryKeys.persons(tripId)`) because this screen has no trip
   * id — it is above trips, and the photo is equally stale in every trip the person is in.
   */
  const applyUser = (next: UserT) => {
    queryClient.setQueryData(queryKeys.me(), next);
    void queryClient.invalidateQueries({ queryKey: ["persons"] });
  };

  const rename = useMutation({
    mutationFn: () => updateProfile({ display_name: draftName.trim() }),
    onSuccess: (next) => {
      applyUser(next);
      setName(null);
      setToast("Имя сохранено");
    },
  });

  // The two client-side checks, and nothing more — the SERVER owns what makes a password good
  // enough (see passwordErrorText). `tooShort` restates one Django validator so the answer is
  // instant; the rest cost a round trip, which is the right price for a rare rejection.
  //
  // NEITHER TEST GUARDS ON "the box is non-empty", and that is the point: both are shown only
  // after a submit attempt (`pwTouched`), so an EMPTY field must produce the reason too. Guarding
  // on length made the empty form the one case that answered a tap with silence — the precise
  // frustration this screen exists to end.
  const pwTooShort = pw1.length < PASSWORD_MIN_LENGTH;
  // Second field's complaint waits until the first one is worth confirming, so an empty form says
  // one thing rather than two.
  const pwMismatch = !pwTooShort && pw1 !== pw2;
  const pwReady = !pwTooShort && !pwMismatch;

  const changePw = useMutation({
    // ONE value, sent as both halves. The confirm box is a typo guard for the person, not a fact
    // the server needs to re-derive — so `new_password1 === new_password2` always holds and every
    // 400 that comes back is genuinely about the password's quality, never about a mismatch we
    // already caught here.
    mutationFn: () => changePassword(pw1),
    onSuccess: () => {
      setPw1("");
      setPw2("");
      setPwTouched(false);
      setToast("Пароль изменён");
    },
  });

  const submitPassword = () => {
    setPwTouched(true);
    if (!pwReady) return;
    changePw.mutate();
  };

  /**
   * Edit a password box, retiring any verdict the SERVER passed on the previous attempt.
   *
   * react-query holds `isError` until the next `mutate()`, so without the reset a rejected password
   * kept its «такой пароль не подходит» under a field the person had already rewritten — a
   * complaint about a string that is no longer on screen, which reads as «it refused this one too».
   */
  const editPassword = (set: (value: string) => void) => (value: string) => {
    if (changePw.isError) changePw.reset();
    // The client complaints go quiet too. `pwTouched` survives a FAILED attempt, so without this
    // the first keystroke of the replacement password lands in a field that is already red and
    // saying «Не короче 8 символов» — a verdict on one character, delivered to someone who is
    // mid-way through typing. The next tap turns them back on.
    setPwTouched(false);
    set(value);
  };

  const removePhoto = useMutation({
    mutationFn: deleteProfilePhoto,
    onSuccess: (next) => {
      applyUser(next);
      setPhoto({ kind: "idle" });
      setToast("Фото удалено");
    },
    onError: (err) => setPhoto({ kind: "error", message: uploadErrorText(err), retry: null, url: null }),
  });

  /** Step 1→2: a file was picked. Validate, crop to the square, show it. */
  const onPick = async (file: File | undefined) => {
    if (!file) return;
    const rejection = validatePhotoFile(file);
    if (rejection) {
      setPhoto({ kind: "error", message: PHOTO_REJECTION_TEXT[rejection], retry: null, url: null });
      return;
    }
    try {
      const blob = await cropFileToSquareJpeg(file);
      setPhoto({ kind: "preview", url: URL.createObjectURL(blob), blob });
    } catch {
      // The browser opened the file and could not decode it — a .heic on a browser without HEIC,
      // a truncated download, a renamed document. Same shape of answer as a rejected type.
      setPhoto({
        kind: "error",
        message: "Не удалось прочитать это изображение. Попробуйте другое фото.",
        retry: null,
        url: null,
      });
    }
  };

  /** Step 2→3: send the cropped square, with the ring following the upload. */
  const startUpload = async (blob: Blob, url: string) => {
    setPhoto({ kind: "uploading", url, blob, progress: 0 });
    try {
      const next = await uploadProfilePhoto(blob, (fraction) =>
        setPhoto((p) => (p.kind === "uploading" ? { ...p, progress: fraction } : p)),
      );
      applyUser(next);
      // The server photo is now live, so the local preview has done its job. Dropping to `idle`
      // is what releases the object URL (the effect above), and the avatar keeps showing a face
      // throughout because `user.photo_url` took over in the same render.
      setPhoto({ kind: "idle" });
      setToast("Фото обновлено");
    } catch (err) {
      // Keep the blob AND the url: «Повторить» must re-send the same square without making the
      // person find the file again, and the preview stays on screen so they can see what failed.
      setPhoto({ kind: "error", message: uploadErrorText(err), retry: blob, url });
    }
  };

  const openPicker = () => fileInput.current?.click();

  const cancelPhoto = () => setPhoto({ kind: "idle" });

  // What the 96px avatar shows RIGHT NOW: a local preview while one is in play, otherwise the
  // server's photo, otherwise (explicit null) the duet. Passing `photoUrl` explicitly is what
  // keeps a mid-upload preview from flickering back to the old server photo.
  const shownPhoto = previewUrl ?? user?.photo_url ?? null;
  const progress = photo.kind === "uploading" ? photo.progress : null;

  // Who this avatar stands for, and what to write in it when there is no photo. A NAME keeps its
  // own casing («Женя» → «Же»); an E-MAIL is upper-cased, because «de» for demo@… reads as a typo
  // rather than as initials, and nobody chose that string as their name.
  const identity = serverName || user?.email || "";
  const identityInitials = serverName ? undefined : identity.slice(0, 2).toUpperCase();

  return (
    <AppShell
      // `rootless`, not `form-back`: the profile sits ABOVE trips, so there is no trip card for
      // the rail and no trip to switch. `onBack` is what puts the chevron in the mobile header —
      // «назад — шеврон в шапке», with no × (this is not a form being filled in, and every change
      // here saves on its own).
      variant="rootless"
      headerTitle="Профиль"
      title="Профиль"
      subtitle={user?.email}
      onBack={() => navigate(-1)}
      accountName={serverName || undefined}
      accountEmail={user?.email}
      accountPhotoUrl={user?.photo_url ?? null}
      // No `accountHref`: the header avatar button is the way IN to this screen, and on the screen
      // itself it is a button that goes where you already are. The rail chip below it is the same
      // identity and stays non-interactive here for the same reason.
    >

      {/* No mobile <h1> here: the header two lines up already says «Профиль», and the same word
          twice in 40 vertical pixels is a stutter, not a heading. The DESKTOP heading is the
          AppShell page-head (`title`), which appears only at >=1024 where the header is hidden —
          so exactly one «Профиль» is on screen at every width. */}

      {/* ── identity: the 96px avatar + the camera badge ─────────────────── */}
      <section className={styles.identity}>
        <div className={styles.avatarWrap}>
          {/* The ring is a conic-gradient sitting BEHIND the avatar, sized 6px larger on each
              side. It only exists while an upload is in flight — Ф4 §P2 «прогресс на кольце
              вокруг круга; интерфейс не блокируется». */}
          {progress !== null ? (
            <span
              className={styles.ring}
              style={{ "--p": `${Math.round(progress * 100)}%` } as CSSProperties}
              role="progressbar"
              aria-label="Загрузка фото"
              aria-valuenow={Math.round(progress * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
            />
          ) : null}
          <Avatar
            size="xl"
            name={identity}
            photoUrl={shownPhoto}
            aria-label={identity || "Профиль"}
          >
            {identityInitials}
          </Avatar>
          <button
            type="button"
            className={styles.cameraBadge}
            onClick={openPicker}
            // Closed while an upload is in flight. Picking a second file mid-upload left the
            // first request running, and its success then wiped the new preview off the screen —
            // the one thing «интерфейс не блокируется» does not license.
            disabled={photo.kind === "uploading"}
            aria-label={shownPhoto ? "Сменить фото" : "Загрузить фото"}
          >
            <Icon name="camera" size={16} />
          </button>
        </div>

        <div className={styles.identityName}>{serverName || "Без имени"}</div>
        <div className={styles.identityEmail}>{user?.email ?? ""}</div>

        {/* The file input is the real picker; the avatar badge and the button below both click
            it. `capture` is deliberately NOT set — that would force the camera and hide the
            gallery, and most people already have the photo they want. */}
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          className={styles.fileInput}
          onChange={(e) => {
            void onPick(e.target.files?.[0]);
            // Reset, so picking the SAME file twice in a row still fires a change event.
            e.target.value = "";
          }}
        />

        {photo.kind === "preview" ? (
          <div className={styles.photoActions}>
            <Button variant="primary" onClick={() => void startUpload(photo.blob, photo.url)}>
              Готово
            </Button>
            <Button variant="ghost" onClick={cancelPhoto}>
              Отмена
            </Button>
          </div>
        ) : photo.kind === "uploading" ? (
          <div className={styles.photoStatus} role="status">
            Загружаем фото…
          </div>
        ) : (
          <div className={styles.photoActions}>
            <Button variant="secondary" onClick={openPicker}>
              {user?.photo_url ? "Сменить фото" : "Загрузить фото"}
            </Button>
            {user?.photo_url ? (
              <Button
                variant="ghost"
                onClick={() => removePhoto.mutate()}
                disabled={removePhoto.isPending}
              >
                Удалить
              </Button>
            ) : null}
          </div>
        )}

        {photo.kind === "error" ? (
          <div className={styles.photoError}>
            <Banner
              kind="error"
              title="Не удалось загрузить фото"
              action={
                photo.retry ? (
                  <Button
                    variant="secondary"
                    onClick={() => void startUpload(photo.retry as Blob, photo.url as string)}
                  >
                    Повторить
                  </Button>
                ) : (
                  <Button variant="secondary" onClick={cancelPhoto}>
                    Понятно
                  </Button>
                )
              }
            >
              {photo.message}
            </Banner>
          </div>
        ) : null}
      </section>

      {/* ── name (editable) + email (read-only) ─────────────────────────── */}
      <section className={styles.block}>
        <Card>
          <div className="card-pad">
            <Field
              htmlFor="p-name"
              label="Имя"
              hint="Так вас увидят участники поездок. Можно оставить пустым — тогда покажем почту."
              error={rename.isError ? "Не удалось сохранить. Попробуйте ещё раз." : undefined}
            >
              <Input
                id="p-name"
                value={draftName}
                maxLength={120}
                autoComplete="name"
                placeholder="Например, Женя"
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Button
              variant="primary"
              block
              onClick={() => rename.mutate()}
              disabled={!nameDirty || rename.isPending}
            >
              Сохранить
            </Button>
            <div className={styles.readonlyRow}>
              <span className={styles.readonlyLabel}>Почта</span>
              <span className={styles.readonlyValue}>{user?.email ?? ""}</span>
            </div>
          </div>
        </Card>
      </section>

      {/* ── password ─────────────────────────────────────────────────────── */}
      <section className={styles.block}>
        <div className="section-label">
          <h2 className="t-heading">Пароль</h2>
        </div>
        <Card>
          {/* A REAL <form>, like every other input surface in this app. Two things ride on it that
              an onClick cannot give: Enter (and the phone keyboard's «Готово») submits, and the
              browser/password manager sees a submit it can offer to SAVE the new password from —
              which matters more here than anywhere else, since the person using this screen just
              proved they cannot remember passwords. */}
          <form
            className="card-pad"
            onSubmit={(e) => {
              e.preventDefault();
              submitPassword();
            }}
          >
            <Field
              htmlFor="p-pw1"
              label="Новый пароль"
              hint="Старый пароль не нужен — вы уже вошли. Задайте здесь новый, и с ним можно будет войти в любом браузере."
              error={
                pwTouched && pw1.length === 0
                  ? "Введите новый пароль."
                  : pwTouched && pwTooShort
                    ? `Не короче ${PASSWORD_MIN_LENGTH} символов.`
                    : changePw.isError
                      ? passwordErrorText(changePw.error)
                      : undefined
              }
            >
              <div className="input-wrap">
                <Input
                  id="p-pw1"
                  type={pwShown ? "text" : "password"}
                  autoComplete="new-password"
                  placeholder="Придумайте пароль"
                  invalid={pwTouched && (pwTooShort || changePw.isError)}
                  disabled={changePw.isPending}
                  value={pw1}
                  onChange={(e) => editPassword(setPw1)(e.target.value)}
                />
                <RevealButton
                  shown={pwShown}
                  onToggle={() => setPwShown((s) => !s)}
                  disabled={changePw.isPending}
                />
              </div>
            </Field>
            {/* THE FOUR RULES THE SERVER ACTUALLY ENFORCES — one line per validator in
                settings.AUTH_PASSWORD_VALIDATORS, in the same order, and nothing else.
                UserAttributeSimilarity / MinimumLength / CommonPassword / NumericPassword.

                There is deliberately NO «заглавные буквы», «цифра» or «спецсимвол» line: Django's
                defaults require none of those, and printing a rule the server does not check would
                send people inventing complexity to satisfy a demand nobody is making — and then
                leave them staring at a rejection whose real reason was never on screen. If a case
                rule is ever wanted, it is a custom validator in settings FIRST, and this list
                second. */}
            <p className={styles.pwRulesLead}>Пароль должен быть:</p>
            <ul className={styles.pwRules}>
              <li>не короче {PASSWORD_MIN_LENGTH} символов</li>
              <li>не только из цифр</li>
              <li>не из числа самых распространённых — «qwerty123» не подойдёт</li>
              <li>не похож на вашу почту</li>
            </ul>
            <Field
              htmlFor="p-pw2"
              label="Ещё раз"
              error={pwTouched && pwMismatch ? "Пароли не совпадают." : undefined}
            >
              <Input
                id="p-pw2"
                type={pwShown ? "text" : "password"}
                autoComplete="new-password"
                placeholder="Повторите пароль"
                invalid={pwTouched && pwMismatch}
                disabled={changePw.isPending}
                value={pw2}
                onChange={(e) => editPassword(setPw2)(e.target.value)}
              />
            </Field>
            {/* NOT disabled on an empty/invalid form: a disabled button explains nothing, and the
                person who most needs this screen is already frustrated. The tap is what turns the
                client-side complaints on (`pwTouched`), so the answer is the reason, not silence. */}
            <Button type="submit" variant="primary" block disabled={changePw.isPending}>
              {changePw.isPending ? "Сохраняем…" : "Сменить пароль"}
            </Button>
            <p className={styles.pwFootnote}>
              Смена пароля не выйдет из аккаунта на других устройствах.
            </p>
          </form>
        </Card>
      </section>

      {/* ── theme (moved here from trip settings, Ф4 §P1) ────────────────── */}
      <section className={styles.block}>
        <div className="section-label">
          <h2 className="t-heading">Оформление</h2>
        </div>
        <Card>
          <div className="card-pad">
            <div className="field">
              {/* A <span>, not a <label>: the control is a radiogroup, and a `for=` pointing at a
                  group labels nothing. */}
              <span className="label" id="p-theme-label">
                Тема
              </span>
              <ThemeChoice labelledBy="p-theme-label" />
              <span className="hint">Тема — настройка этого устройства, не поездки.</span>
            </div>
          </div>
        </Card>
      </section>

      {/* ── sign out ─────────────────────────────────────────────────────── */}
      <section className={styles.block}>
        <Button variant="ghost" block onClick={() => setConfirmSignOut(true)}>
          Выйти из аккаунта
        </Button>
        {/* Below the ordinary sign-out, because it is the rarer and heavier of the two — and
            separate from the password block on purpose: changing a password and evicting every
            device answer different questions, and a screen that fused them would make the common
            case (я забыл свой) drag the drastic one along with it. */}
        <Button variant="ghost" block onClick={() => setConfirmRevoke(true)}>
          Выйти на всех устройствах
        </Button>
      </section>

      <Sheet
        open={confirmSignOut}
        onClose={() => setConfirmSignOut(false)}
        aria-labelledby="p-signout-title"
      >
        <h2 className="t-title" id="p-signout-title">
          Выйти из аккаунта?
        </h2>
        <p className={styles.sheetBody}>
          Поездки и расходы останутся на месте — чтобы вернуться, нужно будет войти снова.
        </p>
        <div className={styles.sheetActions}>
          <Button variant="danger" block onClick={signOut.run} disabled={signOut.isPending}>
            Выйти
          </Button>
          <Button variant="ghost" block onClick={() => setConfirmSignOut(false)}>
            Отмена
          </Button>
        </div>
      </Sheet>

      <Sheet
        open={confirmRevoke}
        onClose={() => setConfirmRevoke(false)}
        aria-labelledby="p-revoke-title"
      >
        <h2 className="t-title" id="p-revoke-title">
          Выйти на всех устройствах?
        </h2>
        <p className={styles.sheetBody}>
          Все телефоны и браузеры, где вы входили, попросят войти заново — этот тоже. Поездки и
          расходы останутся на месте. Если думаете, что в аккаунт зашёл кто-то чужой, сначала
          смените пароль, а потом выйдите здесь.
        </p>
        <div className={styles.sheetActions}>
          <Button
            variant="danger"
            block
            onClick={signOutEverywhere.run}
            disabled={signOutEverywhere.isPending}
          >
            {signOutEverywhere.isPending ? "Выходим…" : "Выйти везде"}
          </Button>
          <Button variant="ghost" block onClick={() => setConfirmRevoke(false)}>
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

/**
 * Turn an upload failure into one sentence.
 *
 * The server's own `detail` is never shown verbatim (T-05-05); the typed `code` from the domain
 * rejection is what selects the copy, so a message can never leak a path or a stack.
 */
function uploadErrorText(err: unknown): string {
  const ui = toUiError(err);
  if (ui.kind === "domain") {
    if (ui.code === "AVATAR_TOO_LARGE") return PHOTO_REJECTION_TEXT.size;
    if (ui.code === "AVATAR_UNSUPPORTED_FORMAT" || ui.code === "AVATAR_INVALID_IMAGE") {
      return PHOTO_REJECTION_TEXT.type;
    }
  }
  if (ui.kind === "unauthorized") return "Сессия истекла. Войдите снова.";
  return "Сервер не ответил. Проверьте соединение и попробуйте ещё раз.";
}

/** Django's MinimumLengthValidator default, restated so the client can say it BEFORE a round trip. */
const PASSWORD_MIN_LENGTH = 8;

/**
 * Why the server's own words never reach this screen.
 *
 * `LANGUAGE_CODE` is `en-us`, so `AUTH_PASSWORD_VALIDATORS` answer in English — «This password is
 * too common.», «This password is entirely numeric.» Rendering `detail` verbatim would put an
 * English sentence in front of a Russian-speaking person at the exact moment they are locked out,
 * which is the same failure `DOMAIN_MESSAGES` exists to prevent for domain codes (lib/errors.ts).
 *
 * The client checks the two things it can check honestly and cheaply — length, and that both boxes
 * agree — so the common rejections never need a round trip. Everything the SERVER still refuses
 * comes back through one sentence that names the three remaining validators without pretending to
 * know which one fired: a DRF field-error map carries no code to switch on, and guessing from the
 * English text would break the day anyone sets `LANGUAGE_CODE`.
 */
function passwordErrorText(err: unknown): string {
  const ui = toUiError(err);
  if (ui.kind === "fields") {
    return (
      "Такой пароль не подходит: он слишком простой, состоит только из цифр или слишком похож " +
      "на вашу почту. Попробуйте другой."
    );
  }
  if (ui.kind === "unauthorized") return "Сессия истекла. Войдите снова.";
  // A 403 here is the CSRF gate, not a permissions decision — this endpoint has no object to be
  // forbidden from, and `JWT_AUTH_COOKIE_USE_CSRF` makes JWTCookieAuthentication enforce CSRF on
  // every cookie-authed unsafe request. It happens for real when the `csrftoken` cookie has been
  // cleared or has aged out while the tab stayed open. Reporting it as «сервер не ответил» sends
  // the person tapping forever: a retry cannot succeed until the page is reloaded and a fresh CSRF
  // cookie is seeded by the `['me']` probe.
  if (ui.kind === "forbidden") return "Страница устарела. Обновите её и попробуйте снова.";
  // 429 shares the `dj_rest_auth` throttle scope with logout / reset / verify-email, so a burst
  // anywhere on that surface can land here. It reads as `retry` (there is no status branch for it
  // in toUiError), and «проверьте соединение» would send someone to reboot their router over a
  // rate limit that clears itself in a minute.
  if (httpStatus(err) === 429) return "Слишком много попыток. Подождите минуту и повторите.";
  return "Сервер не ответил. Проверьте соединение и попробуйте ещё раз.";
}

export default ProfilePage;
