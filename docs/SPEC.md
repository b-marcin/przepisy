# Przepisy: spec

## Goal

The user cooks with a Thermomix and finds recipes on Cookidoo. They want to save a recipe with one click while browsing Cookidoo on their computer (Chrome or Edge), then open their saved library anywhere, mainly on their iPhone in the kitchen. The reading app must be a pleasure to use: the user cares a lot about UI quality.

## System

```
Cookidoo tab ──(extension: parse DOM)──► GitHub private repo b-marcin/przepisy-data ◄──(web app: read + notes)── iPhone / desktop
                                          recipes/<id>.json   written only by the extension
                                          images/<id>.<ext>   written only by the extension
                                          profiles.json       profile ids, names, roles (edited by hand)
                                          profiles/<pid>/user/<id>.json   written only by devices set up as <pid>
                                          profiles/<pid>/lists/<lid>.json written only by devices set up as <pid>
```

- This repo (`b-marcin/przepisy`, public) holds code only. The web app deploys to GitHub Pages at `https://b-marcin.github.io/przepisy/`.
- Recipes live in the private repo `b-marcin/przepisy-data`. Cookidoo content is paid and copyrighted, so it never goes into this public repo. `fixtures/cookidoo/` and the real recipe files in `fixtures/data/` are gitignored for the same reason.
- One fine-grained GitHub token, scoped to `przepisy-data` only, permission Contents: read and write. The user pastes it into the extension options and once per device into the web app. It is stored on that device only.
- Profiles: one admin (captures recipes, can view other profiles read-only) and members. Each device is set up once as one profile in Settings ("Kto używa tego urządzenia?"). After the first choice Settings shows only that profile; "Zmień profil" asks for the access token (compared locally) before the picker opens again. The saved token is never put back into the page: connected Settings shows "Połączono z <repo>" and "Zmień token" with an empty field. A new token or "Odłącz to urządzenie" clears the profile choice. This is a UI separation, not a security boundary: every device uses the same kind of token. Member devices never read other profiles' files. Profile names live only in the private repo's `profiles.json`, never in this public repo; committed fixtures use neutral names.
- Data types: [`shared/recipe.ts`](../shared/recipe.ts). It is the contract. Each file path has exactly one writer, so the extension and the app never race.

## Extension (`extension/`)

Manifest V3, plain JavaScript, no build step. Works in Chrome and Edge. Interface language: Polish.

Files:

- `manifest.json`. Permissions: `activeTab`, `scripting`, `storage`. Host permissions: `https://assets.tmecosys.com/*` (recipe photos), `https://api.github.com/*`, and the Cookidoo markets (`https://*.cookidoo.<pl|de|at|ch|co.uk|com.au|international|es|it|fr|nl|pt>/*`). Content script `search-hook.js` on those hosts' `/search/*` pages (MAIN world, document_start). Action popup. Options page. No background worker. PNG icons 16/32/48/128 come from `web/scripts/generate-icons.ps1`, the same drawing as the web app icon.
- `parse.js`. A classic script holding one pure function `parseCookidoo(doc, url)` that returns `{ recipe, imageUrl }` where `recipe` is a `Recipe` with `image: null` (the saver fills it in). When loaded by `chrome.scripting.executeScript({ files: ["parse.js"] })` its last expression evaluates `parseCookidoo(document, location.href)` so the popup receives the result. When loaded by node it exports the function instead. Rules:
  - Recipe pages match `https://cookidoo.<tld>/recipes/recipe/<locale>/<id>` on any Cookidoo domain.
  - Missing optional sections give `null` or `[]`, never a throw. Only a missing title or zero ingredients is a parse failure, returned as `{ error: "<which part>" }`.
  - Whitespace collapses to single spaces and trims, except that text segments keep the single spaces that border a setting chip (see the fixture).
  - Ingredient and step groups: each `recipe-content__inner-section` (or list under a sub-heading) is a group; its heading text is the title, or null when absent.
  - Steps: each `<li>` of the ordered list(s) is a step. Each `<nobr>` inside it becomes a `tm` segment. Everything else is text.
  - Thermomix settings use one registry table (not branches) that maps unit words to seconds (`sek.`, `sec`, `s`, `Sek.`, `min`, `Min.`, `godz.`, `h`, `Std.`) and speed words (`obr.`, `speed`, `Stufe`), plus a glyph table for private-use icon characters. Confirmed glyph: `\ue001` = dough mode, shown after the word "Ciasto". Any other private-use glyph is recorded in `glyphs` and removed from `raw`. If the glyph table gains a guessed entry (reverse, spoon, turbo), mark it as unverified in a comment.
  - Durations that give a range ("9-10 min") take the upper bound.
  - Ingredient `icon` is the `src` of the ingredient's `img.recipe-ingredient__image` when it is an https URL on `assets.tmecosys.com`, else null.
  - Loaded by a `<script>` tag in an extension page, the file only exposes `globalThis.Cookidoo` (`parseCookidoo`, `parseSetting`, `recipeLocation`, `searchLocation`) and does not auto-run.
