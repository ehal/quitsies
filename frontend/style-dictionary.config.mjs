// frontend/style-dictionary.config.mjs
// Source: styledictionary.com v5 API (ESM, async StyleDictionary instance).
//
// Generates frontend/src/styles/tokens.css from the reconciled build input
// frontend/tokens.build.json (NEVER design/tokens.json). A custom name-type
// transform (`name/tbp-flat`) emits the EXACT flat CSS variable names that
// design/design-system.css already consumes (`space.4` -> `--sp-4`,
// `radius.md` -> `--r-md`, `shadow.e1` -> `--e1`, `color.semantic.fg-muted`
// -> `--fg-muted`, `size.rail` -> `--rail-w`, ...). SD prepends `--`.
//
// outputReferences:false -> every semantic alias resolves to a LITERAL value,
// matching the hand-tuned :root (design-system.css L21-73) which carries no
// var() references. A filter emits ONLY the flat vars the component classes
// consume (primitives, border.*, icon/tap/avatar sizes and space.0 are
// excluded so no stray --0/--warmgray-* leak into :root). color/css and
// size/rem are intentionally OMITTED so OKLCH colors and px sizes pass through
// verbatim (per RESEARCH §Style Dictionary v5 Pipeline build-wiring note).
//
// Ф1 — DARK THEME. tokens.dark.json carries a SECOND value for the SAME token
// names (colors + shadows only; radii/space/type/motion are theme-invariant).
// It is not a separate SD platform: its values are all literals, so the format
// below walks it directly with the same flat-name rule and appends two more
// blocks to the ONE generated file:
//
//     :root                                  { light }
//     [data-theme="dark"]                    { dark  }
//     @media (prefers-color-scheme: dark) {
//       [data-theme="system"], :root:not([data-theme]) { dark }
//     }
//
// `[data-theme="system"]` is the default the app writes on <html> (lib/theme.ts,
// stamped by public/theme-boot.js before first paint — a file rather than an
// inline script, because the production CSP forbids inline ones). The bare
// `:root:not([data-theme])` sibling keeps a dark-preferring OS correct in the
// instant before that script runs and in any context that renders the CSS
// without the app (Storybook-ish previews, a printed stylesheet).

import { readFileSync } from "node:fs";
import StyleDictionary from "style-dictionary";

// --- the ONE naming rule, shared by the light build and the dark walk -------
function flatName(path) {
  const [group] = path;
  const last = path[path.length - 1];
  if (group === "space") return `sp-${last}`;
  if (group === "radius") return `r-${last}`;
  if (group === "size") return last === "rail" ? "rail-w" : last; // container, shell-max
  if (group === "type" && path[1] === "family") return `font-${last}`;
  if (group === "motion" && path[1] === "duration") return `dur-${last}`;
  if (group === "motion" && path[1] === "easing") return `ease-${last}`;
  if (group === "duet") return `duet-${path[1]}-${path[2]}`; // duet.3.b -> --duet-3-b
  if (group === "brand") return `brand-${last}`; // brand.segment -> --brand-segment
  return last; // color.semantic.*, shadow.* -> bare semantic name (bg, fg-muted, e1, accent-ring, ...)
}

// --- custom name transform: token.path -> bare flat CSS var name ---
StyleDictionary.registerTransform({
  name: "name/tbp-flat",
  type: "name",
  transform: (token) => flatName(token.path),
});

// Top-level groups that reach the stylesheet at all. The filter below decides WHICH tokens
// inside them ship; this set is what darkDeclarations() checks a dark token against, so the two
// value sets cannot drift into carrying different names.
const CONSUMED_GROUPS = new Set(["color", "space", "size", "radius", "shadow", "type", "motion", "duet", "brand"]);

