import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, it, expect } from "vitest";

// Contrast and geometry are decided in the stylesheets, and jsdom has no layout engine and no
// OKLCH support — so a rendering test cannot see either. This file asserts on the CSS SOURCE
// instead, the same way tokens.parity.test.ts does, and resolves the colours itself:
// oklch -> Oklab -> linear sRGB -> gamma sRGB -> alpha composite -> WCAG relative luminance.
// The implementation is calibrated against the numbers tokens.css states about itself
// («54% gives 4.89/5.10» — see --fg-subtle) and against a real browser's own compositor, which
// were measured during the review that produced these tests.

const here = dirname(fileURLToPath(import.meta.url));
const read = (name: string) => readFileSync(resolve(here, name), "utf8");

const designSystem = read("design-system.css");
const bookings = read("bookings.css");
const readScreens = read("read-screens.css");
const shopping = read("shopping.css");
const tokensCss = read("tokens.css");

/* ── colour ───────────────────────────────────────────────────────────────── */

type Rgb = [number, number, number];

/** oklch(L% C H) -> gamma-encoded sRGB in 0..1, gamut-clamped. */
function oklchToSrgb(lightness: number, chroma: number, hue: number): Rgb {
  const h = (hue * Math.PI) / 180;
  const a = chroma * Math.cos(h);
  const b = chroma * Math.sin(h);
  const l_ = lightness + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = lightness - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = lightness - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return linear.map((v) => {
    const c = Math.min(1, Math.max(0, v));
    return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  }) as Rgb;
}