- `popup.html` / `popup.css` / `popup.js`. The popup is a state machine, one `state` value rendered by one `render(state)`:
  - `checking` → `notRecipe` (on a non-recipe page: short text plus a link to open the library)
  - `checking` → `needsSetup` (no token: button to open options)
  - `checking` → `search` (on a Cookidoo search page with a token: button "Zapisz przepisy z wyników" opens `bulk.html?tab=<id>` next to the Cookidoo tab)
  - `checking` → `ready { parsed, exists }` → (click) `saving { step: "image" | "recipe" }` → `saved { appUrl }` or `error { message, retryable }`.
  - `ready` shows a compact preview card: photo, title, total time, servings, "12 składników · 4 kroki", and whether the recipe is already in the library. The primary button reads "Zapisz w przepisach", or "Zaktualizuj" when it exists. `saved` shows a check and the link "Otwórz w aplikacji" (`<appUrl>#/r/<id>`).
  - Width 360 px. Calm, same tokens and feel as the web app (see Visual direction). It must look finished, not like a debug panel.
- `github.js` (ES module). `getFile(path)` returns `{ sha } | null` via `GET /repos/{owner}/{repo}/contents/{path}`. `putFile(path, base64, message, sha?)` via `PUT` on the same URL. Save order: fetch photo bytes, then `PUT images/<id>.<ext>` (extension from the response Content-Type: avif, jpg, webp), then `PUT recipes/<id>.json`. The recipe is written last so it never points at a missing image. Re-capturing overwrites both files: fetch the current sha first, create when 404. A 409 or 422 sha conflict refetches the sha and retries once. Commit messages: `Dodaj przepis: <title>` / `Zaktualizuj przepis: <title>`.
- Bulk save (`search-hook.js`, `bulk.html` / `bulk.css` / `bulk.js`, pure logic in `bulk-search.js`, `bulk-run.js`, `bulk-view.js`). Saves every recipe of the current Cookidoo search that meets a minimum rating and review count.
  - `search-hook.js` wraps XHR and fetch in the search page and keeps the latest Algolia request for a `recipes-*` index (URL with app id and secured key, and that sub-request) on a non-enumerable `window.__przepisySearch`. It never changes or delays the page's requests.
  - The bulk page is a state machine rendered by one `render(state)`: `connecting`, `needsReload` (reloads the Cookidoo tab and waits up to 20 s for a captured search), `tabGone`, `filter`, `running`, `done`, `error`. Thresholds default to 4.6 and 1000 and are remembered as `bulkFilter`. Overwriting existing recipes is opt-in.
  - Search runs in the Cookidoo tab's MAIN world so requests carry the cookidoo origin. It reuses the captured sub-request with `numericFilters` for the thresholds, pages with `offset`/`length` 1000, re-checks every hit client-side and dedupes by id. If numeric filtering returns nothing while a `numberOfRatings>=0` probe also returns nothing, it scans unfiltered results up to Algolia's pagination limit and shows the coverage. A 401/403 refreshes the secured key from `/search/api/subscription/token` once.
  - Each recipe page is fetched inside the Cookidoo tab with the user's session, parsed in the bulk page with DOMParser and `parseCookidoo`, and must have steps and ingredients. Three recipes without steps in a row, a redirect away from the recipe, or a 401/403 stop the run with a "log in to Cookidoo" error. Fetches are 1.5-2.5 s apart. 429 and 5xx wait 30 s, up to 3 retries. A failed photo saves the recipe without one.
  - Writes go through the Git Data API in batches of 10 recipes or 60 s: image blobs, one tree with inline recipe JSON (serialized exactly like `saveRecipe`), one commit "Dodaj N przepisów z Cookidoo", and a fast-forward ref update. A 422 on the ref update rebuilds on the new head, up to 5 times. Rate-limit responses wait for `retry-after` or `x-ratelimit-reset`. Content-creating requests are at least 1 s apart. A recipe counts as saved after its batch's ref update, and a rerun skips recipes already in the repo, so a stopped run continues by starting again.
  - Keeping the run in an extension tab also keeps the Extension Releases auto-updater from reloading the extension mid-run.
