/* theme-boot.js — set <html data-theme> BEFORE first paint (Ф1 §2).
 *
 * A separate FILE, not an inline <script>, on purpose: the production CSP is
 * `default-src 'self'` with no 'unsafe-inline' for scripts (frontend/nginx.conf), so an inline
 * bootstrap would be blocked in production and work perfectly in dev — the worst possible split.
 * Loaded synchronously from <head>, so it runs before the first paint and there is no flash.
 *
 * What it does NOT do is resolve the theme. It copies the stored PREFERENCE onto the element
 * verbatim and leaves the resolving to CSS (tokens.css: [data-theme="dark"], and inside
 * @media (prefers-color-scheme: dark) also [data-theme="system"]). A dark-preferring device with
 * no stored choice is already correct before this file runs, via :root:not([data-theme]).
 *
 * The key and the default are DUPLICATED from src/lib/theme.ts — a module import here would need
 * the bundler, which is the whole thing being avoided. The «the theme bootstrap (Ф1)» block in
 * src/pwa.manifest.test.ts reads both files and fails if the two ever drift.
 */
(function () {
  var STORAGE_KEY = "quitsies.theme";
  var DEFAULT = "system";
  var pref = DEFAULT;
  try {
    var stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === "light" || stored === "dark" || stored === "system") pref = stored;
  } catch (e) {
    /* private mode / storage disabled — the default is a fine answer */
  }
  document.documentElement.setAttribute("data-theme", pref);
})();
