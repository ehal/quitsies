// pwa.manifest.test.ts — the installability contract (FE-07).
//
// Everything a PWA needs to install lives in static files that no other test touches: index.html's
// head, public/manifest.webmanifest, and a handful of PNG binaries. Their failure mode is silent —
// a manifest that references an icon which is not on disk, or a PNG whose real pixel size does not
// match its declared `sizes`, makes Chrome refuse the install with nothing visible in the app to
// explain it. So the checks here are deliberately mechanical:
//
//   1. index.html declares the manifest, the theme colour, the apple-touch-icon and viewport-fit.
//   2. The manifest parses and carries the fields an install actually reads.
//   3. EVERY icon referenced — from either file — exists in public/.
//   4. The PNGs are really the size they claim (read straight out of the IHDR header).
//   5. The <meta name="theme-color"> and the manifest's theme_color agree. They are hand-copied
//      sRGB conversions of an OKLCH design token (style-dictionary does not emit sRGB), so this is
//      the only thing standing between a token change and a mismatched status bar.
//   6. (Ф1) The theme bootstrap is a real, linked FILE and it agrees with lib/theme.ts about the
//      storage key. Both halves fail silently: an inline script would be killed by the production
//      CSP, and a drifted key would make the saved theme quietly stop applying before paint.
//
// Modelled on styles/tokens.parity.test.ts — plain node:fs, no jsdom features needed.

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url)); // .../frontend/src
const PUBLIC_DIR = resolve(HERE, "../public");
const INDEX_HTML = readFileSync(resolve(HERE, "../index.html"), "utf8");
const MANIFEST_PATH = resolve(PUBLIC_DIR, "manifest.webmanifest");

interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}
interface Manifest {
  id: string;
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: string;
  theme_color: string;
  background_color: string;
  icons: ManifestIcon[];
}

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as Manifest;

/** The real pixel dimensions of a PNG, straight from its IHDR (bytes 16..23, big-endian). */
function pngSize(absPath: string): { width: number; height: number } {
  const buf = readFileSync(absPath);
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < signature.length; i += 1) {
    if (buf[i] !== signature[i]) throw new Error(`${absPath} is not a PNG`);
  }
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** Every `href="/…"` referenced from index.html's icon/manifest links. */
function headHrefs(): string[] {
  return [...INDEX_HTML.matchAll(/(?:href)="(\/[^"]+)"/g)].map((m) => m[1]);
}

describe("index.html — the PWA head", () => {
  it("links the manifest and the iOS home-screen icon", () => {
    expect(INDEX_HTML).toContain('rel="manifest"');
    expect(INDEX_HTML).toContain('href="/manifest.webmanifest"');
    // iOS ignores the manifest's icons entirely for «На экран Домой» and will not take an SVG.
    expect(INDEX_HTML).toContain('rel="apple-touch-icon"');
  });

  it("opts into the standalone launch on both platforms", () => {
    expect(INDEX_HTML).toContain('name="apple-mobile-web-app-capable" content="yes"');
    expect(INDEX_HTML).toContain('name="mobile-web-app-capable" content="yes"');
  });

  it("sets viewport-fit=cover so the safe-area insets are live", () => {
    // Without it env(safe-area-inset-*) resolves to 0 and the padding added to .app-header /
    // .sheet for the notch and the home indicator silently does nothing.
    expect(INDEX_HTML).toMatch(/name="viewport"[^>]*viewport-fit=cover/);
  });
});

