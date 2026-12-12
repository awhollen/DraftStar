# DraftStar — handoff note (read this first in a new session)

Mya's own novel-drafting app, replacing Wavemaker 3. Android phone + computer. Plain HTML/CSS/JS, no build step.
Code lives here: `/mnt/project-files/draftstar-app/` (no git repo yet — ask Mya before creating one).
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

**Part 2 — NOT STARTED: Google Drive sync** (`js/sync.js` is a stub with the interface).
Design:
- Records carry `id, rev, updatedAt, dirty` (see `db.save`). Deletes are tombstones (`deleted: true`).
- Drive layout: app folder (scope `drive.file`, Google Identity Services token client, no backend). One JSON file per project (`draftstar-<projectId>.json`) containing all records + a `manifest` per record `{id, rev, updatedAt, device}`. Use Drive file `version`/`headRevisionId` + `If-Match`-style check (re-read before write) to avoid races.
- Pull first, then push. Per record: remote newer & local not dirty → take remote. Local dirty & remote unchanged since last sync (`lastSyncedRev` per record) → push local. Both changed → keep both (conflict copy for scenes, newest-wins for cards/projects but log it) and show a banner. NEVER replace a dirty local record silently.
- Every 5 min auto + Sync button + on app open + on visibility return. Status light on rail (`sync.state`: connected/status/pending/lastSync).
- Show "last synced 2 min ago" and a big warning if the phone hasn't synced since the other device wrote.
- Needs from Mya: a Google Cloud OAuth Client ID (Web) with the hosted URL as authorized origin; app in "Testing" with her as test user. Walk her through step by step.

**Part 3 — NOT STARTED: hosting.** Suggested GitHub Pages (public repo, code only). Needs Mya's OK + GitHub connection. Then install on Android via Chrome → "Add to Home screen / Install app".

**Also pending:** Wavemaker 3 import — need a sample WM3 export from Mya (wmproj/wmprox or "Download Database" JSON). Mya will send the rest of her WM4 files later.

## How to test
```
cd /mnt/project-files/draftstar-app && python3 -m http.server 8765 &
mkdir -p /tmp/mwtest && cd /tmp/mwtest && npm i playwright-core@1
# launch chromium with executablePath '/usr/bin/google-chrome'
```
`window.__draftstar` exposes `{S, db, model}` for tests.

## Files
index.html, css/app.css, js/app.js (UI), js/db.js (IndexedDB + snapshots), js/model.js, js/util.js, js/ui.js (icons/modals/menus), js/export.js (docx/txt), js/import.js (wm4), js/sync.js (stub), sw.js, manifest.webmanifest, icons/.