- `options.html` / `options.js`. Fields: token (password input), repo (default `b-marcin/przepisy-data`), app URL (default `https://b-marcin.github.io/przepisy/`). Button "Sprawdź połączenie" calls `GET /repos/{owner}/{repo}` and shows the result next to the button (ok, 401 bad token, 404 no access to repo). Short Polish instructions for creating the token, with a link to `https://github.com/settings/personal-access-tokens/new`. Stored in `chrome.storage.local`.
- `test/parse.test.mjs`. `node --test` with `linkedom` (installed) parses `fixtures/cookidoo/r111569.html` and deep-compares with `fixtures/cookidoo/r111569.expected.json`, ignoring `source.capturedAt`. Add unit tests for the settings parser over a table of strings (PL, EN, DE samples, ranges, unknown glyphs).

## Web app (`web/`)

Vite, React 19, TypeScript (strict), Tailwind CSS v4 (`@tailwindcss/vite`), Base UI (`@base-ui/react`) for every primitive with focus or keyboard behaviour (dialog, alert dialog, popover, menu, checkbox, switch, toggle group), `lucide-react` icons, `clsx` + `tailwind-merge` via a `cn` helper, `motion` only where animation is specified below, `idb-keyval` for IndexedDB, `vite-plugin-pwa` for the service worker and manifest, fonts bundled with `@fontsource-variable/inter` and `@fontsource-variable/fraunces` (no font CDN, the app must work offline). Base path `/przepisy/`. Hash routes: `#/`, `#/r/:id`, `#/r/:id/cook`, `#/ustawienia`. A small hand-written hash router, no router library. Interface language: Polish. Recipe text keeps its own language: wrap recipe content in an element with `lang={recipe.lang}` (some recipes are English).

All dependencies are already installed in `web/node_modules`. There is no internet access, so do not add packages.

### Data layer

- `LibrarySource` interface with two implementations:
  - `GitHubSource(token, owner, repo)`. `snapshot()` makes one call to `GET /repos/{o}/{r}/git/trees/HEAD?recursive=1` and returns the blob sha of `profiles.json` and every file under `recipes/`, `images/`, `profiles/`. `readBlob(sha)` uses `GET /repos/{o}/{r}/git/blobs/{sha}` (base64). `write(path, data, prevSha)` PUTs a user-data or list file through the Contents API and `delete(path, prevSha)` deletes one; on a 409 or 422 sha conflict both refetch the current sha and retry once (one writer per path, last write wins).
  - The outbox is keyed by repository path and holds PUTs and DELETEs. Writes are blocked in the store (not only the UI) while an admin previews another profile, and list writes are allowed only for the list's owner.
  - `DevSource`, used only by `npm run dev` when no token is set. It serves `../fixtures/data` (same layout as the data repo) and keeps writes in memory. It must not be included in the production bundle.
- Blob cache in IndexedDB keyed by blob sha. Blobs are immutable, so a cached sha never needs refetching. Parsed recipes, user data and image Blobs are cached. Images are shown via object URLs (the repo is private, so `<img src>` cannot point at GitHub directly).
- The catalogue (recipes and user data) is published as soon as its JSON is read. Cached photos appear at once. Missing photos download after pending user-data writes are flushed, newest recipes first, 6 at a time, one read per blob sha, and are published in batches.
- The last snapshot is persisted. On start the app renders immediately from the cached snapshot, then syncs in the background (stale-while-revalidate) on start, on `visibilitychange` to visible, on `online`, and from a "Synchronizuj" action.
- Sync status is one discriminated union: `idle`, `syncing`, `synced { at }`, `offline { since }`, `authError`, `error { message }`. It is shown as a small calm pill in the library header.
- User-data writes are optimistic: apply locally, then store in an outbox keyed by recipe id (a map, so the newest write for a recipe replaces an older pending one), flushed when online. The recipe page shows "Zapisano" or "Zapisano na urządzeniu, wyślę po połączeniu".
- Ingredient checklist state is per recipe, on this device only (localStorage), not synced. It clears when the user resets it or confirms "Ugotowane".