describe("manifest.webmanifest — the install contract", () => {
  it("declares every field an install reads", () => {
    expect(manifest.id).toBe("/");
    expect(manifest.name).toBe("Quitsies");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.display).toBe("standalone");
    expect(manifest.theme_color).toMatch(/^#[0-9A-F]{6}$/);
    expect(manifest.background_color).toMatch(/^#[0-9A-F]{6}$/);
  });

  it("keeps short_name short enough for a home-screen label", () => {
    // Launcher labels truncate past ~12 characters, and a truncated name is worse than a terse one.
    expect(manifest.short_name.length).toBeLessThanOrEqual(12);
  });

  it("offers the 192 and 512 `any` icons plus a maskable one", () => {
    const bySize = (s: string) =>
      manifest.icons.filter((i) => i.sizes === s && (i.purpose ?? "any").includes("any"));
    expect(bySize("192x192").length).toBeGreaterThan(0);
    expect(bySize("512x512").length).toBeGreaterThan(0);
    // Without a maskable icon Android crops the square artwork into its own mask, clipping the
    // glyph's corners — the maskable one is full-bleed with the glyph inside the safe circle.
    expect(manifest.icons.some((i) => i.purpose === "maskable")).toBe(true);
  });
});

describe("the icon files themselves", () => {
  it("every icon the manifest names exists on disk", () => {
    // The single most common silent installability killer: a manifest that points at nothing.
    for (const icon of manifest.icons) {
      expect(existsSync(resolve(PUBLIC_DIR, `.${icon.src}`)), `missing ${icon.src}`).toBe(true);
    }
  });

  it("every icon index.html links exists on disk", () => {
    for (const href of headHrefs()) {
      expect(existsSync(resolve(PUBLIC_DIR, `.${href}`)), `missing ${href}`).toBe(true);
    }
  });

  it("every PNG is really the size it claims", () => {
    for (const icon of manifest.icons) {
      if (icon.type !== "image/png") continue;
      const [w, h] = icon.sizes.split("x").map(Number);
      expect(pngSize(resolve(PUBLIC_DIR, `.${icon.src}`)), `${icon.src}`).toEqual({
        width: w,
        height: h,
      });
    }
  });

  it("the apple-touch-icon is 180x180", () => {
    expect(pngSize(resolve(PUBLIC_DIR, "apple-touch-icon.png"))).toEqual({
      width: 180,
      height: 180,
    });
  });
});

/** Every `<meta name="theme-color">`, as {media, content}. Order follows the document. */
function themeColorMetas(): { media: string | null; content: string }[] {
  return [...INDEX_HTML.matchAll(/<meta\s+name="theme-color"[^>]*>/g)].map((tag) => ({
    media: tag[0].match(/media="([^"]+)"/)?.[1] ?? null,
    content: (tag[0].match(/content="(#[0-9A-Fa-f]{6})"/) ?? [])[1] ?? "",
  }));
}

describe("colour parity with the design tokens", () => {
  it("declares a theme-color per scheme (Ф1)", () => {
    // The status bar has to follow the theme too, or a dark app wears a cream band across the top.
    const metas = themeColorMetas();
    const light = metas.find((m) => m.media?.includes("light"));
    const dark = metas.find((m) => m.media?.includes("dark"));
    expect(light, "no light theme-color meta").toBeDefined();
    expect(dark, "no dark theme-color meta").toBeDefined();
    expect(light?.content).not.toBe(dark?.content);
  });

  it("the LIGHT theme-color matches the manifest's theme_color", () => {
    // Both are hand-copied sRGB conversions of --bg (oklch(98.5% 0.004 75)); style-dictionary does
    // not emit sRGB, so nothing derives them automatically. A token change that updates only one of
    // them leaves the Android status bar drawing a band against the header it is meant to blend
    // into — visible on every screen, and easy to miss in review.
    //
    // Only the light one: a web app manifest has no media-aware colour, so it carries the light
    // value and the metas above are what actually switch.
    const light = themeColorMetas().find((m) => m.media?.includes("light"));
    expect(light?.content.toUpperCase()).toBe(manifest.theme_color.toUpperCase());
  });

  it("the DARK theme-color is --bg dark, oklch(17.5% 0.008 60) in sRGB", () => {
    const dark = themeColorMetas().find((m) => m.media?.includes("dark"));
    expect(dark?.content.toUpperCase()).toBe("#13100D");
  });
});

describe("the theme bootstrap (Ф1)", () => {
  const BOOT = resolve(PUBLIC_DIR, "theme-boot.js");

  it("index.html loads it as a real file, not as an inline script", () => {
    // The production CSP is `default-src 'self'` with no 'unsafe-inline' for scripts
    // (frontend/nginx.conf), so an inline bootstrap works in dev and is blocked in prod — the
    // worst possible split, and invisible from inside the app.
    expect(INDEX_HTML).toContain('<script src="/theme-boot.js"></script>');
    expect(existsSync(BOOT)).toBe(true);
  });

  it("runs before the app bundle, so there is no flash of the wrong theme", () => {
    expect(INDEX_HTML.indexOf("/theme-boot.js")).toBeLessThan(
      INDEX_HTML.indexOf("/src/main.tsx"),
    );
  });

  it("agrees with lib/theme.ts about the key and the default", () => {
    // The bootstrap cannot import the module (that would need the bundler, which is the whole
    // point of not doing it), so the two carry the same literals and this is what keeps them
    // honest. A drift here does not throw — the saved theme just stops applying before paint.
    const boot = readFileSync(BOOT, "utf8");
    const module = readFileSync(resolve(HERE, "lib/theme.ts"), "utf8");
    const key = module.match(/THEME_STORAGE_KEY = "([^"]+)"/)?.[1];
    const fallback = module.match(/DEFAULT_THEME_PREF: ThemePref = "([^"]+)"/)?.[1];
    expect(key, "could not read THEME_STORAGE_KEY from lib/theme.ts").toBeTruthy();
    expect(boot).toContain(`STORAGE_KEY = "${key}"`);
    expect(boot).toContain(`DEFAULT = "${fallback}"`);
  });
});
