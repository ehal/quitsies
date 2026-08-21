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

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
    expect(container.querySelector(".avatar.xl")).toHaveTextContent("zh");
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
