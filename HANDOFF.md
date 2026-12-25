# DraftStar — handoff note (read this first in a new session)

Mya's own novel-drafting app, replacing Wavemaker 3. Android phone + computer. Plain HTML/CSS/JS, no build step.
Working copy: `/mnt/project-files/draftstar-app/`; repo github.com/awhollen/DraftStar (clone to /home/user/draftstar, copy files over, never commit screenshots/manuscripts).
Her manuscripts are PRIVATE: never commit .wm4 files or exported text to any repo. Sample files: `/mnt/project-files/uploads/` or chat uploads.

## Status (2026-12-12)
**Part 1 — DONE and tested** (Playwright + Chrome, desktop 1280px and phone 393px):
- Library: all projects in one place, progress ring (word goal) + 14-day words sparkline.
- Binder: books → folders → scenes. Only scenes have text; folders show a child list + can hold notecards. Drag-drop (desktop), ⋯ menu: rename, add inside/after, move up/down, move to, export, delete (soft delete → Settings › Recently deleted).
- Editor: bold/italic/underline, text size (S/Normal/L/XL spans `fs-*`), A+/A− screen size, word counts, "+N today", autosave 0.8s, flush on blur/hide.
- Scene history: snapshot at most every 10 min, 40 kept, restore (current saved first).
- Notecards: 8 colors with names Mya sets (Settings or click the name in a color view), right-side collapsible notes panel, link one card to many scenes/folders (`node.cardIds` is the single source of truth), search, tags.
- Color buttons on left rail → card grid of that color; current scene collapses into a strip on the left (`#strip`) to jump back; chips on cards jump to linked scenes.
- Timeline: its own gold color, cards with free-text date (natural sort: "Day 2" < "Day 10", ISO dates fine), vertical date line.
- Search across scenes + cards.
- Export .docx (own zip writer, validated with python-docx) and .txt — scene, folder or whole book. Chapters = Heading 1 with page break, "* * *" between scenes.
- Dark/light toggle. PWA: manifest + icons + network-first service worker (`sw.js`).
- Import Wavemaker 4 `.wm4` (dexie JSON): Writer→book, folders, Files→scenes, Cards→cards (`--cardN` → color N), Files.notes→links, Writer.log→word log. Verified no text dropped on both samples.
- DraftStar backup (.draftstar JSON) download + restore (restores as a copy, never overwrites).
- Local conflict safety: if a scene changed elsewhere (other tab) while you typed, your text is kept as a "conflict copy" sibling. Same idea will be used for Drive.

