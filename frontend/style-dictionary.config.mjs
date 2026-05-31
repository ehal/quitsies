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

import StyleDictionary from "style-dictionary";

// --- custom name transform: token.path -> bare flat CSS var name ---
StyleDictionary.registerTransform({
  name: "name/tbp-flat",
  type: "name",
  transform: (token) => {
    const [group] = token.path;
    const last = token.path[token.path.length - 1];
    if (group === "space") return `sp-${last}`;
    if (group === "radius") return `r-${last}`;
    if (group === "size") return last === "rail" ? "rail-w" : last; // container, shell-max
    if (group === "type" && token.path[1] === "family") return `font-${last}`;
    if (group === "motion" && token.path[1] === "duration") return `dur-${last}`;
    if (group === "motion" && token.path[1] === "easing") return `ease-${last}`;
    return last; // color.semantic.*, shadow.* -> bare semantic name (bg, fg-muted, e1, accent-ring, ...)
  },
});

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
    // border.* hairline/strong are not :root vars in design-system.css
    return false;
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
          format: "css/variables",
          filter: "tbp/consumed",
          options: { outputReferences: false },
        },
      ],
    },
  },
});

await sd.buildAllPlatforms(); // ESM, async (v5)