### Screens

1. **Setup** (first run, and `#/ustawienia`). Three short numbered steps for creating the token, with a link to `https://github.com/settings/personal-access-tokens/new` (repository access: only `przepisy-data`; permissions: Contents read and write). Fields: token, repo (default `b-marcin/przepisy-data`). "Połącz" tests the connection and shows errors next to the button. Settings also has: sync now, theme (System / Jasny / Ciemny), "Wyczyść pamięć podręczną", and "Odłącz to urządzenie" behind an AlertDialog (clears token and cache).
2. **Library** (`#/`). Header with the app name, recipe count (Polish plurals via `Intl.PluralRules`: 1 przepis, 2 przepisy, 5 przepisów, 22 przepisy) and sync pill. Search field that matches title, ingredients and tags, case- and diacritics-insensitive ("zurek" finds "Żurek"). Filter chips: Ulubione, a "Trudność" popover (Łatwe, Średnie, Zaawansowane with counts, multi-select, OR within the group; labels mapped by one table across PL/EN/DE, e.g. łatwy/easy/einfach, średni/medium/mittel, zaawansowany/advanced/aufwendig), time buckets (do 30 min, do 60 min, dłużej), the most frequent tags with the rest in a popover. Sort menu: Ostatnio dodane (default), Alfabetycznie, Najczęściej gotowane, Najkrótszy czas. Card grid: 2 columns on phone, 3 on tablet, 4 to 5 on desktop, width grows with the screen. Card: photo at the source ratio (584:480), title in two lines max, meta row with total time and servings, the Cookidoo rating ("★ 4,6 · 2,8 tys.", count parsed from the stored label and formatted with Polish compact notation), a heart when favourite, and the user's own rating as a separate "Twoja 5" badge. Sort menu also has "Ocena Cookidoo" (rating, then review count, unrated last). Card without a photo: a calm tinted surface with the title's first letter, never a broken image. States: skeleton grid while the first load runs, empty library (one action: how to save the first recipe with the extension), no search results (one action: "Wyczyść filtry"), auth error (one action: go to settings).
3. **Recipe** (`#/r/:id`). Photo, title (Fraunces), facts row (Przygotowanie 20 min · Razem 1 godz. 30 min · 50 sztuk · łatwy), Cookidoo rating "★ 4,6 · 2,8 tys. ocen". Ingredient rows (here and in cooking mode) show the ingredient picture on a soft round tile, using the `t_web_shared_recipe_221x240` variant for high-density screens; recipes without any icons have no picture column, and missing or failed pictures keep an empty slot. Pictures load from the CDN with no referrer and are cached by Workbox (`ingredient-icons`, CacheFirst, 800 entries, one year). Actions: favourite toggle, the user's 1 to 5 stars, a primary "Gotuj" button, a quiet link to the Cookidoo original. Desktop: two columns, ingredients on the left (checklist grouped by group title, counter "3/12", reset), then utensils and appliances and a compact nutrition table; steps on the right (numbered, settings rendered as chips), then tips and the user's note (textarea, autosave after a pause, save state shown beside it). Phone: one column, ingredients first, then steps, and a sticky bottom bar with "Gotuj" that respects the safe area.
4. **Lists** (`#/listy`, `#/listy/<profileId>/<listId>`). "Ulubione" (a projection of `UserData.favorite`) first, then the profile's lists as photo cards (2x2 collage), sorted by last change. An admin also sees "Listy: <member>" read-only. List page: recipe grid, rename, delete (confirm), remove recipe. A recipe page's "Dodaj do listy" opens a bottom sheet on phones and a dialog on desktop: one checkbox per own list (saves on toggle) and a new-list field (1-40 characters, unique per profile ignoring case, "Taka nazwa już istnieje"); creating a list adds the recipe. The recipe page shows chips for the lists that contain it. Navigation between "Przepisy" and "Listy" is a segmented control under the header.
- **Navigation memory.** The library's search, filters and sort live outside the component for the session. Library, lists and list pages remember their scroll offset per route and restore it once their cards render (clamped if the list got shorter); recipe, cooking and settings pages open at the top. A recipe's back link returns to the page it came from (via history) and names it ("Biblioteka", the list title, "Listy"); a recipe opened directly links to the library.
5. **Profiles.** The header has an avatar chip for the active profile. On admin devices it opens a menu with "Podgląd: <name>" for other profiles. Preview lasts for the session: the library, recipe pages and lists show that person's data, every edit control is hidden, a banner says "Oglądasz profil: <name> · tylko podgląd" with "Wróć do siebie", and cooking mode does not record `cookedOn`.
6. **Cooking mode** (`#/r/:id/cook`, step index in the URL so reload keeps the place). Full screen, one step per screen, large text (at least 24 px on phone), "Krok 2 z 4" with a slim progress bar. Next and previous: swipe, large buttons in the thumb zone at the bottom, arrow keys. Step transitions slide with `motion` using transform and opacity only, 200 ms or less, and none with `prefers-reduced-motion`. Settings chips are large: time, temperature, speed, reverse and mode, each with an icon. Tapping a duration starts a timer: both the `tm` chip durations and durations detected in plain text ("na 30 min", "Piec 9-10 min" takes 10). Timers live in a tray that stays across steps, survive reload (store end timestamps), show a countdown, and on finish vibrate where supported and play a short WebAudio tone. An ingredients sheet (Base UI dialog styled as a bottom sheet) shows the checklist, with the ingredients mentioned in the current step highlighted (match by normalized word stems, diacritics removed, so "miodu" in the list matches "miód" in the step). Keep the screen awake with the Screen Wake Lock API and re-acquire it on `visibilitychange`. The last step offers "Gotowe!", which asks to mark the recipe cooked today (append to `cookedOn`) and clears the checklist.

