// csp.prod.test.ts — the production Content-Security-Policy contract.
//
// The CSP lives in frontend/nginx.conf and is only ever applied by the built container. Neither
// jsdom (which does not implement CSP) nor the Vite dev server (which sends no such header) can
// exercise it, so every mismatch between the policy and what the app actually loads is invisible
// until it is live — the theme-boot.js class of bug, where something that works all through
// development is silently killed in production with nothing visible in the UI.
//
// This file closes that gap statically: it reads the policy out of nginx.conf, reads what the
// application source really loads, and fails when the two disagree. It is deliberately driven by
// the SOURCE rather than by a hand-copied list, so that adding a new kind of resource to the app
// breaks the test instead of breaking production.
//
// Two structural facts it also pins:
//   * add_header is NOT inherited into a location that declares its own add_header, so the header
//     is repeated verbatim in every such location. Editing one copy and not the rest fixes the
//     policy on one route and leaves it broken on another — the copies must stay identical.
//   * 'self' does NOT cover the blob:, data: or filesystem: schemes (CSP3 §6.7.2.5). A source
//     that is a blob: URL must be listed by scheme or it is blocked.
//
// Plain node:fs, no jsdom — modelled on pwa.manifest.test.ts and styles/tokens.parity.test.ts.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url)); // .../frontend/src
const FRONTEND = resolve(HERE, "..");
const NGINX_CONF = readFileSync(resolve(FRONTEND, "nginx.conf"), "utf8");
const INDEX_HTML = readFileSync(resolve(FRONTEND, "index.html"), "utf8");

/** Every `add_header Content-Security-Policy "…"` in nginx.conf, with its 1-based line number. */
function cspHeaders(): { line: number; value: string }[] {
  const found: { line: number; value: string }[] = [];
  NGINX_CONF.split("\n").forEach((text, i) => {
    const m = /add_header\s+Content-Security-Policy\s+"([^"]*)"/.exec(text);
    if (m) found.push({ line: i + 1, value: m[1] });
  });
  return found;
}

/** A policy string → directive name → source list. */
function parsePolicy(value: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const chunk of value.split(";")) {
    const parts = chunk.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) continue;
    out.set(parts[0].toLowerCase(), parts.slice(1));
  }
  return out;
}

/**
 * The sources a FETCH directive really resolves to, i.e. after the default-src fallback that
 * img-src/style-src/font-src/script-src/connect-src/… inherit when absent. Returns null for a
 * directive that has neither its own value nor a default-src to fall back to (form-action and
 * frame-ancestors do not fall back — left out, they are simply unset).
 */
function effective(policy: Map<string, string[]>, directive: string): string[] | null {
  return policy.get(directive) ?? policy.get("default-src") ?? null;
}

/**
 * The origins an HTML document loads a subresource from, i.e. the absolute `src=`/`href=` values.
 * Relative URLs are same-origin by construction and covered by 'self'; only these need a directive.
 */
function externalOrigins(html: string): string[] {
  return [...html.matchAll(/(?:src|href)\s*=\s*"(https?:\/\/[^"]+)"/g)].map(
    (m) => new URL(m[1]).origin,
  );
}

/** Every non-test source file under src/, as text. */
function appSources(): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const abs = join(dir, entry);
      if (statSync(abs).isDirectory()) {
        walk(abs);
        continue;
      }
      if (!/\.(ts|tsx|css)$/.test(abs)) continue;
      if (/\.test\.[tj]sx?$/.test(abs)) continue;
      if (abs.includes(`${sep}test${sep}`)) continue;
      out.push({ path: abs, text: readFileSync(abs, "utf8") });
    }
  };
  walk(HERE);
  return out;
}

const HEADERS = cspHeaders();
const POLICY = parsePolicy(HEADERS[0]?.value ?? "");

describe("the production CSP is repeated intact in every location that sets headers", () => {
  it("nginx.conf carries a policy in the server block and in each header-setting location", () => {
    // server, = /index.html, = /manifest.webmanifest, the unhashed-asset regex, /assets/.
    expect(HEADERS.length).toBeGreaterThanOrEqual(5);
  });

  it("every block that re-asserts the security headers re-asserts the POLICY too", () => {
    // The count is not a formality. Because add_header does not inherit, a NEW location that
    // copies the three cheap headers and forgets this one is served with NO policy at all — the
    // worst outcome of the set, and the one an "are all copies identical" check cannot see,
    // since a missing copy is not a drifted copy. Anchor on X-Content-Type-Options: it marks
    // exactly the blocks that opted out of inheritance.
    const nosniff = NGINX_CONF.match(/add_header\s+X-Content-Type-Options/g) ?? [];
    expect(
      HEADERS.length,
      `${nosniff.length} block(s) set X-Content-Type-Options but only ${HEADERS.length} set a CSP` +
        " — a location that declares its own add_header loses ALL the inherited ones",
    ).toBe(nosniff.length);
  });

  it("all copies are byte-identical", () => {
    // A location's own add_header DROPS the server-level ones, so a policy fixed in one copy and
    // not the others is fixed on one route only. `= /index.html` in particular serves the SPA
    // document after the try_files rewrite — the copy an app bug would hide behind.
    const distinct = new Set(HEADERS.map((h) => h.value));
    expect(
      [...distinct],
      `CSP copies drifted apart at nginx.conf lines ${HEADERS.map((h) => h.line).join(", ")}`,
    ).toHaveLength(1);
  });
});

