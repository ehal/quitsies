// Avatar.test.tsx — the source priority that IS the Ф4 cascade (photo > duet > neutral).
//
// The component is one file and every screen in the app draws people through it, so these are the
// assertions that decide whether a photo appears on балансы / доли / чипы / участники / отчёты at
// all. They are deliberately about the SOURCE, not the pixels: which branch renders, whether the
// duet stays underneath it, and where the URL is allowed to come from.

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Avatar } from "./Avatar";
import { AvatarPhotoProvider, useAvatarPhotoMap } from "./AvatarPhotos";
import { duetClass } from "../lib/avatarDuet";

const PHOTO = "/api/users/42/photo/?v=abc";

function photoOf(container: HTMLElement): HTMLImageElement | null {
  return container.querySelector("img.avatar-photo");
}

describe("Avatar — source priority", () => {
  it("renders initials and a duet when there is no photo", () => {
    const { container } = render(<Avatar name="Женя" personId={11} />);
    const disc = container.querySelector(".avatar")!;
    expect(disc).toHaveTextContent("Же");
    expect(disc).toHaveClass("duet", duetClass(11));
    expect(photoOf(container)).toBeNull();
  });

  it("renders the photo when one is supplied — the photo wins over the duet", () => {
    const { container } = render(<Avatar name="Женя" personId={11} photoUrl={PHOTO} />);
    const img = photoOf(container);
    expect(img).not.toBeNull();
    expect(img).toHaveAttribute("src", PHOTO);
    expect(container.querySelector(".avatar")).toHaveClass("has-photo");
  });

  it("keeps the initials and the duet UNDER the photo, as the fallback for a 404", () => {
    // A photo url can stop resolving between render and fetch (the viewer left the shared trip).
    // An empty disc would be the worst of both; the initials are still the right answer.
    const { container } = render(<Avatar name="Женя" personId={11} photoUrl={PHOTO} />);
    const disc = container.querySelector(".avatar")!;
    expect(disc).toHaveTextContent("Же");
    expect(disc).toHaveClass(duetClass(11));
  });

  it("stays neutral — no duet — for a placeholder with no person id", () => {
    const { container } = render(<Avatar>Q</Avatar>);
    const disc = container.querySelector(".avatar")!;
    expect(disc).not.toHaveClass("duet");
    expect(disc.className).not.toMatch(/duet-\d/);
  });

  it("names itself for assistive tech and marks the image decorative", () => {
    const { container } = render(<Avatar name="Женя" personId={11} photoUrl={PHOTO} />);
    expect(screen.getByLabelText("Женя")).toBeInTheDocument();
    // One accessible name per avatar: the wrapper's. The <img> must not announce a second.
    expect(photoOf(container)).toHaveAttribute("alt", "");
    expect(photoOf(container)).toHaveAttribute("aria-hidden", "true");
  });

  it("applies the named size classes", () => {
    for (const size of ["xs", "sm", "lg", "xl"] as const) {
      const { container } = render(<Avatar size={size} name="Женя" personId={11} />);
      expect(container.querySelector(".avatar")).toHaveClass(size);
    }
  });
});

describe("Avatar — when the photo does not load", () => {
  // THE CLASS OF BUG THIS CLOSES. A production CSP blocked every `blob:` preview for six weeks and
  // no screen looked broken: `.has-photo` only clears the border, so the failed <img> sat as a
  // TRANSPARENT square over the initials and the whole thing read as «this person has no photo».
  // A failure that renders as the success state is a failure nobody reports.

  it("falls back to the initials and the duet when the image errors", () => {
    const { container } = render(<Avatar name="Женя" personId={11} photoUrl={PHOTO} />);
    fireEvent.error(photoOf(container)!);

    expect(photoOf(container)).toBeNull();
    const disc = container.querySelector(".avatar")!;
    // `has-photo` must come OFF too, or the disc keeps the transparent border that made the
    // failure invisible in the first place.
    expect(disc).not.toHaveClass("has-photo");
    expect(disc).toHaveTextContent("Же");
    expect(disc).toHaveClass("duet", duetClass(11));
  });

  it("falls back for a roster photo as well as an explicit one", () => {
    const { container } = render(
      <AvatarPhotoProvider photos={{ "11": PHOTO }}>
        <Avatar name="Женя" personId={11} />
      </AvatarPhotoProvider>,
    );
    fireEvent.error(photoOf(container)!);
    expect(photoOf(container)).toBeNull();
    expect(container.querySelector(".avatar")).not.toHaveClass("has-photo");
  });

  it("gives a NEW url its own attempt after the previous one failed", () => {
    // The failure is remembered by URL, not as a latched boolean: the profile screen hands this
    // same component a fresh `?v=` url after every upload, and a latch would suppress the new
    // photo because the old one 404-ed.
    const { container, rerender } = render(
      <Avatar name="Женя" personId={11} photoUrl={PHOTO} />,
    );
    fireEvent.error(photoOf(container)!);
    expect(photoOf(container)).toBeNull();

    rerender(<Avatar name="Женя" personId={11} photoUrl="/api/users/42/photo/?v=new" />);
    expect(photoOf(container)).toHaveAttribute("src", "/api/users/42/photo/?v=new");
  });
});

