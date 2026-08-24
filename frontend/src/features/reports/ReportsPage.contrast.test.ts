// ReportsPage.contrast.test.ts — the amber/mint pill on «Отчёты · По людям» must be READABLE,
// cents included, in both themes.
//
// Finding 32, second point. `.rep-pill` is the `.status` pill (design-system.css:481-483):
// `--credit` on `--credit-weak`, `--debit` on `--debit-weak`. ReportsPage.module.css then dimmed
// the currency symbol and the minor units inside it with `opacity: 0.78`, which took the debit
// pair to 2.98:1 — the screen whose entire job is «кто в плюсе» printing its cents at a third of
// the required contrast. Removing the opacity was NOT enough: the underlying `--debit` on
// `--debit-weak` pair measured 4.265:1 in the light theme, i.e. the pill was under AA before this
// stylesheet ever touched it (dark measured 8.12:1 and was never the problem).
//
// So this asserts the pair itself, at the alpha the stylesheet actually paints, in BOTH themes —
// the two halves of the same failure, in one place. It reads the CSS source (jsdom has no layout
// engine and no OKLCH support) and resolves the colours the same way styles.a11y.test.ts does:
// oklch -> Oklab -> linear sRGB -> gamma sRGB -> alpha composite -> WCAG relative luminance.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, it, expect } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const moduleCss = readFileSync(resolve(here, "ReportsPage.module.css"), "utf8");
const tokensCss = readFileSync(resolve(here, "../../styles/tokens.css"), "utf8");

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

/**
 * The alpha this stylesheet paints the pill's `.cur`/`.minor` at. Parsed rather than assumed, so
 * re-introducing `opacity` anywhere in that rule fails this test instead of silently dimming the
 * cents again.
 */
function pillMinorAlpha(): number {
  const rule = moduleCss
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .match(/:global\(\.rep-pill\)[^{}]*:global\(\.minor\)\s*\{([^{}]*)\}/);
  if (!rule) throw new Error("ReportsPage.module.css no longer styles .rep-pill .money .minor");
  const opacity = rule[1].match(/(?:^|[\s;])opacity\s*:\s*([\d.]+)/);
  return opacity ? Number(opacity[1]) : 1;
}

describe("the «По людям» net pill (.rep-pill, finding 32)", () => {
  const alpha = pillMinorAlpha();

  it.each([
    ["--debit", "--debit-weak", "light"],
    ["--debit", "--debit-weak", "dark"],
    ["--credit", "--credit-weak", "light"],
    ["--credit", "--credit-weak", "dark"],
  ] as const)("keeps %s on %s above 4.5:1 in the %s theme", (ink, plate, theme) => {
    // The pill is the ONLY place the trip's net position is stated, and its cents are part of the
    // amount — not decoration. WCAG 1.4.3 AA for text under 18.66px (the pill is 13.5px).
    const bg = token(plate, theme);
    const ratio = contrast(composite(token(ink, theme), bg, alpha), bg);
    expect(
      ratio,
      `${ink} on ${plate} renders at ${ratio.toFixed(2)}:1 (alpha ${alpha}) in the ${theme} theme`,
    ).toBeGreaterThanOrEqual(4.5);
  });
});
