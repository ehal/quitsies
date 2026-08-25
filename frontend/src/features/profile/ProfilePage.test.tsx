// ProfilePage.test.tsx — the account screen (Ф4 §P1/P2).
//
// What is worth pinning here is not the layout but the five promises the acceptance criteria make:
// the screen is reachable and shows who you are, the name saves, the theme switch lives HERE now,
// signing out asks first, and a photo failure produces an error the screen survives — «ошибки не
// роняют экран».
//
// The crop/upload pipeline itself is NOT exercised through the DOM: it needs a real image decoder
// and a canvas, neither of which jsdom has. Its two decidable halves are unit-tested in
// lib/photo.test.ts, and the server's own gate in tests/backend/test_profile_photo_api.py.

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { SessionProvider } from "../../app/SessionProvider";
import { THEME_STORAGE_KEY } from "../../lib/theme";
import { ProfilePage } from "./ProfilePage";

function renderProfile() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <MemoryRouter initialEntries={["/profile"]}>
          <Routes>
            <Route path="/profile" element={<ProfilePage />} />
            <Route path="/login" element={<div>login screen</div>} />
          </Routes>
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
}

/** The account as it looks before anyone has filled anything in. */
function blankAccount() {
  server.use(
    http.get("*/api/auth/user/", () =>
      HttpResponse.json({ ...greek.user, display_name: "", photo_url: null }),
    ),
  );
}