describe("Avatar — where the photo comes from", () => {
  function WithRoster({
    persons,
    children,
  }: {
    persons: { id: number; photo_url: string | null }[];
    children: React.ReactNode;
  }) {
    const photos = useAvatarPhotoMap(persons);
    return <AvatarPhotoProvider photos={photos}>{children}</AvatarPhotoProvider>;
  }

  it("finds a photo in the roster by personId, with no prop threaded to the call site", () => {
    // THE CASCADE, in one assertion: the caller passes what it always passed (a name and an id)
    // and the photo arrives anyway. This is why Ф4 changed no screen.
    const { container } = render(
      <WithRoster persons={[{ id: 11, photo_url: PHOTO }]}>
        <Avatar name="Женя" personId={11} />
      </WithRoster>,
    );
    expect(photoOf(container)).toHaveAttribute("src", PHOTO);
  });

  it("leaves a person who is not in the roster on their duet", () => {
    const { container } = render(
      <WithRoster persons={[{ id: 11, photo_url: PHOTO }]}>
        <Avatar name="Галя" personId={12} />
      </WithRoster>,
    );
    expect(photoOf(container)).toBeNull();
  });

  it("lets an explicit photoUrl override the roster", () => {
    const { container } = render(
      <WithRoster persons={[{ id: 11, photo_url: PHOTO }]}>
        <Avatar name="Женя" personId={11} photoUrl="/local/preview.jpg" />
      </WithRoster>,
    );
    expect(photoOf(container)).toHaveAttribute("src", "/local/preview.jpg");
  });

  it("lets an explicit null SUPPRESS a roster photo", () => {
    // Not the same as omitting the prop. The profile screen relies on this while a freshly
    // cropped preview is on screen, so the avatar cannot flicker back to the stored photo.
    const { container } = render(
      <WithRoster persons={[{ id: 11, photo_url: PHOTO }]}>
        <Avatar name="Женя" personId={11} photoUrl={null} />
      </WithRoster>,
    );
    expect(photoOf(container)).toBeNull();
  });

  it("renders with no provider above it at all", () => {
    // AppShell's own tests mount the chrome bare; an avatar must not require the trip context.
    const { container } = render(<Avatar name="Женя" personId={11} />);
    expect(container.querySelector(".avatar")).toBeInTheDocument();
  });
});

describe("useAvatarPhotoMap", () => {
  function Probe({ persons }: { persons: { id: number; photo_url: string | null }[] }) {
    const map = useAvatarPhotoMap(persons);
    return <span data-testid="map">{JSON.stringify(map)}</span>;
  }

  it("keeps only the people who have a photo, keyed by string id", () => {
    render(
      <Probe
        persons={[
          { id: 11, photo_url: PHOTO },
          { id: 12, photo_url: null },
        ]}
      />,
    );
    expect(screen.getByTestId("map")).toHaveTextContent(JSON.stringify({ "11": PHOTO }));
  });

  it("returns the SAME object when a refetch changes nothing", () => {
    // The identity guard: `persons` is a fresh array on every TanStack refetch, and a new context
    // value would re-render every avatar in the tree for a roster poll that moved nothing.
    const seen: unknown[] = [];
    function Collect({ persons }: { persons: { id: number; photo_url: string | null }[] }) {
      seen.push(useAvatarPhotoMap(persons));
      return null;
    }
    const { rerender } = render(<Collect persons={[{ id: 11, photo_url: PHOTO }]} />);
    rerender(<Collect persons={[{ id: 11, photo_url: PHOTO }]} />);
    expect(seen).toHaveLength(2);
    expect(seen[0]).toBe(seen[1]);
  });

  it("returns a NEW object when a photo actually changes", () => {
    const seen: unknown[] = [];
    function Collect({ persons }: { persons: { id: number; photo_url: string | null }[] }) {
      seen.push(useAvatarPhotoMap(persons));
      return null;
    }
    const { rerender } = render(<Collect persons={[{ id: 11, photo_url: PHOTO }]} />);
    rerender(<Collect persons={[{ id: 11, photo_url: "/api/users/42/photo/?v=new" }]} />);
    expect(seen[0]).not.toBe(seen[1]);
  });
});