describe("img-src covers everything the app puts in an <img>", () => {
  it("allows blob:, because the profile photo preview is an object URL", () => {
    // ProfilePage renders the cropped square from URL.createObjectURL() through <Avatar photoUrl>
    // → <img src>, and lib/photo.ts decodes through `new Image()` on the same kind of URL on
    // browsers without createImageBitmap. 'self' does not cover the blob: scheme, so without this
    // token the preview is blocked: the user is asked to confirm a crop they cannot see.
    const users = appSources().filter((f) => f.text.includes("URL.createObjectURL("));
    expect(
      users.map((f) => f.path),
      "no object URLs left in the app — this test's premise needs revisiting",
    ).not.toHaveLength(0);

    for (const header of HEADERS) {
      const imgSrc = effective(parsePolicy(header.value), "img-src") ?? [];
      expect(imgSrc, `nginx.conf:${header.line} img-src`).toContain("blob:");
    }
  });

  // 'self' is load-bearing: /api/receipts/:id/ and the profile photo URL are same-origin. data: is
  // a STANDING allowance with no current user — nothing in src/ or in the built bundle emits a
  // data: image today. It is pinned here so that dropping it is a deliberate edit rather than a
  // side effect, not because something would break.
  it("allows 'self' (the auth-gated receipt and photo endpoints) and data:", () => {
    for (const header of HEADERS) {
      const imgSrc = effective(parsePolicy(header.value), "img-src") ?? [];
      expect(imgSrc, `nginx.conf:${header.line} img-src`).toContain("'self'");
      expect(imgSrc, `nginx.conf:${header.line} img-src`).toContain("data:");
    }
  });
});

describe("the policy matches the external origins the stylesheets really pull", () => {
  it("style-src lists every host imported by the app's CSS", () => {
    const imported = new Set<string>();
    for (const file of appSources()) {
      if (!file.path.endsWith(".css")) continue;
      for (const m of file.text.matchAll(/@import\s+url\(\s*['"]?(https?:\/\/[^'")]+)/g)) {
        imported.add(new URL(m[1]).origin);
      }
    }
    expect([...imported], "the CSS no longer imports anything external").not.toHaveLength(0);
    const styleSrc = effective(POLICY, "style-src") ?? [];
    for (const origin of imported) expect(styleSrc).toContain(origin);
  });

  it("font-src lists the host the imported font stylesheet fetches its files from", () => {
    // fonts.googleapis.com serves only the @font-face CSS; the .woff2 files come from
    // fonts.gstatic.com, which is a different origin and therefore a different directive.
    const styleSrc = effective(POLICY, "style-src") ?? [];
    const fontSrc = effective(POLICY, "font-src") ?? [];
    if (styleSrc.includes("https://fonts.googleapis.com")) {
      expect(fontSrc).toContain("https://fonts.gstatic.com");
    }
  });

  it("style-src keeps 'unsafe-inline' while the UI uses inline style attributes", () => {
    const inlineStyled = appSources().some((f) => /\sstyle=\{\{/.test(f.text));
    if (inlineStyled) expect(effective(POLICY, "style-src") ?? []).toContain("'unsafe-inline'");
  });
});

describe("script-src has no 'unsafe-inline', so nothing may be inlined into the document", () => {
  it("index.html has no inline script body", () => {
    // The same trap as the CSP itself: an inline bootstrap runs in dev and is dropped in prod.
    // theme-boot.js is a linked file for exactly this reason; this keeps it that way.
    const bodies = [...INDEX_HTML.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((m) =>
      m[1].trim(),
    );
    expect(bodies.filter(Boolean)).toHaveLength(0);
  });

  it("index.html pulls nothing from an origin the policy does not list", () => {
    // The entry document is the one file a "just add the CDN tag" fix lands in, and it is not
    // covered by the source scan above (it is not under src/). Any absolute URL it references has
    // to be an origin the policy already names, or the tag is dead on arrival in production.
    const allowed = new Set<string>();
    for (const sources of POLICY.values()) {
      for (const source of sources) {
        if (/^https?:\/\//.test(source)) allowed.add(new URL(source).origin);
      }
    }
    // The scan first has to be shown to see anything at all: today index.html references no
    // absolute URL, so asserting over it alone would pass whether the regex works or not — the
    // vacuous-green shape this whole file exists to avoid.
    expect(externalOrigins('<script src="https://cdn.example.com/x.js"></script>')).toEqual([
      "https://cdn.example.com",
    ]);

    for (const origin of externalOrigins(INDEX_HTML)) {
      expect(allowed, `index.html loads from ${origin}, which no CSP directive allows`).toContain(
        origin,
      );
    }
  });

  it("no directive quietly re-opens inline scripting", () => {
    const scriptSrc = effective(POLICY, "script-src") ?? [];
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("'unsafe-eval'");
  });
});

describe("the directives that do not fall back to default-src are set explicitly", () => {
  it("object-src, base-uri, frame-ancestors and form-action are all pinned", () => {
    // frame-ancestors and form-action have NO default-src fallback: left out, they are unset and
    // a form can post to any origin. object-src and base-uri would fall back here, but are
    // spelled out so the intent survives a future default-src change.
    for (const header of HEADERS) {
      const policy = parsePolicy(header.value);
      expect(policy.get("object-src"), `nginx.conf:${header.line}`).toEqual(["'none'"]);
      expect(policy.get("frame-ancestors"), `nginx.conf:${header.line}`).toEqual(["'none'"]);
      expect(policy.get("base-uri"), `nginx.conf:${header.line}`).toEqual(["'self'"]);
      expect(policy.get("form-action"), `nginx.conf:${header.line}`).toEqual(["'self'"]);
    }
  });
});