// --- filter: emit ONLY the flat vars design-system.css consumes ---
StyleDictionary.registerFilter({
  name: "tbp/consumed",
  filter: (token) => {
    const [group, sub] = token.path;
    // color: only the semantic aliases (never the raw primitive palette)
    if (group === "color") return sub === "semantic";
    // space: the 4px scale 1..16 (drop the 0 token — design-system.css has no --sp-0)
    if (group === "space") return token.path[token.path.length - 1] !== "0";
    // size: only the three layout sizes (drop icon-*/tap-min/avatar)
    if (group === "size") return ["container", "rail", "shell-max"].includes(token.path[token.path.length - 1]);
    if (group === "radius") return true;
    if (group === "shadow") return true;
    // type: only the font families (weight/scale/numeric are class-level, not :root vars)
    if (group === "type") return sub === "family";
    if (group === "motion") return true;
    // duet.*: the 8 fallback-avatar gradients (.avatar.duet-N reads --duet-N-a/b/c)
    if (group === "duet") return true;
    // brand.*: the «Донат» tile (.brand-tile / components/BrandMark.tsx)
    if (group === "brand") return true;
    // border.* hairline/strong are not :root vars in design-system.css
    return false;
  },
});

// --- the dark overlay, flattened to [name, value, description] triples ------
// Walked by hand rather than run through SD: every value is a literal (no {alias}
// references), so the whole of SD's resolution machinery would be a no-op here,
// and one generated file beats two plus a concat step.
//
// That shortcut costs two of SD's safety nets, so both are re-asserted here — and
// LOUDLY, because the parity test only checks that a name is DECLARED, never that
// its value is usable. Without these, an `{alias}` would ship the literal string
// `{color.semantic.bg}` as a CSS value and an unfiltered group would ship stray
// vars, both with a green build and a green test suite.
function darkDeclarations(filePath) {
  const tree = JSON.parse(readFileSync(filePath, "utf8"));
  const out = [];
  const walk = (node, path) => {
    if (node == null || typeof node !== "object") return;
    if (Object.hasOwn(node, "$value")) {
      const name = flatName(path);
      if (typeof node.$value === "string" && /^\{.*\}$/.test(node.$value.trim())) {
        throw new Error(
          `tokens.dark.json: ${path.join(".")} is an alias (${node.$value}). The dark set is ` +
            `walked directly, so references are never resolved — write the literal value.`,
        );
      }
      if (!CONSUMED_GROUPS.has(path[0])) {
        throw new Error(
          `tokens.dark.json: ${path.join(".")} is in group "${path[0]}", which the light build ` +
            `filters out — it would emit --${name} into the dark blocks and nowhere else.`,
        );
      }
      out.push({ name, value: node.$value, description: node.$description });
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (key.startsWith("$")) continue;
      walk(child, [...path, key]);
    }
  };
  walk(tree, []);
  return out;
}

const DARK = darkDeclarations("tokens.dark.json");

function block(selector, declarations, indent = "  ", outdent = "") {
  const body = declarations
    .map(({ name, value, description }) =>
      `${indent}--${name}: ${value};${description ? ` /** ${description} */` : ""}`,
    )
    .join("\n");
  return `${outdent}${selector} {\n${body}\n${outdent}}`;
}

// --- format: :root (light, from the dictionary) + the two dark blocks -------
StyleDictionary.registerFormat({
  name: "tbp/css-themed",
  format: ({ dictionary }) => {
    const light = dictionary.allTokens.map((token) => ({
      name: token.name,
      value: token.$value ?? token.value,
      description: token.$description ?? token.comment,
    }));
    return [
      "/**",
      " * Do not edit directly, this file was auto-generated.",
      " *",
      " * Light values come from tokens.build.json, dark from tokens.dark.json.",
      " * Same names, two value sets — see style-dictionary.config.mjs.",
      " */",
      "",
      block(":root", light),
      "",
      "/* ── dark: an explicit user choice ─────────────────────────────────────── */",
      block('[data-theme="dark"]', DARK),
      "",
      "/* ── dark: «как в системе» (the default) ───────────────────────────────── */",
      "@media (prefers-color-scheme: dark) {",
      block('[data-theme="system"],\n  :root:not([data-theme])', DARK, "    ", "  "),
      "}",
      "",
    ].join("\n");
  },
});

const sd = new StyleDictionary({
  source: ["tokens.build.json"], // the reconciled COPY, never design/tokens.json
  platforms: {
    css: {
      transforms: ["attribute/cti", "name/tbp-flat"],
      buildPath: "src/styles/",
      files: [
        {
          destination: "tokens.css",
          format: "tbp/css-themed",
          filter: "tbp/consumed",
          options: { outputReferences: false },
        },
      ],
    },
  },
});

await sd.buildAllPlatforms(); // ESM, async (v5)