describe("ProfilePage", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("shows who is signed in", async () => {
    renderProfile();
    // The identity appears more than once by design — the identity block, the desktop page-head
    // subtitle and the rail account chip are three different surfaces showing the same account.
    expect((await screen.findAllByText("REDACTED-EMAIL")).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Женя").length).toBeGreaterThanOrEqual(1);
  });

  it("shows the account photo on the 96px avatar", async () => {
    const { container } = renderProfile();
    await waitFor(() =>
      expect(container.querySelector(".avatar.xl img.avatar-photo")).toHaveAttribute(
        "src",
        greek.ZHENYA_PHOTO_URL,
      ),
    );
  });

  it("falls back to initials when the account has no photo", async () => {
    blankAccount();
    const { container } = renderProfile();
    // Wait for the SESSION, not just the element: the avatar renders immediately and is blank
    // until the ['me'] probe answers, so asserting on the element's presence would pass on the
    // pre-load frame and prove nothing.
    await screen.findAllByText("REDACTED-EMAIL");
    expect(container.querySelector(".avatar.xl img.avatar-photo")).toBeNull();
    // With no name, the account is identified by its e-mail — so that is what the initial is.
    expect(container.querySelector(".avatar.xl")).toHaveTextContent("ZH");
  });

  // ── the name ────────────────────────────────────────────────────────────── //
  it("saves the name and confirms it", async () => {
    const user = userEvent.setup();
    renderProfile();
    const input = await screen.findByLabelText("Имя");

    await user.clear(input);
    await user.type(input, "Женя Смирнов");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(await screen.findByText("Имя сохранено")).toBeInTheDocument();
  });

  it("keeps «Сохранить» disabled until the name actually changes", async () => {
    const user = userEvent.setup();
    renderProfile();
    await screen.findByLabelText("Имя");
    const save = screen.getByRole("button", { name: "Сохранить" });
    expect(save).toBeDisabled();

    await user.type(screen.getByLabelText("Имя"), "!");
    expect(save).toBeEnabled();
  });

  it("says so when the rename fails, without losing what was typed", async () => {
    server.use(http.patch("*/api/auth/user/", () => new HttpResponse(null, { status: 500 })));
    const user = userEvent.setup();
    renderProfile();
    const input = await screen.findByLabelText("Имя");

    await user.type(input, " Смирнов");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(await screen.findByText(/Не удалось сохранить/)).toBeInTheDocument();
    expect(input).toHaveValue("Женя Смирнов");
  });

  // ── the theme, which now lives here ─────────────────────────────────────── //
  it("carries the theme switch and applies a choice to the document", async () => {
    const user = userEvent.setup();
    renderProfile();
    await user.click(await screen.findByRole("radio", { name: "Тёмная" }));

    await waitFor(() => expect(document.documentElement).toHaveAttribute("data-theme", "dark"));
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
  });

  it("says the theme belongs to the device, not the trip", async () => {
    renderProfile();
    expect(
      await screen.findByText("Тема — настройка этого устройства, не поездки."),
    ).toBeInTheDocument();
  });

  // ── sign out ────────────────────────────────────────────────────────────── //
  it("asks before signing out", async () => {
    const user = userEvent.setup();
    renderProfile();
    await user.click(await screen.findByRole("button", { name: "Выйти из аккаунта" }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Выйти из аккаунта?");
  });

  it("can back out of the confirmation without signing out", async () => {
    const user = userEvent.setup();
    renderProfile();
    await user.click(await screen.findByRole("button", { name: "Выйти из аккаунта" }));
    await user.click(await screen.findByRole("button", { name: "Отмена" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText("login screen")).toBeNull();
  });

  it("signs out and leaves for the login screen", async () => {
    const user = userEvent.setup();
    renderProfile();
    await user.click(await screen.findByRole("button", { name: "Выйти из аккаунта" }));
    await user.click(await screen.findByRole("button", { name: "Выйти" }));

    expect(await screen.findByText("login screen")).toBeInTheDocument();
  });

  // ── the photo ───────────────────────────────────────────────────────────── //
  it("offers «Удалить» only when there is a photo to delete", async () => {
    renderProfile();
    // Two controls carry this name on purpose: the camera badge ON the avatar and the button
    // under it. The artboard draws both — the badge is the obvious tap target, the button is the
    // labelled one — so the assertion is about the pair existing, not about which was found.
    expect((await screen.findAllByRole("button", { name: "Сменить фото" })).length).toBe(2);
    expect(screen.getByRole("button", { name: "Удалить" })).toBeInTheDocument();
  });

  it("offers «Загрузить фото» and no delete when there is none", async () => {
    blankAccount();
    renderProfile();
    expect((await screen.findAllByRole("button", { name: "Загрузить фото" })).length).toBe(2);
    expect(screen.queryByRole("button", { name: "Удалить" })).toBeNull();
  });

  it("removes the photo and confirms it", async () => {
    const user = userEvent.setup();
    const { container } = renderProfile();
    await user.click(await screen.findByRole("button", { name: "Удалить" }));

    expect(await screen.findByText("Фото удалено")).toBeInTheDocument();
    await waitFor(() =>
      expect(container.querySelector(".avatar.xl img.avatar-photo")).toBeNull(),
    );
  });

  it("refuses a file that is not an image, and stays on its feet", async () => {
    const { container } = renderProfile();
    await screen.findAllByRole("button", { name: "Сменить фото" });

    // `fireEvent`, not `userEvent.upload`: the latter enforces the input's own `accept="image/*"`
    // and would silently drop the file, testing the attribute instead of the guard. Real pickers
    // are not that strict — several Android file managers hand back anything, and a renamed file
    // carries a bogus type — which is exactly the case this guard exists for.
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(["%PDF-1.4"], "bill.pdf", { type: "application/pdf" })] },
    });

    expect(await screen.findByText(/Это не изображение/)).toBeInTheDocument();
    // «не роняют экран»: the rest of the screen is still there and still usable.
    expect(screen.getByLabelText("Имя")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Выйти из аккаунта" })).toBeInTheDocument();
  });

  it("refuses a file over 5 MB before uploading anything", async () => {
    const user = userEvent.setup();
    const { container } = renderProfile();
    await screen.findAllByRole("button", { name: "Сменить фото" });

    const huge = new File(["x"], "huge.jpg", { type: "image/jpeg" });
    Object.defineProperty(huge, "size", { value: 6 * 1024 * 1024 });
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, huge);

    expect(await screen.findByText(/больше 5 МБ/)).toBeInTheDocument();
  });

  it("has a back control in the header and no bottom navigation", async () => {
    const { container } = renderProfile();
    expect(await screen.findByLabelText("Назад")).toBeInTheDocument();
    // The bar belongs to a trip; this screen is above trips («без нижней навигации»).
    expect(container.querySelector(".bottom-nav")).toBeNull();
  });
});