**Part 2 — sync BUILT, tested with a fake Drive (two devices):** `js/sync.js`. Stale device reopens → pulls newer text first; both devices edit same scene → both kept (conflict copy); cards/new items travel both ways. Bug fixed: `db.save` now keeps the stored `baseStamp` (in-memory copies used to wipe it → false conflicts). Client ID is set in `js/config.js` (Google Cloud project "DraftStar", origin https://awhollen.github.io). NOT yet confirmed against real Drive: waiting on Mya to connect. Drive scope `drive.file`, folder "DraftStar", one `<title>.draftstar.json` per project tagged with appProperties `{draftstar:'1', projectId}`.

**Part 3 — hosting:** code pushed to github.com/awhollen/DraftStar (branch main). Mya must enable Pages (Settings → Pages → Deploy from branch → main / root). URL: https://awhollen.github.io/DraftStar/ . Then Google Cloud setup with authorized JavaScript origin `https://awhollen.github.io`.

**Wavemaker 3 import — DONE** (`buildWm3` in js/import.js): `.wavemakerData` = {settings, projects:[{id,title,data:{writer,cards,timeline,gridplanner,snowflake,mindmaps}}]}. Scene text is markdown-ish plain text (*x*, _x_, **x**, \* escapes) → HTML. Items with children → folders; their own text → first child scene "<title> (text)". Inline notes → linked cards (backgroundColor n → color c(n+1)); project cards → Blue; timeline → timeline cards keeping order (`card.order`); grid/snowflake/mindmap → Purple cards. Import chooser lets Mya pick projects and "Add into" an existing same-name project (top-level book name clashes get " (Wavemaker 3/4)" suffix). Tested on her full WM3 file (10 projects, ~1.17M words, no loss) + Jugs WM4 merge.
Platform notes: GitHub Pages enabled; Drive API enabled; sync confirmed working by Mya on desktop + phone (2026-12-12). Sync also runs on app hide/show.

## How to test
```
cd /mnt/project-files/draftstar-app && python3 -m http.server 8765 &
mkdir -p /tmp/mwtest && cd /tmp/mwtest && npm i playwright-core@1
# launch chromium with executablePath '/usr/bin/google-chrome'
```
`window.__draftstar` exposes `{S, db, model}` for tests.

## Files
index.html, css/app.css, js/app.js (UI), js/db.js (IndexedDB + snapshots), js/model.js, js/util.js, js/ui.js (icons/modals/menus), js/export.js (docx/txt), js/import.js (wm4), js/sync.js (stub), sw.js, manifest.webmanifest, icons/.

## Later additions (2026-12-12)
- Text size = per-device A−/A+ (localStorage `draftstar-textsize`), no inline size formatting in the toolbar.
- Phone: info bar hides while the keyboard is up (`body.typing`, keyboard detected via visualViewport shrink).
- Weekly folder backup (`js/backup.js`, desktop Chrome/Edge only): Settings → choose folder (e.g. inside OneDrive). Writes `DraftStar backup YYYY-MM-DD/` with one `.draftstar` per project + a `.docx` per book; keeps 8. Runs on open/hourly when >7 days; if folder permission lapsed, shows a "Back up now" toast (needs a tap). Tested with OPFS stand-in.
- Rail: Home above Binder. Colors can have a ≤4-letter `code` shown on the dot (Settings). Top-level folders = books (book icon, weight 800).
- Scene dates (`js/calendar.js`): `project.calendar` real or fantasy {yearName, months:[{name,days}], weekdays[]}; `scene.day` integer (+ optional `scene.time`). Undated scenes inherit the previous dated scene in the same book (shown with ↳). Date button in the editor toolbar; −1 day/+1 day/+1 week/+1 month nudges; folder page lists dates.

## Fantasy calendar v2 (D/W/M)
- Story calendar is now days/week, weeks/month, months/year (defaults 5/6/12), optional comma-separated day/week/month names, and a shortest-day DD/MM that drives Winter/Spring/Summer/Autumn.
- Dates show as DD/MM/YY (toolbar) and "DD/MM/YY · DayName, week N, MonthName · Season" in the date dialog. Nudges: ±1 day, +1 week, +1 month, +1 year.
- Logic in js/calendar.js (norm, label, season); setup UI in app.js calendarSetup(). Old month-list calendars still load; re-save to switch.

## Timeline v2 (dated scenes)
- With a story calendar set, Timeline groups everything by day: timeline cards with a story date (card.day, set in the card dialog via pickDayDialog) plus every scene's effective date (own or carried over, shown ↳ italic), grouped per book with a per-book color (BOOK_HUES by top-level folder index).
- Top strip shows each book's first–last date as a bar; tapping a book hides/shows it (localStorage draftstar-tl-hidden-<projectId>, per device).
- Cards with only a written `when` stay in an "Events without a story date" list below. No calendar → old list plus a setup hint.
- pickDayDialog() is the shared date picker (scenes + cards). Cache v14. Test: /tmp/mwtest/t13.mjs.

## Word (.docx) book import
- js/docx-import.js: own zip reader (DecompressionStream deflate-raw) + DOMParser. Heading 1 → chapter folder, Heading 2 → scene titled by heading (POV character), Heading 3+ → bold paragraph, Title line at top skipped, text before the first H2 in a chapter → scene named after the chapter, text before any H1 → "Opening". Keeps bold/italic/underline. Book title = file name.
- readImport() routes .docx there (kind 'Word', book:true); the chooser defaults to "Add into" the open project. Entry points: library Import button and Settings → "Import Word book (.docx)". Cache v15. Test: /tmp/mwtest/t14.mjs.

## Unicorn Sprint (write-or-get-caught game)
- js/sprint.js, opened by the ⚡ toolbar button (hidden on phones). Canvas band (.sprint-slot) docked at the bottom, above the status bar; HUD shows live wpm (last 60s) + average; the user types in the real editor, so nothing to copy.
- Goal: minutes / words / endless. Storm patience: Gentle 8s, Steady 5s, Fierce 3s grace (then catches in 12/8/5s). Sounds via WebAudio (toggle). Prefs in localStorage draftstar-sprint.
- Typing pushes the unicorn ahead (gap 0..1); caught → "Get back up" or End; goal → celebrate, Done or Keep running. Never deletes text. Ends if you leave the scene; survives re-renders via sprint.attach(). Cache v17. Test: /tmp/mwtest/t16.mjs.

## Fewer Google sign-in prompts
- Access token (1 h, drive.file) is kept in localStorage `draftstar-gtoken` until expiry, so reopening doesn't ask.
- Account email saved (kv googleEmail, via Drive about) and passed as hint; prompt 'consent' only on first connect, '' afterwards.
- Background syncs never open a popup: if the token is gone they set status 'needs-tap' and arm a one-time pointerdown listener (ignores taps in .editor/.sprint) that renews quietly and syncs. Cache v19. Test: /tmp/mwtest/t17.mjs (stubs GIS + googleapis).
- A true "never ask" needs a server holding a refresh token; not done (static hosting).

## Calendar grid
- calendar.js monthGrid(cal, year, month) / shiftMonth(); app.js calGrid() renders it.
- Date picker shows a clickable mini month (dots = days with scenes dated there). Timeline has List | Calendar toggle (S.tlMode); calendar cells list events + scene chips in book colors, ‹ › month nav, "Jump to" chips for months with anything dated.
- util h() now supports CSS custom properties in style objects (fixed book colors on timeline). Cache v20.

## Work on a book with Claude (copy & paste, no files)
- js/claude-plan.js. Named "Code Out" (copy for Claude) and "Code In" (paste back). Book ⋯ menu → "✨ Code Out / Code In…"; Settings → "✨ Code In a plan from Claude" (new books).
- Export: rules block ("> " lines) + `# BOOK: title {b:xxxxxx}`, `## FOLDER: … {f:…}` (one more # per nesting level), `### SCENE: … {s:…}` + text (*italic* **bold**), `# CARDS` → `## CARD: … {c:…}`, `Color:`, `Linked:` refs, body. Tags = last 6 hex chars of the id. Between <<<DRAFTSTAR PLAN v1>>> and <<<END PLAN>>>.
- Paste: planChanges() previews; tags update in place, untagged items are matched by same title in same place (folders also by a matching child title) or created. Scene text replaced only if given and different, with a forced snapshot first. Never deletes. Cards matched by tag or title(+color); links only added.
- Cache v21. Test: /tmp/mwtest/t18.mjs (uses her WM4 locally; never commit it).

## Scene reading position
- Per-scene scrollTop + caret offset remembered (localStorage draftstar-pos, max 200 scenes) and restored whenever the editor is rebuilt (back from color views/timeline/notes, sync reloads, app reopen). Tapping the empty page area puts the cursor back at the remembered spot. Cache v23. Test: /tmp/mwtest/t19.mjs.