### Visual direction

Calm, warm and crafted, like a well-made kitchen notebook. Photos carry the colour.

- Tokens first, each with a light and a dark value, defined as CSS variables used by Tailwind's theme: page (warm off-white `stone-50`, dark `stone-950`), surface (white, dark `stone-900`), border (`stone-200`, dark `stone-800`), text and muted text, one accent (emerald, for primary actions and the selected state), and a rose only for the active favourite heart. Dark mode follows the system unless overridden in settings.
- Type: Inter for the interface, Fraunces for recipe titles only. `text-balance` on headings, `text-pretty` on paragraphs, `tabular-nums` on times, counts, timers and nutrition.
- Rounded cards (`rounded-2xl`) with soft borders, Tailwind's default shadow scale used sparingly, no gradients, no glow, one accent per view.
- Touch targets at least 44 px. Fixed elements respect `safe-area-inset`. Use `h-dvh`, never `h-screen`. A fixed z-index scale.
- Icon-only buttons have `aria-label`. Focus is always visible. Errors appear next to the action that caused them.
- No animation beyond the cooking-mode step transition and small interaction feedback.
- Before building UI, read and follow `C:\Users\MB\.claude\skills\baseline-ui\SKILL.md`, and from `C:\Users\MB\.claude\skills\dashboard-design\references\` read `tokens.md`, `layout.md`, `components.md` (the States section) and `qa.md` (the three-width screenshot pass). Apply what fits a recipe library. Do not add their sign-off line anywhere.

### PWA and iPhone

Manifest name "Przepisy", `display: standalone`, theme colours for light and dark, icons 192 and 512 plus `apple-touch-icon` 180 (generated PNGs), `apple-mobile-web-app-capable` and status bar meta. The service worker precaches the app shell so the app opens offline. Recipe data comes from the IndexedDB cache.

### Deploy

`.github/workflows/pages.yml` builds `web/` with Node 24 and deploys `web/dist` to GitHub Pages on push to `main`.

### Checks

- `npm run typecheck`, `npm run build`, `npm test` (vitest) all pass in `web/`.
- Unit tests cover what users observe: search normalization, Polish plurals, plain-text duration detection, ingredient-to-step matching, the outbox (newest write wins, flushed on reconnect), and `GitHubSource` against a mocked `fetch` (snapshot, blob decode, conflict retry).
- Playwright (`@playwright/test`, Chromium installed) starts the dev server itself via `webServer` and, at 390x844 and 1280x800 and in light and dark: the library shows 3 recipes, searching "pierniczki" finds one, searching "zytni" (no diacritics) finds the rye bread, the recipe opens, an ingredient can be checked, cooking mode moves to step 2, and a timer starts. Save screenshots of every screen and state to `out/screens/`.