function relativeLuminance([r, g, b]: Rgb): number {
  const lin = [r, g, b].map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrast(fg: Rgb, bg: Rgb): number {
  const a = relativeLuminance(fg);
  const b = relativeLuminance(bg);
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

/** `opacity` composites in gamma space, exactly as a browser paints it. */
function composite(fg: Rgb, bg: Rgb, alpha: number): Rgb {
  return fg.map((c, i) => alpha * c + (1 - alpha) * bg[i]) as Rgb;
}

/* ── token resolution ─────────────────────────────────────────────────────── */

const lightBlock = tokensCss.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
const darkBlock = tokensCss.match(/\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";

/** Resolve `--name` to sRGB in one theme. Dark falls back to the light value, as the cascade does. */
function token(name: string, theme: "light" | "dark"): Rgb {
  const block = theme === "dark" ? darkBlock : lightBlock;
  const grab = (source: string) =>
    source.match(new RegExp(`(?:^|[\\s;{])${name}\\s*:\\s*([^;]+);`, "m"))?.[1];
  const raw = (grab(block) ?? grab(lightBlock))?.trim();
  if (!raw) throw new Error(`tokens.css declares no ${name}`);
  const m = raw.match(/oklch\(\s*([\d.]+)%\s+([\d.]+)\s+([\d.]+)/);
  if (!m) throw new Error(`${name} is not a plain oklch colour: ${raw}`);
  return oklchToSrgb(Number(m[1]) / 100, Number(m[2]), Number(m[3]));
}

/* ── rule parsing ─────────────────────────────────────────────────────────── */

function parseDeclarations(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const decl of body.replace(/\/\*[\s\S]*?\*\//g, "").split(";")) {
    const idx = decl.indexOf(":");
    if (idx === -1) continue;
    out[decl.slice(0, idx).trim()] = decl.slice(idx + 1).trim();
  }
  return out;
}

const normalise = (selector: string) => selector.replace(/\s+/g, " ").trim();

/**
 * Declarations of every rule whose selector list is exactly `selector` (whitespace-insensitive),
 * in source order. `.sheet` legitimately appears twice — the base rule and the desktop override.
 */
function rulesFor(css: string, selector: string): Record<string, string>[] {
  const want = normalise(selector);
  const found = rules(css)
    .filter((rule) => normalise(rule.selector) === want)
    .map((rule) => parseDeclarations(rule.body));
  if (found.length === 0) throw new Error(`no rule found for selector \`${want}\``);
  return found;
}

/** Declarations of the FIRST rule with this selector, last-wins within the rule. */
function declarationsOf(css: string, selector: string): Record<string, string> {
  return rulesFor(css, selector)[0];
}

/** Every `selector { body }` pair in a stylesheet, comments stripped. */
function rules(css: string): { selector: string; body: string }[] {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: { selector: string; body: string }[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped)) !== null) {
    out.push({ selector: m[1].trim(), body: m[2] });
  }
  return out;
}

/* ── 1. the bottom sheet must be a scroll container ───────────────────────── */

describe("bottom sheet (design-system.css .sheet)", () => {
  // A sheet is `position: fixed; bottom: 0` — it grows UPWARD off the top of the viewport and the
  // document does not scroll to reach it. The checkout sheet on a six-person trip measures 761px
  // against a 659px visible area: its heading and its total field sit above the screen edge, and
  // the sheet covers the whole scrim, so on a touch device there is no way to scroll to them and
  // no way out. Nothing but a height cap plus its own overflow can fix that, and it has to live
  // on `.sheet` so it holds for every sheet rather than for the one that happened to grow.
  const [sheet, desktopSheet] = rulesFor(designSystem, ".sheet");

  it("caps its height against the viewport", () => {
    expect(sheet["max-height"], ".sheet must cap its height or it grows off-screen").toBeDefined();
    expect(sheet["max-height"]).toMatch(/dvh|vh/);
  });

  it("scrolls its own overflow", () => {
    expect(sheet["overflow-y"], ".sheet content above the cap must be reachable").toBe("auto");
  });

  it("contains the overscroll so the page behind does not move", () => {
    expect(sheet["overscroll-behavior"]).toBe("contain");
  });

  it("also caps the centred desktop dialog", () => {
    // >=1024px it is `top: 50%; translate(-50%,-50%)` — an over-tall dialog then loses BOTH ends,
    // heading above the viewport and the confirm button below it.
    expect(desktopSheet, "the >=1024px override must exist").toBeDefined();
    expect(desktopSheet["max-height"], "the desktop dialog needs its own cap").toBeDefined();
  });
});

/* ── 2. the pin bell: non-text contrast + target size ─────────────────────── */

describe("thread pin bell (bookings.css .thread-pin-btn)", () => {
  const pin = declarationsOf(bookings, ".thread-pin-btn");
  const colorVar = pin["color"]?.match(/var\((--[a-z-]+)\)/)?.[1] ?? "--fg";
  const alpha = pin["opacity"] ? Number(pin["opacity"]) : 1;

  it.each(["light", "dark"] as const)(
    "clears the 3:1 non-text floor at rest in the %s theme",
    (theme) => {
      // WCAG 1.4.11. At rest is the only state a touch user ever sees: there is no hover on a
      // phone and no focus before the tap. `opacity: 0.55` on --fg-subtle measured 2.18 (light)
      // and 2.47 (dark) — the bell is the only visible hint that a message can be pinned.
      const ratio = contrast(
        composite(token(colorVar, theme), token("--surface", theme), alpha),
        token("--surface", theme),
      );
      expect(ratio, `.thread-pin-btn at rest is ${ratio.toFixed(2)}:1 on --surface`).toBeGreaterThanOrEqual(3);
    },
  );

  it("is at least a 24x24 target", () => {
    // WCAG 2.5.8. A 15px icon in --sp-1 padding is 23x23.
    const px = (value: string | undefined) => (value ? Number(value.replace("px", "")) : 0);
    expect(px(pin["min-width"]), ".thread-pin-btn min-width").toBeGreaterThanOrEqual(24);
    expect(px(pin["min-height"]), ".thread-pin-btn min-height").toBeGreaterThanOrEqual(24);
  });
});

/* ── 3. the minor units of a signed amount ────────────────────────────────── */

describe("signed money (read-screens.css .money.credit/.debit .cur/.minor)", () => {
  const signedParts = declarationsOf(
    readScreens,
    ".money.credit .cur,\n.money.credit .minor,\n.money.debit .cur,\n.money.debit .minor",
  );
  const alpha = signedParts["opacity"] ? Number(signedParts["opacity"]) : 1;

  it.each([
    ["--credit", "light"],
    ["--credit", "dark"],
    ["--debit", "light"],
    ["--debit", "dark"],
  ] as const)("keeps %s minor units above 4.5:1 in the %s theme", (name, theme) => {
    // `color: inherit` takes the signed colour, which passes on its own (--debit is 4.88:1 on a
    // white card). `opacity: 0.72` dropped it to 2.96 — so «−€118.00» showed its digits and lost
    // its currency symbol and its cents, on the screen whose whole job is the exact amount.
    const ratio = contrast(
      composite(token(name, theme), token("--surface", theme), alpha),
      token("--surface", theme),
    );
    expect(ratio, `${name} .minor renders at ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
  });
});

/* ── 4. avatar-stack separators vs the payer ring ─────────────────────────── */

describe("avatar stacks (the box-shadow rule in design-system.css)", () => {
  // box-shadow is ONE property, and a stack selector (`.x .avatar + .avatar`, three classes)
  // outranks `.avatar.payer` (two). A bare separator shadow therefore does not sit beside the
  // payer ring — it DELETES it. The two sanctioned answers are `:not(.payer)` on the separator
  // (when some of the stack can be a payer) or restating the composite (when all of them are).
  it.each([
    ["design-system.css", designSystem],
    ["bookings.css", bookings],
    ["read-screens.css", readScreens],
    ["shopping.css", shopping],
  ])("%s writes no unguarded separator shadow", (_name, css) => {
    const offenders = rules(css)
      .filter(({ selector, body }) => /\.avatar\s*\+\s*\.avatar/.test(selector) && /box-shadow\s*:/.test(body))
      .filter(({ selector }) => !selector.includes(":not(.payer)") && !selector.includes(".payer"))
      .map(({ selector }) => selector);
    expect(offenders, "these separators erase the payer's accent ring").toEqual([]);
  });
});