// --------------------------------------------------------------------------- //
// Password — the ONLY recovery path this product has.                          //
// --------------------------------------------------------------------------- //
//
// There is no reset e-mail (prod has no EMAIL_BACKEND) and no «Забыли пароль?» on the login screen,
// so this block is what a locked-out member actually uses: their session is alive in the browser
// that still holds the cookie, and they set a new password from there without knowing the old one.
// That is why «старый пароль» must never appear here, and why the request must carry exactly the
// two new-password fields the server expects.
describe("ProfilePage — смена пароля", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("sends both new-password fields and never asks for the old one", async () => {
    let body: Record<string, unknown> | null = null;
    server.use(
      http.post("*/api/auth/password/change/", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ detail: "New password has been saved." });
      }),
    );

    const user = userEvent.setup();
    renderProfile();

    const first = await screen.findByLabelText("Новый пароль");
    await user.type(first, "korfu-2026-vika");
    await user.type(screen.getByLabelText("Ещё раз"), "korfu-2026-vika");
    await user.click(screen.getByRole("button", { name: "Сменить пароль" }));

    expect(await screen.findByText("Пароль изменён")).toBeInTheDocument();
    expect(body).toEqual({ new_password1: "korfu-2026-vika", new_password2: "korfu-2026-vika" });
    // The whole point of the flow: being signed in IS the proof of identity.
    expect(screen.queryByLabelText(/Старый|Текущий/)).not.toBeInTheDocument();
    // The boxes are wiped — a password has no server value to fall back to.
    expect((screen.getByLabelText("Новый пароль") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Ещё раз") as HTMLInputElement).value).toBe("");
  });

  it("catches a mismatch on the client, without asking the server", async () => {
    let calls = 0;
    server.use(
      http.post("*/api/auth/password/change/", () => {
        calls += 1;
        return HttpResponse.json({ detail: "ok" });
      }),
    );

    const user = userEvent.setup();
    renderProfile();

    await user.type(await screen.findByLabelText("Новый пароль"), "korfu-2026-vika");
    await user.type(screen.getByLabelText("Ещё раз"), "korfu-2026-vikaa");
    await user.click(screen.getByRole("button", { name: "Сменить пароль" }));

    expect(await screen.findByText("Пароли не совпадают.")).toBeInTheDocument();
    expect(calls).toBe(0);
  });

  it("says the length rule in Russian before spending a round trip", async () => {
    let calls = 0;
    server.use(
      http.post("*/api/auth/password/change/", () => {
        calls += 1;
        return HttpResponse.json({ detail: "ok" });
      }),
    );

    const user = userEvent.setup();
    renderProfile();

    await user.type(await screen.findByLabelText("Новый пароль"), "korfu");
    await user.type(screen.getByLabelText("Ещё раз"), "korfu");
    await user.click(screen.getByRole("button", { name: "Сменить пароль" }));

    expect(await screen.findByText("Не короче 8 символов.")).toBeInTheDocument();
    expect(calls).toBe(0);
  });

  it("never shows the server's English validator text", async () => {
    // LANGUAGE_CODE is en-us, so AUTH_PASSWORD_VALIDATORS answer in English. Rendering `detail`
    // verbatim would put «This password is too common.» in front of a Russian-speaking person at
    // the exact moment they are locked out.
    server.use(
      http.post("*/api/auth/password/change/", () =>
        HttpResponse.json(
          { new_password2: ["This password is too common."] },
          { status: 400 },
        ),
      ),
    );

    const user = userEvent.setup();
    renderProfile();

    await user.type(await screen.findByLabelText("Новый пароль"), "password123");
    await user.type(screen.getByLabelText("Ещё раз"), "password123");
    await user.click(screen.getByRole("button", { name: "Сменить пароль" }));

    expect(await screen.findByText(/Такой пароль не подходит/)).toBeInTheDocument();
    expect(screen.queryByText(/too common/i)).not.toBeInTheDocument();
    // The screen survives the rejection and the typed value is still there to edit.
    expect((screen.getByLabelText("Новый пароль") as HTMLInputElement).value).toBe("password123");
  });

  it("retires the server's verdict as soon as the password is edited", async () => {
    // react-query holds `isError` until the next mutate, so a rejected password kept its complaint
    // under a field the person had already rewritten — «it refused this one too», about a string
    // that is no longer on screen.
    server.use(
      http.post("*/api/auth/password/change/", () =>
        HttpResponse.json({ new_password2: ["This password is too common."] }, { status: 400 }),
      ),
    );

    const user = userEvent.setup();
    renderProfile();

    const first = await screen.findByLabelText("Новый пароль");
    await user.type(first, "password123");
    await user.type(screen.getByLabelText("Ещё раз"), "password123");
    await user.click(screen.getByRole("button", { name: "Сменить пароль" }));
    expect(await screen.findByText(/Такой пароль не подходит/)).toBeInTheDocument();

    await user.type(first, "!");

    await waitFor(() =>
      expect(screen.queryByText(/Такой пароль не подходит/)).not.toBeInTheDocument(),
    );
  });

  it("answers an empty form with the reason, never with silence", async () => {
    // The regression: both client checks used to guard on «the box is non-empty», so tapping the
    // button on an untouched form produced no error, no request and no explanation — a dead
    // button for the person who is already locked out and least able to guess why.
    let calls = 0;
    server.use(
      http.post("*/api/auth/password/change/", () => {
        calls += 1;
        return HttpResponse.json({ detail: "ok" });
      }),
    );

    const user = userEvent.setup();
    renderProfile();

    await user.click(await screen.findByRole("button", { name: "Сменить пароль" }));

    // The reason answers the question actually asked: nothing was typed, so «не короче 8» would
    // be a verdict on a length nobody offered.
    expect(await screen.findByText("Введите новый пароль.")).toBeInTheDocument();
    // One complaint, not two: the confirm box stays quiet until the first field is worth confirming.
    expect(screen.queryByText("Пароли не совпадают.")).not.toBeInTheDocument();
    expect(calls).toBe(0);
  });

  it("freezes both boxes while the request is in flight, so the toast cannot lie", async () => {
    // The bug this pins: `mutationFn` reads the box at mutate() time, but `onSuccess` wipes both
    // boxes and says «Пароль изменён». A person who spotted a typo and kept typing during the
    // request would have watched their newest text vanish under a success message — announcing
    // that the string they were last looking at is now their password, when it is not.
    const gate: { release: (() => void) | null } = { release: null };
    server.use(
      http.post("*/api/auth/password/change/", async () => {
        await new Promise<void>((resolve) => {
          gate.release = resolve;
        });
        return HttpResponse.json({ detail: "ok" });
      }),
    );

    const user = userEvent.setup();
    renderProfile();

    const first = (await screen.findByLabelText("Новый пароль")) as HTMLInputElement;
    const second = screen.getByLabelText("Ещё раз") as HTMLInputElement;
    await user.type(first, "korfu-2026-vika");
    await user.type(second, "korfu-2026-vika");
    await user.click(screen.getByRole("button", { name: "Сменить пароль" }));

    await waitFor(() => expect(first).toBeDisabled());
    expect(second).toBeDisabled();

    gate.release?.();
    expect(await screen.findByText("Пароль изменён")).toBeInTheDocument();
    // …and they come back empty and editable for the next person on this phone.
    await waitFor(() => expect(first).toBeEnabled());
    expect(first.value).toBe("");
  });

  it("reads a CSRF rejection as a stale page, not as a dead connection", async () => {
    // 403 is the only forbidden this endpoint can produce: there is no object to be forbidden
    // from, and JWT_AUTH_COOKIE_USE_CSRF makes cookie-authed unsafe requests enforce CSRF. Saying
    // «сервер не ответил» sends the person tapping forever — a retry cannot fix a stale token.
    server.use(
      http.post("*/api/auth/password/change/", () =>
        HttpResponse.json({ detail: "CSRF Failed" }, { status: 403 }),
      ),
    );

    const user = userEvent.setup();
    renderProfile();

    await user.type(await screen.findByLabelText("Новый пароль"), "korfu-2026-vika");
    await user.type(screen.getByLabelText("Ещё раз"), "korfu-2026-vika");
    await user.click(screen.getByRole("button", { name: "Сменить пароль" }));

    expect(await screen.findByText(/Обновите её и попробуйте снова/)).toBeInTheDocument();
    expect(screen.queryByText(/Сервер не ответил/)).not.toBeInTheDocument();
  });

  it("can show the password, and shows BOTH boxes at once", async () => {
    // One toggle for the pair, like the register form: a confirm box you cannot read is no
    // confirmation at all, and the person on this screen has just proved they mistype passwords.
    const user = userEvent.setup();
    renderProfile();

    const first = (await screen.findByLabelText("Новый пароль")) as HTMLInputElement;
    const second = screen.getByLabelText("Ещё раз") as HTMLInputElement;
    expect(first).toHaveAttribute("type", "password");

    const eye = screen.getByRole("button", { name: "Показать пароль" });
    expect(eye).toHaveAttribute("aria-pressed", "false");
    await user.click(eye);

    expect(first).toHaveAttribute("type", "text");
    expect(second).toHaveAttribute("type", "text");
    expect(screen.getByRole("button", { name: "Скрыть пароль" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("lists the four rules the server enforces — and invents none", async () => {
    renderProfile();

    expect(await screen.findByText(/не короче 8 символов/)).toBeInTheDocument();
    expect(screen.getByText(/не только из цифр/)).toBeInTheDocument();
    expect(screen.getByText(/самых распространённых/)).toBeInTheDocument();
    expect(screen.getByText(/не похож на вашу почту/)).toBeInTheDocument();

    // Django's defaults check NONE of these. A rule on screen that the server does not enforce
    // sends people inventing complexity to satisfy a demand nobody is making, and leaves the real
    // rejection reason unexplained. If one is ever wanted, it is a custom validator FIRST.
    const rules = screen.getByText(/не короче 8 символов/).closest("ul");
    expect(rules).not.toBeNull();
    expect(rules?.textContent).not.toMatch(/заглавн|регистр|спецсимвол|цифру/i);
  });

  it("keeps the rules on screen while the password is being rejected", async () => {
    // `Field` hides its `hint` as soon as an `error` appears, so the rules deliberately live
    // OUTSIDE it — the moment a password is refused is the one moment they are worth reading.
    server.use(
      http.post("*/api/auth/password/change/", () =>
        HttpResponse.json({ new_password2: ["This password is too common."] }, { status: 400 }),
      ),
    );

    const user = userEvent.setup();
    renderProfile();

    await user.type(await screen.findByLabelText("Новый пароль"), "password123");
    await user.type(screen.getByLabelText("Ещё раз"), "password123");
    await user.click(screen.getByRole("button", { name: "Сменить пароль" }));

    expect(await screen.findByText(/Такой пароль не подходит/)).toBeInTheDocument();
    expect(screen.getByText(/не похож на вашу почту/)).toBeInTheDocument();
  });

  it("«Выйти на всех устройствах» asks first, then hits the revoke endpoint and leaves", async () => {
    // The eviction a password change deliberately is not. It is a separate control because it
    // answers a different question, and it takes the asking device with it.
    let hits = 0;
    server.use(
      http.post("*/api/auth/sessions/revoke/", () => {
        hits += 1;
        return HttpResponse.json({ revoked: 2 });
      }),
    );

    const user = userEvent.setup();
    renderProfile();

    await user.click(await screen.findByRole("button", { name: "Выйти на всех устройствах" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Выйти на всех устройствах?");
    // The copy must say this device goes too — a promise nobody could verify otherwise.
    expect(dialog).toHaveTextContent("этот тоже");
    expect(hits).toBe(0);

    await user.click(within(dialog).getByRole("button", { name: "Выйти везде" }));

    expect(await screen.findByText("login screen")).toBeInTheDocument();
    expect(hits).toBe(1);
  });

  it("can back out of «на всех устройствах» without revoking anything", async () => {
    let hits = 0;
    server.use(
      http.post("*/api/auth/sessions/revoke/", () => {
        hits += 1;
        return HttpResponse.json({ revoked: 0 });
      }),
    );

    const user = userEvent.setup();
    renderProfile();
    await user.click(await screen.findByRole("button", { name: "Выйти на всех устройствах" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Отмена" }),
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(hits).toBe(0);
    expect(screen.queryByText("login screen")).toBeNull();
  });

  it("keeps the ordinary sign-out pointed at logout, not at the revoke", async () => {
    // The two controls sit next to each other and mean very different things; wiring the common
    // one to the drastic endpoint would end every friend's session over a routine sign-out.
    let logouts = 0;
    let revokes = 0;
    server.use(
      http.post("*/api/auth/logout/", () => {
        logouts += 1;
        return HttpResponse.json({ detail: "ok" });
      }),
      http.post("*/api/auth/sessions/revoke/", () => {
        revokes += 1;
        return HttpResponse.json({ revoked: 9 });
      }),
    );

    const user = userEvent.setup();
    renderProfile();
    await user.click(await screen.findByRole("button", { name: "Выйти из аккаунта" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Выйти" }),
    );

    expect(await screen.findByText("login screen")).toBeInTheDocument();
    expect(logouts).toBe(1);
    expect(revokes).toBe(0);
  });

  it("promises that other devices stay signed in", async () => {
    renderProfile();
    // LOGOUT_ON_PASSWORD_CHANGE is false and a SimpleJWT refresh token is not derived from the
    // password hash — so this sentence is a fact about the server, not reassurance.
    expect(await screen.findByText(/не выйдет из аккаунта на других устройствах/)).toBeInTheDocument();
  });
});
