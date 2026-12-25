// DraftStar — main app
import * as db from './db.js';
import * as model from './model.js';
import * as sync from './sync.js';
import { h, $, countWords, cleanHtml, escapeHtml, fmtDate, todayKey, debounce, download, safeName, compareWhen, textOf } from './util.js';
import { icon, toast, modal, closeAllModals, confirmBox, promptBox, menu } from './ui.js';
import { buildDocx, buildTxt, exportItems } from './export.js';
import { readImport, saveBuilt } from './import.js';
import * as backup from './backup.js';
import * as cal from './calendar.js';
import * as sprint from './sprint.js';
import * as plan from './claude-plan.js';

const isPhone = () => matchMedia('(max-width: 820px)').matches;

const S = {
  view: 'library',      // library | node | color | timeline | search
  project: null, nodes: [], deleted: [], cards: [], kids: new Map(),
  nodeId: null,         // node open in the main area (scene or folder)
  lastSceneId: null,    // scene to jump back to from card views
  color: 'c1', searchQ: '',
  binderOpen: !isPhone(), notesOpen: !isPhone(),
};
const editing = { node: null, loadedRev: 0, dirty: false, el: null };
const bc = 'BroadcastChannel' in window ? new BroadcastChannel('draftstar') : null;

// ---------------------------------------------------------------- boot
async function boot() {
  try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch {}
  await db.deviceId();
  S.binderOpen = isPhone() ? false : await db.kvGet('binderOpen', true);
  S.notesOpen = isPhone() ? false : await db.kvGet('notesOpen', true);
  await sync.init();
  sync.onStatus(st => { renderRail(st); const n = document.querySelector('.sync-note'); if (n) n.textContent = st.message; });
  sync.onApplied(onSyncApplied);
  if (sync.state.connected) setTimeout(() => runSync(false), 300); // check Drive before trusting this device's copy
  setTimeout(checkWeeklyBackup, 5000); setInterval(checkWeeklyBackup, 60 * 60 * 1000);
  window.addEventListener('pagehide', flushEditor);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushEditor(); });
  document.addEventListener('keydown', onKeys);
  $('#scrim').addEventListener('click', closeOverlays);
  if (bc) bc.onmessage = onBroadcast;
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
  const last = await db.kvGet('lastProject');
  if (last && await db.get('projects', last)) await openProject(last, true);
  else showLibrary();
}

function onKeys(e) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); flushEditor(); if (sync.state.connected) runSync(true); else toast('Saved on this device'); }
}

// ---------------------------------------------------------------- data helpers
function rebuild() {
  S.kids = model.childrenMap(S.nodes);
}
const nodeById = id => S.nodes.find(n => n.id === id);
const cardById = id => S.cards.find(c => c.id === id);
const childrenOf = id => S.kids.get(id || null) || [];
function colorHex(key) {
  if (key === model.TIMELINE) return model.TIMELINE_HEX;
  const c = (S.project?.colors || model.defaultColors()).find(c => c.key === key);
  return c ? c.hex : '#888';
}
function colorName(key) {
  if (key === model.TIMELINE) return 'Timeline';
  const c = (S.project?.colors || model.defaultColors()).find(c => c.key === key);
  return c ? c.name : key;
}
function linkedNodes(card) { return S.nodes.filter(n => (n.cardIds || []).includes(card.id)); }
function pathOf(node) {
  const parts = [];
  let n = node;
  while (n) { parts.unshift(n.title); n = n.parentId ? nodeById(n.parentId) : null; }
  return parts;
}
function bookOf(node) { let n = node; while (n && n.parentId) n = nodeById(n.parentId); return n; }
function isDescendant(maybeChild, ancestorId) {
  let n = maybeChild;
  while (n) { if (n.parentId === ancestorId) return true; n = n.parentId ? nodeById(n.parentId) : null; }
  return false;
}
async function saveNode(node) {
  await db.save('nodes', node);
  if (editing.node && editing.node.id === node.id) editing.loadedRev = node.rev;
  broadcast('nodes', node.id);
}
async function saveCard(card) { await db.save('cards', card); broadcast('cards', card.id); }
async function saveProject() { await db.save('projects', S.project); broadcast('projects', S.project.id); }
function broadcast(store, id) { if (bc) bc.postMessage({ store, id }); }

// Another tab on this device changed something: refresh, keeping unsaved typing safe.
async function onBroadcast(ev) {
  const { store, id } = ev.data || {};
  if (!S.project) return;
  const rec = await db.get(store, id);
  if (!rec || rec.projectId && rec.projectId !== S.project.id) return;
  if (store === 'nodes') {
    const i = S.nodes.findIndex(n => n.id === id);
    if (editing.node && editing.node.id === id) {
      if (!editing.dirty && rec.rev !== editing.loadedRev) { Object.assign(editing.node, rec); loadEditorContent(); }
      return; // if dirty, the save path detects the clash and keeps both versions
    }
    if (i >= 0) { if (rec.deleted) S.nodes.splice(i, 1); else S.nodes[i] = rec; } else if (!rec.deleted) S.nodes.push(rec);
    rebuild(); renderBinder();
  } else if (store === 'cards') {
    const i = S.cards.findIndex(c => c.id === id);
    if (i >= 0) { if (rec.deleted) S.cards.splice(i, 1); else S.cards[i] = rec; } else if (!rec.deleted) S.cards.push(rec);
    renderNotes(); if (S.view === 'color' || S.view === 'timeline') renderMain();
  } else if (store === 'projects') { S.project = rec; renderBinder(); }
}

// ---------------------------------------------------------------- navigation
async function openProject(id, restore = false) {
  flushEditor();
  const { project, nodes, cards } = await model.loadProject(id);
  if (!project || project.deleted) return showLibrary();
  S.project = project; S.cards = cards; S.nodes = nodes;
  S.deleted = (await db.byIndex('nodes', 'projectId', id)).filter(n => n.deleted);
  rebuild();
  await db.kvSet('lastProject', id);
  let start = restore ? await db.kvGet('lastNode:' + id) : null;
  if (!start || !nodeById(start)) {
    start = (S.nodes.find(n => n.type === 'scene' && n.id === firstScene()?.id) || {}).id || null;
  }
  S.lastSceneId = null;
  if (start) openNode(start); else { S.view = 'node'; S.nodeId = null; renderAll(); }
}
function firstScene() {
  const walk = (pid) => { for (const n of childrenOf(pid)) { if (n.type === 'scene') return n; const f = walk(n.id); if (f) return f; } return null; };
  return walk(null);
}
function showLibrary() {
  flushEditor();
  S.view = 'library'; S.project = null; S.nodes = []; S.cards = []; S.nodeId = null; S.lastSceneId = null;
  db.kvSet('lastProject', null);
  renderAll();
}
function openNode(id) {
  flushEditor();
  const n = nodeById(id);
  if (!n) return;
  S.view = 'node'; S.nodeId = id;
  if (n.type === 'scene') S.lastSceneId = id;
  db.kvSet('lastNode:' + S.project.id, id);
  // make sure ancestors are expanded so the binder shows it
  let p = n.parentId ? nodeById(n.parentId) : null;
  while (p) { p.open = true; p = p.parentId ? nodeById(p.parentId) : null; }
  if (isPhone()) { S.binderOpen = false; }
  closeAllModals();
  renderAll();
}
function showColor(key) {
  flushEditor();
  if (S.view === 'color' && S.color === key) { backToScene(); return; }
  S.view = 'color'; S.color = key;
  renderAll();
}
function showTimeline() {
  flushEditor();
  if (S.view === 'timeline') { backToScene(); return; }
  S.view = 'timeline'; renderAll();
}
function showSearch() { flushEditor(); S.view = 'search'; renderAll(); setTimeout(() => $('#main .search-in')?.focus(), 30); }
function backToScene() {
  if (S.lastSceneId && nodeById(S.lastSceneId)) openNode(S.lastSceneId);
  else if (S.nodeId && nodeById(S.nodeId)) openNode(S.nodeId);
  else { S.view = 'node'; renderAll(); }
}
function closeOverlays() { S.binderOpen = false; S.notesOpen = false; renderLayout(); }

// ---------------------------------------------------------------- render
function renderAll() { renderRail(); renderBinder(); renderMain(); renderNotes(); renderLayout(); }

function renderLayout() {
  const inProject = !!S.project;
  $('#binder').classList.toggle('closed', !inProject || !S.binderOpen);
  const notesAvailable = inProject && S.view === 'node' && !!S.nodeId;
  $('#notes').classList.toggle('closed', !notesAvailable || !S.notesOpen);
  const strip = $('#strip');
  const showStrip = inProject && ['color', 'timeline', 'search'].includes(S.view) && S.lastSceneId && nodeById(S.lastSceneId);
  strip.hidden = !showStrip;
  if (showStrip) {
    const sc = nodeById(S.lastSceneId);
    strip.replaceChildren(h('span', { class: 'arrow' }, '↩'), h('span', { class: 'vt' }, sc.title || 'Scene'));
    strip.title = 'Back to “' + sc.title + '”';
    strip.onclick = backToScene;
  }
  const overlayOpen = isPhone() && inProject && (S.binderOpen || (notesAvailable && S.notesOpen));
  $('#scrim').hidden = !overlayOpen;
  renderRail();
}

function rbtn(name, title, onClick, on = false, extra = null) {
  return h('button', { class: 'rbtn' + (on ? ' on' : ''), title, 'aria-label': title, onclick: onClick }, typeof name === 'string' ? icon(name) : name, extra);
}
function renderRail(st = sync.state) {
  const r = $('#rail');
  const theme = document.documentElement.dataset.theme;
  const kids = [];
  if (S.project) {
    kids.push(rbtn('home', 'All projects', showLibrary));
    kids.push(rbtn('menu', 'Binder', () => { S.binderOpen = !S.binderOpen; if (!isPhone()) db.kvSet('binderOpen', S.binderOpen); if (isPhone() && S.binderOpen) S.notesOpen = false; renderLayout(); }, S.binderOpen));
    kids.push(rbtn('search', 'Search', showSearch, S.view === 'search'));
    kids.push(rbtn('notes', 'Notes panel', () => {
      if (S.view !== 'node') backToScene();
      S.notesOpen = !S.notesOpen; if (!isPhone()) db.kvSet('notesOpen', S.notesOpen); if (isPhone() && S.notesOpen) S.binderOpen = false; renderLayout();
    }, S.notesOpen && S.view === 'node'));
    kids.push(h('div', { class: 'sep' }));
    for (const c of S.project.colors) {
      const count = S.cards.filter(x => x.color === c.key).length;
      kids.push(rbtn(h('span', { class: 'dot' + (c.code ? ' coded' : ''), style: { background: c.hex } }, c.code || ''), `${c.name} cards (${count})`, () => showColor(c.key), S.view === 'color' && S.color === c.key));
    }
    kids.push(h('div', { class: 'sep' }));
    kids.push(rbtn(h('span', { style: { color: model.TIMELINE_HEX, display: 'grid' } }, icon('clock')), 'Timeline', showTimeline, S.view === 'timeline'));
  }
  kids.push(h('div', { class: 'spacer' }));
  const light = h('span', { class: 'sync-light ' + (st.connected ? (st.status === 'error' ? 'bad' : (st.pending || st.status === 'needs-tap') ? 'pending' : 'ok') : '') });
  kids.push(rbtn('cloud', st.message || 'Sync', openSyncPanel, false, light));
  kids.push(rbtn(theme === 'dark' ? 'sun' : 'moon', theme === 'dark' ? 'Light mode' : 'Dark mode', toggleTheme));
  kids.push(rbtn('gear', 'Settings', openSettings));
  r.replaceChildren(...kids);
}

function toggleTheme() {
  const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = t;
  localStorage.setItem('draftstar-theme', t);
  document.querySelector('meta[name=theme-color]').content = t === 'dark' ? '#17111f' : '#fdf3f6';
  renderRail();
}

// ---------------------------------------------------------------- binder
function renderBinder() {
  const b = $('#binder');
  if (!S.project) { b.replaceChildren(); return; }
  const total = model.projectWords(S.nodes);
  const today = (S.project.wordLog || {})[todayKey()] || 0;
  const goal = S.project.goal || 0;
  const pct = goal ? Math.min(100, Math.round(total / goal * 100)) : 0;
  const head = h('div', { class: 'bhead' },
    h('div', { class: 'ptitle', title: S.project.title }, S.project.title),
    h('div', { class: 'prog' },
      goal ? h('div', { class: 'bar', title: `${pct}% of ${goal.toLocaleString()}` }, h('i', { style: { width: pct + '%' } })) : null,
      h('span', {}, `${total.toLocaleString()} words`),
      today ? h('span', {}, `· +${today.toLocaleString()} today`) : null));
  const tree = h('div', { class: 'btree' });
  const addRows = (pid, depth) => {
    for (const n of childrenOf(pid)) {
      tree.append(treeRow(n, depth));
      if (n.type === 'folder' && n.open) addRows(n.id, depth + 1);
    }
  };
  addRows(null, 0);
  if (!S.nodes.length) tree.append(h('div', { class: 'empty small' }, 'No books yet. Add a book below.'));
  const actions = h('div', { class: 'bactions' },
    h('button', { onclick: () => addNode('folder', 'top') }, '+ Book'),
    h('button', { onclick: () => addNode('folder', 'here') }, '+ Folder'),
    h('button', { onclick: () => addNode('scene', 'here') }, '+ Scene'));
  const oldTree = b.querySelector('.btree');
  const keep = oldTree ? oldTree.scrollTop : 0;
  b.replaceChildren(head, tree, actions);
  tree.scrollTop = keep; // stay wherever the binder was scrolled to
  // only bring the highlighted scene into view when a different scene/folder was just opened
  const sel = tree.querySelector('.sel');
  const selId = sel?.dataset.id || null;
  if (sel && selId !== lastBinderSel) sel.scrollIntoView({ block: 'nearest' });
  lastBinderSel = selId;
}
let lastBinderSel = null;

function treeRow(n, depth) {
  const isFolder = n.type === 'folder';
  const dots = [...new Set((n.cardIds || []).map(id => cardById(id)?.color).filter(Boolean))].slice(0, 4);
  const row = h('div', {
    class: `tnode ${n.type}${isFolder && !n.parentId ? ' book' : ''}${S.nodeId === n.id && S.view === 'node' ? ' sel' : ''}`,
    style: { paddingLeft: (6 + depth * 16) + 'px' }, draggable: 'true', 'data-id': n.id,
    onclick: (e) => { if (e.target.closest('.tmore') || e.target.closest('.twist')) return; openNode(n.id); },
  },
    h('span', { class: 'twist', onclick: () => { if (isFolder) { n.open = !n.open; db.putRaw('nodes', n); renderBinder(); } } }, isFolder ? (n.open ? '▾' : '▸') : ''),
    h('span', { class: 'ticon' }, icon(isFolder ? (n.parentId ? 'folder' : 'book') : 'file')),
    h('span', { class: 'tlabel' }, n.title || (isFolder ? 'Folder' : 'Scene')),
    h('span', { class: 'tdots' }, dots.map(c => h('i', { style: { background: colorHex(c) } }))),
    n.type === 'scene' ? h('span', { class: 'tcount' }, n.words ? n.words.toLocaleString() : '') : null,
    h('button', { class: 'tmore', title: 'More', onclick: (e) => nodeMenu(e.currentTarget, n) }, '⋯'));
  // drag & drop (desktop)
  row.addEventListener('dragstart', e => { e.dataTransfer.setData('text/plain', n.id); e.dataTransfer.effectAllowed = 'move'; });
  row.addEventListener('dragover', e => {
    e.preventDefault();
    const r = row.getBoundingClientRect(), y = (e.clientY - r.top) / r.height;
    row.classList.remove('drop-in', 'drop-before');
    if (isFolder && y > .3) row.classList.add('drop-in'); else row.classList.add('drop-before');
  });
  row.addEventListener('dragleave', () => row.classList.remove('drop-in', 'drop-before'));
  row.addEventListener('drop', async e => {
    e.preventDefault();
    const into = row.classList.contains('drop-in');
    row.classList.remove('drop-in', 'drop-before');
    const moving = nodeById(e.dataTransfer.getData('text/plain'));
    if (!moving || moving.id === n.id) return;
    if (into) await moveNode(moving, n.id, null);
    else await moveNode(moving, n.parentId, n);
  });
  return row;
}

async function moveNode(node, newParentId, beforeNode) {
  if (node.type === 'scene' && newParentId == null) { toast('Scenes need to live inside a book or folder.', 'warn'); return; }
  if (newParentId === node.id || (newParentId && isDescendant(nodeById(newParentId), node.id))) { toast("A folder can't go inside itself.", 'warn'); return; }
  flushEditor();
  const sibs = childrenOf(newParentId).filter(s => s.id !== node.id);
  let order;
  if (beforeNode) {
    const i = sibs.findIndex(s => s.id === beforeNode.id);
    const prev = sibs[i - 1];
    order = prev ? (prev.order + beforeNode.order) / 2 : beforeNode.order - 1;
  } else order = sibs.length ? sibs[sibs.length - 1].order + 1 : 0;
  node.parentId = newParentId; node.order = order;
  if (newParentId) { const p = nodeById(newParentId); if (p) p.open = true; }
  await saveNode(node);
  rebuild(); renderBinder();
}

async function addNode(type, where, ref = null) {
  flushEditor();
  let parentId = null, after = null;
  const cur = ref || nodeById(S.nodeId);
  if (where === 'top') parentId = null;
  else if (where === 'inside') parentId = cur.id;
  else if (where === 'after') { parentId = cur.parentId; after = cur.order; }
  else { // "here": inside the current folder, or next to the current scene
    if (!cur) parentId = null;
    else if (cur.type === 'folder') parentId = cur.id;
    else { parentId = cur.parentId; after = cur.order; }
  }
  if (type === 'scene' && parentId == null) {
    if (!S.nodes.length) { const b = await model.createNode(S.project.id, null, 'folder', 'Book 1'); S.nodes.push(b); parentId = b.id; }
    else { toast('Pick a book or folder first, then add the scene.', 'warn'); return; }
  }
  const defaultTitle = where === 'top' ? 'New book' : type === 'folder' ? 'New folder' : 'New scene';
  const title = await promptBox(type === 'folder' ? (where === 'top' ? 'New book' : 'New folder') : 'New scene', defaultTitle, 'Add');
  if (title == null) return;
  const n = await model.createNode(S.project.id, parentId, type, title || defaultTitle, after);
  S.nodes.push(n); rebuild();
  if (parentId) { const p = nodeById(parentId); if (p) p.open = true; }
  openNode(n.id);
  if (type === 'scene') setTimeout(() => editing.el?.focus(), 50);
}

function nodeMenu(anchor, n) {
  const isFolder = n.type === 'folder';
  const sibs = childrenOf(n.parentId);
  const i = sibs.findIndex(s => s.id === n.id);
  const items = [
    { label: 'Rename', onClick: async () => { const t = await promptBox('Rename', n.title, 'Save'); if (t) { n.title = t; await saveNode(n); renderAll(); } } },
  ];
  if (isFolder) {
    items.push({ label: 'New scene inside', onClick: () => addNode('scene', 'inside', n) });
    items.push({ label: 'New folder inside', onClick: () => addNode('folder', 'inside', n) });
  }
  items.push({ label: `New ${isFolder ? 'folder' : 'scene'} after this`, onClick: () => addNode(n.type, 'after', n) });
  items.push('-');
  if (i > 0) items.push({ label: 'Move up', onClick: () => moveNode(n, n.parentId, sibs[i - 1]) });
  if (i < sibs.length - 1) items.push({ label: 'Move down', onClick: () => moveNode(n, n.parentId, sibs[i + 2] || null) });
  items.push({ label: 'Move to…', onClick: () => moveToDialog(n) });
  items.push('-');
  if (!n.parentId) items.push({ label: '✨ Code Out / Code In…', onClick: () => claudeDialog(n) });
  items.push({ label: 'Export to Word (.docx)', onClick: () => exportNode(n, 'docx') });
  items.push({ label: 'Export to text (.txt)', onClick: () => exportNode(n, 'txt') });
  items.push('-');
  items.push({ label: 'Delete…', danger: true, onClick: () => deleteNode(n) });
  menu(anchor, items);
}

function moveToDialog(n) {
  const list = h('div', { class: 'pick-list' });
  let m;
  const add = (label, depth, target) => list.append(h('button', { class: 'pick-row', style: { paddingLeft: (8 + depth * 16) + 'px' }, onclick: async () => { m.close(); await moveNode(n, target, null); } }, icon('folder', 15), label));
  if (n.type === 'folder') add('(Top level — as a book)', 0, null);
  const walk = (pid, d) => { for (const f of childrenOf(pid)) { if (f.type !== 'folder' || f.id === n.id) continue; add(f.title, d, f.id); walk(f.id, d + 1); } };
  walk(null, 0);
  m = modal({ title: `Move “${n.title}” to…`, body: list });
}

async function deleteNode(n) {
  const all = [];
  const collect = (x) => { all.push(x); childrenOf(x.id).forEach(collect); };
  collect(n);
  const words = all.reduce((s, x) => s + (x.words || 0), 0);
  const ok = await confirmBox('Delete “' + n.title + '”?',
    `This removes ${all.length > 1 ? all.length + ' items' : 'this item'}${words ? ` (${words.toLocaleString()} words)` : ''}. You can get it back later from Settings → Recently deleted.`, 'Delete', true);
  if (!ok) return;
  flushEditor();
  for (const x of all) {
    if (x.type === 'scene') await db.snapshot(x, 'before delete', true);
    x.deletedAt = Date.now();
    await db.softDelete('nodes', x);
    broadcast('nodes', x.id);
  }
  S.nodes = S.nodes.filter(x => !all.includes(x));
  S.deleted.push(...all);
  rebuild();
  if (all.some(x => x.id === S.nodeId)) { S.nodeId = n.parentId; S.view = 'node'; }
  if (all.some(x => x.id === S.lastSceneId)) S.lastSceneId = null;
  renderAll();
  toast('Deleted. Restore it from Settings → Recently deleted.');
}

// ---------------------------------------------------------------- main area
function renderMain() {
  const m = $('#main');
  editing.el = null;
  if (!S.project) return m.replaceChildren(renderLibrary());
  if (S.view !== 'node' && sprint.active()) sprint.finish('left');
  if (S.view === 'color') return m.replaceChildren(renderCardView(S.color));
  if (S.view === 'timeline') return m.replaceChildren(renderTimeline());
  if (S.view === 'search') return m.replaceChildren(renderSearch());
  const n = nodeById(S.nodeId);
  if (sprint.active() && !(n && n.id === sprint.nodeId() && n.type === 'scene')) sprint.finish('left');
  if (!n) return m.replaceChildren(h('div', { class: 'scroll' }, h('div', { class: 'empty' }, 'Pick a scene from the binder, or add a book to get started.', h('br'), h('br'), h('button', { class: 'btn primary', onclick: () => addNode('folder', 'top') }, '+ New book'))));
  if (n.type === 'folder') return m.replaceChildren(renderFolder(n));
  m.replaceChildren(...renderEditor(n));
}

// ---- library
function renderLibrary() {
  const wrap = h('div', { class: 'library' },
    h('h1', {}, 'DraftStar'),
    h('div', { class: 'muted' }, 'All your projects, in one place.'));
  const fileIn = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => doImport(fileIn.files) });
  wrap.append(h('div', { class: 'lib-actions' },
    h('button', { class: 'btn primary', onclick: newProject }, '+ New project'),
    h('button', { class: 'btn', onclick: () => fileIn.click() }, 'Import Word book, Wavemaker file or backup'),
    fileIn));
  const grid = h('div', { class: 'lib-grid' });
  wrap.append(grid);
  (async () => {
    const projects = (await db.all('projects')).filter(p => !p.deleted).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const nodes = await db.all('nodes');
    if (!projects.length) grid.append(h('div', { class: 'empty' }, 'No projects yet. Start a new one, or import your Wavemaker files.'));
    for (const p of projects) {
      const words = nodes.reduce((s, n) => s + (n.projectId === p.id && n.type === 'scene' && !n.deleted ? (n.words || 0) : 0), 0);
      grid.append(projectCard(p, words));
    }
  })();
  return h('div', { class: 'scroll' }, wrap);
}
function projectCard(p, words) {
  const goal = p.goal || 0;
  const frac = goal ? Math.min(1, words / goal) : 0;
  const R = 24, C = 2 * Math.PI * R;
  const ring = h('div', { class: 'ring', html: `<svg viewBox="0 0 58 58" width="58" height="58"><circle cx="29" cy="29" r="${R}" fill="none" stroke="var(--bg3)" stroke-width="6"/><circle cx="29" cy="29" r="${R}" fill="none" stroke="var(--accent)" stroke-width="6" stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - frac)}" transform="rotate(-90 29 29)"/><text x="29" y="33" text-anchor="middle" font-size="12" fill="var(--fg)">${goal ? Math.round(frac * 100) + '%' : '✎'}</text></svg>` });
  // last 14 days sparkline
  const log = p.wordLog || {};
  const days = [];
  for (let i = 13; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); days.push(log[todayKey(d)] || 0); }
  const max = Math.max(1, ...days);
  const spark = h('div', { class: 'spark', title: 'Words written, last 14 days' }, days.map(v => h('i', { style: { height: Math.max(2, v / max * 100) + '%', opacity: v ? .85 : .2 } })));
  return h('div', { class: 'proj', onclick: () => openProject(p.id) }, ring,
    h('div', { class: 'pinfo' },
      h('h3', {}, p.title),
      h('div', { class: 'muted small' }, `${words.toLocaleString()} words${goal ? ' of ' + goal.toLocaleString() : ''}`),
      h('div', { class: 'muted small' }, 'Edited ' + fmtDate(p.updatedAt)),
      spark));
}
async function newProject() {
  const t = await promptBox('New project', 'My project', 'Create');
  if (!t) return;
  const p = await model.createProject(t);
  openProject(p.id);
}
async function doImport(files) {
  for (const f of files) {
    try {
      if (/\.(json|draftstar)$/i.test(f.name)) { const r = await restoreBackup(f); toast(`Restored “${r.title}”`); continue; }
      const found = await readImport(f);
      await importChooser(f.name, found);
    } catch (e) { console.error(e); toast(f.name + ': ' + e.message, 'warn', 8000); }
  }
  renderMain();
}
// Let Mya pick which projects to bring in, and whether a same-named project gets merged or kept separate.
async function importChooser(fileName, found) {
  const existing = (await db.all('projects')).filter(p => !p.deleted);
  const norm = s => (s || '').trim().toLowerCase().replace(/\s+/g, '');
  const rows = found.items.map(it => {
    const match = found.book ? (S.project ? existing.find(p => p.id === S.project.id) : null) : existing.find(p => norm(p.title) === norm(it.title));
    const cb = h('input', { type: 'checkbox', checked: true, style: { width: '18px', height: '18px' } });
    const sel = h('select', { style: { maxWidth: '100%' } },
      h('option', { value: 'new' }, 'Add as its own project'),
      ...existing.map(p => h('option', { value: p.id, selected: match && match.id === p.id }, 'Add into “' + p.title + '”')));
    return { it, cb, sel, el: h('div', { class: 'snap-row', style: { flexWrap: 'wrap' } }, cb,
      h('div', { class: 'grow' }, h('div', {}, h('b', {}, it.title)), h('div', { class: 'muted small' }, `${it.words.toLocaleString()} words${it.detail ? ' · ' + it.detail : ''}${match && !found.book ? ' · a project with this name is already in DraftStar' : ''}`)),
      sel) };
  });
  return new Promise(res => {
    let done = false;
    modal({
      title: `Import from ${found.kind}`,
      body: h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
        found.book ? h('p', { class: 'muted small', style: { margin: 0 } }, 'Each Heading 1 becomes a chapter and each Heading 2 becomes a scene named after it. Pick the project this book belongs in. You can rename the book afterward.') : null,
        found.book ? null : h('p', { class: 'muted small', style: { margin: 0 } }, 'Untick anything you don’t want. “Add into” puts the books next to the ones already there. If a book has the same name, the new one gets “(' + found.kind + ')” added so you can compare and delete the one you don’t need. Nothing already in DraftStar is changed.'),
        ...rows.map(r => r.el)),
      buttons: [
        { label: 'Cancel', cls: 'ghost' },
        { label: 'Import', cls: 'primary', onClick: async () => {
          done = true;
          let n = 0, w = 0;
          for (const r of rows) {
            if (!r.cb.checked) continue;
            const target = r.sel.value === 'new' ? null : r.sel.value;
            const result = await saveBuilt(await r.it.build(), target);
            n++; w += result.words;
          }
          toast(`Imported ${n} project${n === 1 ? '' : 's'} (${w.toLocaleString()} words).`, '', 6000);
          if (S.project) await openProject(S.project.id); else renderMain();
          res();
        } },
      ],
      onClose: () => { if (!done) res(); },
    });
  });
}

// ---- work on a book with Claude by copy & paste (no files)
function claudeDialog(book) {
  const words = book ? (function sum(id) { return childrenOf(id).reduce((t, c) => t + (c.type === 'scene' ? (c.words || 0) : sum(c.id)), 0); })(book.id) : 0;
  const incl = h('input', { type: 'checkbox', checked: words < 60000 });
  const buildText = () => plan.exportBook({ book, nodes: S.nodes, cards: S.cards, colors: S.project.colors, colorName, includeText: incl.checked });
  const copyBtn = h('button', { class: 'btn primary', onclick: async () => {
    flushEditor(); await saving;
    const txt = buildText();
    try { await navigator.clipboard.writeText(txt); toast('Coded out! Paste it into your Claude chat and ask for what you want.', '', 6000); }
    catch { download(safeName(book.title) + ' plan.md', new Blob([txt], { type: 'text/markdown' })); toast('Your browser blocked copying, so it was downloaded as a file instead.', 'warn', 6000); }
  } }, '📋 Code Out');
  const rulesBtn = h('button', { class: 'btn ghost', onclick: async () => {
    const txt = [plan.START, ...plan.RULES.map(r => '> ' + r), '> Colors: ' + S.project.colors.map(c => c.name).join(', ') + ', Timeline', '', '# BOOK: (title)', '', '## FOLDER: Chapter 1', '', '### SCENE: Scene title', 'What happens…', '', '# CARDS', '', '## CARD: Character name', 'Color: ' + S.project.colors[0].name, 'Linked: Scene title', 'Notes…', '', plan.END].join('\n');
    try { await navigator.clipboard.writeText(txt); toast('Format copied. Paste it into Claude with your request.', '', 5000); } catch { download('draftstar-plan-format.md', new Blob([txt], { type: 'text/markdown' })); }
  } }, 'Copy just the format (for a new book)');
  const area = h('textarea', { class: 'plan-paste', placeholder: 'Paste Claude’s reply here (the part between the <<< >>> lines, or the whole reply).' });
  const result = h('div', { class: 'muted small' });
  let pending = null;
  const preview = async () => {
    const items = plan.parsePlan(area.value);
    if (!items.some(i => ['book', 'folder', 'scene', 'card'].includes(i.kind))) { result.textContent = 'I couldn’t find any BOOK / FOLDER / SCENE / CARD headings in that. Make sure you pasted Claude’s plan.'; pending = null; applyBtn.disabled = true; return; }
    pending = await plan.planChanges({ projectId: S.project.id, items, defaultBookId: book?.id, colors: S.project.colors });
    const x = pending.sum, bits = [];
    if (x.newBook) bits.push(`a new book “${x.newBook}”`);
    if (x.newFolders) bits.push(`${x.newFolders} new folder${x.newFolders > 1 ? 's' : ''}`);
    if (x.newScenes) bits.push(`${x.newScenes} new scene${x.newScenes > 1 ? 's' : ''}`);
    if (x.textUpdates) bits.push(`${x.textUpdates} scene${x.textUpdates > 1 ? 's' : ''} with new text (old text kept in History)`);
    if (x.renamed) bits.push(`${x.renamed} renamed`);
    if (x.newCards) bits.push(`${x.newCards} new notecard${x.newCards > 1 ? 's' : ''}`);
    if (x.cardUpdates) bits.push(`${x.cardUpdates} notecard${x.cardUpdates > 1 ? 's' : ''} updated`);
    if (x.links) bits.push(`${x.links} new card link${x.links > 1 ? 's' : ''}`);
    result.textContent = bits.length ? `This will add or change in “${pending.book.title}”: ${bits.join(', ')}. Nothing will be deleted.` : 'Everything in that plan already matches DraftStar. Nothing to change.';
    applyBtn.disabled = !bits.length;
  };
  area.addEventListener('input', debounce(preview, 400));
  const applyBtn = h('button', { class: 'btn primary', disabled: true, onclick: async () => {
    if (!pending) return;
    flushEditor(); await saving;
    await plan.applyChanges(pending.ops, (store, rec) => db.save(store, rec));
    const focus = pending.book.id;
    m.close();
    const { project, nodes, cards } = await model.loadProject(S.project.id);
    S.project = project; S.nodes = nodes; S.cards = cards; rebuild();
    const b = nodeById(focus); if (b && !b.open) { b.open = true; await saveNode(b); }
    openNode(focus);
    toast('Coded in to “' + (b?.title || 'your book') + '”.', '', 5000);
  } }, 'Code In');
  const m = modal({
    title: book ? '✨ Code Out / Code In: “' + book.title + '”' : '✨ Code In a plan from Claude', wide: true,
    body: h('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px' } },
      book ? h('div', { class: 'plan-step' }, h('b', {}, '1. Code Out: give Claude the book'),
        h('div', { class: 'muted small' }, 'Copies this book’s folders, scenes and their notecards as text, with the instructions Claude needs to send it back in a format DraftStar can read.'),
        h('label', { class: 'sp-opt' }, incl, `Include the scene text (${words.toLocaleString()} words)`),
        h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, copyBtn)) :
        h('div', { class: 'plan-step' }, h('b', {}, '1. Starting a new book?'), h('div', { class: 'muted small' }, 'Copy the format and paste it into Claude with your request, so Claude answers in a way DraftStar can read. (To continue an existing book, use “Code Out / Code In” in that book’s ⋯ menu instead.)'), h('div', {}, rulesBtn)),
      h('div', { class: 'plan-step' }, h('b', {}, '2. Code In: paste Claude’s reply'), area, result)),
    buttons: [{ label: 'Close', cls: 'ghost' }],
  });
  m.box.querySelector('.mfoot').append(applyBtn);
}

// ---- folder page (no typing here — folders hold scenes)
function renderFolder(n) {
  const titleIn = h('input', { class: 'title-in', value: n.title, onchange: async () => { n.title = titleIn.value.trim() || n.title; await saveNode(n); renderBinder(); } });
  const kids = childrenOf(n.id);
  const words = (function sum(id) { return childrenOf(id).reduce((s, c) => s + (c.type === 'scene' ? (c.words || 0) : sum(c.id)), 0); })(n.id);
  const page = h('div', { class: 'folder-page' },
    h('div', { class: 'muted small' }, pathOf(n).slice(0, -1).join(' › ') || 'Book'),
    h('p', { class: 'muted' }, `${words.toLocaleString()} words in this ${n.parentId ? 'folder' : 'book'}`),
    kids.length ? null : h('div', { class: 'empty' }, 'Empty. Add a scene or a folder.'),
    ...kids.map(c => h('div', { class: 'child-row', onclick: () => openNode(c.id) },
      icon(c.type === 'folder' ? 'folder' : 'file', 18),
      h('div', { class: 'grow' }, h('div', {}, c.title), c.type === 'scene' ? h('div', { class: 'snip' }, textOf(c.content).slice(0, 140)) : null),
      h('span', { class: 'muted small', style: { textAlign: 'right' } }, c.type === 'scene' ? [sceneDateText(c, true), h('br'), (c.words || 0).toLocaleString()] : ''))),
    h('div', { class: 'lib-actions' },
      h('button', { class: 'btn', onclick: () => addNode('scene', 'inside', n) }, '+ Scene'),
      h('button', { class: 'btn', onclick: () => addNode('folder', 'inside', n) }, '+ Folder')));
  const bar = h('div', { class: 'topbar' },
    icon('folder', 18), titleIn,
    h('div', { class: 'tgroup' },
      h('button', { class: 'tbtn', title: 'Export', onclick: (e) => exportMenu(e.currentTarget, n) }, icon('download')),
      h('button', { class: 'tbtn' + (S.notesOpen ? ' on' : ''), title: 'Notes panel', onclick: toggleNotes }, icon('sidebar'))));
  return h('div', { style: { display: 'contents' } }, bar, h('div', { class: 'scroll' }, page));
}
function toggleNotes() { S.notesOpen = !S.notesOpen; if (!isPhone()) db.kvSet('notesOpen', S.notesOpen); if (isPhone() && S.notesOpen) S.binderOpen = false; renderLayout(); $$tbtnNotes(); }
function $$tbtnNotes() { document.querySelectorAll('.tbtn[title="Notes panel"]').forEach(b => b.classList.toggle('on', S.notesOpen)); }

// ---- scene editor
function renderEditor(n) {
  editing.node = n; editing.loadedRev = n.rev || 0; editing.dirty = false;
  const titleIn = h('input', { class: 'title-in', value: n.title, onchange: async () => { flushEditor(); n.title = titleIn.value.trim() || n.title; await saveNode(n); renderBinder(); } });
  const ed = h('div', { class: 'editor', contenteditable: 'true', spellcheck: 'true', 'data-placeholder': 'Start writing…' });
  const slot = h('div', { class: 'sprint-slot' });
  editing.el = ed;
  loadEditorContent();
  const cmd = (c) => (e) => { e.preventDefault(); ed.focus(); document.execCommand(c); onEdit(); updateToolbar(); };
  // text size is a per-device reading preference, not formatting
  const sizeBtn = h('span', { style: { display: 'inline-flex' } },
    h('button', { class: 'tbtn', title: 'Smaller text on this device', onmousedown: e => e.preventDefault(), onclick: () => screenSize(-1) }, h('span', { style: { fontSize: '12px' } }, 'A−')),
    h('button', { class: 'tbtn', title: 'Bigger text on this device', onmousedown: e => e.preventDefault(), onclick: () => screenSize(+1) }, h('span', { style: { fontSize: '17px' } }, 'A+')));
  const bar = h('div', { class: 'topbar' },
    h('div', { class: 'tgroup' },
      h('button', { class: 'tbtn fmt-b', title: 'Bold (Ctrl+B)', onmousedown: cmd('bold') }, h('b', {}, 'B')),
      h('button', { class: 'tbtn fmt-i', title: 'Italic (Ctrl+I)', onmousedown: cmd('italic') }, h('i', { style: { fontFamily: 'Georgia,serif' } }, 'I')),
      h('button', { class: 'tbtn fmt-u', title: 'Underline (Ctrl+U)', onmousedown: cmd('underline') }, h('u', {}, 'U')),
      sizeBtn),
    titleIn,
    h('div', { class: 'tgroup' },
      h('button', { class: 'tbtn hide-phone sprint-btn' + (sprint.active() ? ' on' : ''), title: 'Unicorn Sprint: keep typing to outrun the storm', onclick: () => sprint.active() ? sprint.finish('stopped') : sprint.setup({ slot, editor: ed, nodeId: n.id, onEnd: sprintDone }) }, icon('bolt')),
      dateButton(n),
      h('button', { class: 'tbtn', title: 'Scene history', onclick: () => historyDialog(n) }, icon('history')),
      h('button', { class: 'tbtn', title: 'Export', onclick: (e) => exportMenu(e.currentTarget, n) }, icon('download')),
      h('button', { class: 'tbtn' + (S.notesOpen ? ' on' : ''), title: 'Notes panel', onclick: toggleNotes }, icon('sidebar'))));
  ed.addEventListener('input', onEdit);
  ed.addEventListener('blur', () => { flushEditor(); updateTyping(); });
  ed.addEventListener('focus', () => setTimeout(updateTyping, 300));
  ed.addEventListener('paste', onPaste);
  ed.addEventListener('focus', () => { if (!ed.innerHTML.trim()) ed.innerHTML = '<p><br></p>'; });
  document.onselectionchange = () => { updateToolbar(); if (document.activeElement === ed) { const o = caretOffset(ed); if (o != null) rememberPos(n.id, { caret: o }); } };
  // coming back to the scene by tapping the empty page area: put the cursor back where it was, not at the end
  ed._restoreCaret = () => { const m = posMem[n.id]; if (m?.caret != null && setCaretOffset(ed, m.caret)) return true; return false; };
  const status = h('div', { class: 'statusbar' },
    h('span', { class: 'wc-scene' }), h('span', { class: 'wc-today' }), h('span', { class: 'grow' }),
    h('span', { class: 'sync-note', title: 'Tap the cloud button for sync options' }, sync.state.message),
    h('span', { class: 'saved-note' }, 'Saved'));
  setTimeout(() => updateStatus(), 0);
  if (sprint.active() && sprint.nodeId() === n.id) sprint.attach(slot, ed);
  const scroller = h('div', { class: 'scroll', onclick: (e) => { if (e.target.classList.contains('scroll') || e.target.classList.contains('page')) placeCaretAtEnd(ed); } }, h('div', { class: 'page' }, ed));
  // remember where you were in this scene, and come back to exactly that spot
  scroller.addEventListener('scroll', () => { if (scroller.isConnected && scroller.clientHeight > 0 && !scroller._restoring) rememberPos(n.id, { top: scroller.scrollTop }); }, { passive: true });
  restorePos(n.id, scroller);
  return [bar, scroller, slot, status];
}
function sprintDone(r) {
  flushEditor();
  document.querySelector('.sprint-btn')?.classList.remove('on');
  if (r.why === 'left' && !r.words) return;
  const mins = r.minutes < 1.5 ? Math.round(r.minutes * 60) + ' sec' : Math.round(r.minutes) + ' min';
  toast(`🦄 Sprint over: ${r.words.toLocaleString()} words in ${mins}${r.minutes > 0.2 ? `, ${Math.round(r.words / r.minutes)} wpm` : ''}${r.caught ? ` (caught ${r.caught}×)` : ''}. All saved in your scene.`, '', 7000);
}
// ---- reading position per scene (kept on this device)
const POS_KEY = 'draftstar-pos';
let posMem = (() => { try { return JSON.parse(localStorage.getItem(POS_KEY) || '{}'); } catch { return {}; } })();
const savePosSoon = debounce(() => {
  const keys = Object.keys(posMem);
  if (keys.length > 200) keys.sort((a, b) => (posMem[a].at || 0) - (posMem[b].at || 0)).slice(0, keys.length - 200).forEach(k => delete posMem[k]);
  try { localStorage.setItem(POS_KEY, JSON.stringify(posMem)); } catch {}
}, 800);
function rememberPos(id, part) { posMem[id] = { ...(posMem[id] || {}), ...part, at: Date.now() }; savePosSoon(); }
function restorePos(id, scroller) {
  const m = posMem[id]; if (!m || !m.top) return;
  scroller._restoring = true;
  // wait for the text to be laid out, then jump back (twice, in case fonts/keyboard shift things)
  const go = () => { if (scroller.isConnected) scroller.scrollTop = m.top; };
  requestAnimationFrame(() => { go(); requestAnimationFrame(() => { go(); setTimeout(() => { go(); scroller._restoring = false; }, 120); }); });
}
// caret position as a character offset, so a tap on "back to scene" can put the cursor where it was
function caretOffset(ed) {
  const sel = getSelection(); if (!sel.rangeCount || !ed.contains(sel.anchorNode)) return null;
  const r = document.createRange(); r.selectNodeContents(ed); r.setEnd(sel.anchorNode, sel.anchorOffset);
  return r.toString().length;
}
function setCaretOffset(ed, off) {
  const w = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT); let n, left = off;
  while ((n = w.nextNode())) { if (left <= n.length) { const r = document.createRange(); r.setStart(n, left); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; } left -= n.length; }
  return false;
}
// keyboard is up when the editor has focus and the screen got much shorter
let fullVH = 0;
addEventListener('orientationchange', () => { fullVH = 0; });
function updateTyping() {
  const vh = window.visualViewport ? window.visualViewport.height : innerHeight;
  fullVH = Math.max(fullVH, vh);
  const kb = vh < fullVH * 0.75;
  document.body.classList.toggle('typing', !!(editing.el && document.activeElement === editing.el && kb));
}
if (window.visualViewport) visualViewport.addEventListener('resize', () => updateTyping());
function placeCaretAtEnd(el) {
  if (el._restoreCaret && document.activeElement !== el) {
    const sc = el.closest('.scroll'), top = sc?.scrollTop;
    el.focus({ preventScroll: true });
    if (el._restoreCaret()) { if (sc) sc.scrollTop = top; return; }
  }
  el.focus();
  const r = document.createRange(); r.selectNodeContents(el); r.collapse(false);
  const s = getSelection(); s.removeAllRanges(); s.addRange(r);
}
function loadEditorContent() {
  if (!editing.el || !editing.node) return;
  editing.el.innerHTML = editing.node.content || '';
  editing.loadedRev = editing.node.rev || 0;
  editing.dirty = false;
}
function updateToolbar() {
  if (!editing.el) return;
  const q = c => { try { return document.queryCommandState(c); } catch { return false; } };
  const inEd = editing.el.contains(getSelection()?.anchorNode);
  document.querySelector('.fmt-b')?.classList.toggle('on', inEd && q('bold'));
  document.querySelector('.fmt-i')?.classList.toggle('on', inEd && q('italic'));
  document.querySelector('.fmt-u')?.classList.toggle('on', inEd && q('underline'));
}
function sizeMenu(anchor) {
  const ed = editing.el;
  const sel = getSelection();
  const saved = sel.rangeCount && ed.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
  const apply = (cls) => {
    ed.focus();
    if (saved) { sel.removeAllRanges(); sel.addRange(saved); }
    if (sel.isCollapsed) { toast('Select some text first, then pick a size.'); return; }
    document.execCommand('styleWithCSS', false, false);
    document.execCommand('fontSize', false, '7');
    ed.querySelectorAll('font[size="7"]').forEach(f => {
      f.querySelectorAll('span[class^="fs-"]').forEach(s => s.replaceWith(...s.childNodes));
      if (cls) { const s = document.createElement('span'); s.className = cls; s.append(...f.childNodes); f.replaceWith(s); }
      else f.replaceWith(...f.childNodes);
    });
    onEdit();
  };
  menu(anchor, [
    { label: 'Small text', onClick: () => apply('fs-s') },
    { label: 'Normal text', onClick: () => apply('') },
    { label: 'Large text', onClick: () => apply('fs-l') },
    { label: 'Extra large text', onClick: () => apply('fs-xl') },
    '-',
    { label: 'Make everything bigger on screen (A+)', onClick: () => screenSize(+1) },
    { label: 'Make everything smaller on screen (A−)', onClick: () => screenSize(-1) },
  ]);
}
function screenSize(d) {
  const cur = parseInt(localStorage.getItem('draftstar-textsize') || '19', 10);
  const v = Math.max(13, Math.min(32, cur + d * 2));
  localStorage.setItem('draftstar-textsize', v);
  document.documentElement.style.setProperty('--editor-size', v + 'px');
}
function onPaste(e) {
  e.preventDefault();
  const cd = e.clipboardData;
  let html = cd.getData('text/html');
  if (html) html = cleanHtml(html);
  else {
    const text = cd.getData('text/plain');
    const lines = text.replace(/\r/g, '').split(/\n/);
    html = lines.length > 1 ? lines.map(l => `<p>${escapeHtml(l) || '<br>'}</p>`).join('') : escapeHtml(text);
  }
  document.execCommand('insertHTML', false, html);
  onEdit();
}
const saveSoon = debounce(() => saveEditor(), 800);
function onEdit() {
  editing.dirty = true;
  const note = document.querySelector('.saved-note');
  if (note) { note.textContent = 'Saving…'; note.classList.add('dirty'); }
  updateStatusSoon();
  saveSoon();
}
const updateStatusSoon = debounce(() => updateStatus(), 400);
function updateStatus() {
  const n = editing.node; if (!n || !editing.el) return;
  const w = countWords(editing.el.innerHTML);
  const total = model.projectWords(S.nodes) - (n.words || 0) + w;
  const sc = document.querySelector('.wc-scene'); if (sc) sc.textContent = `${w.toLocaleString()} words in scene · ${total.toLocaleString()} total`;
  const td = document.querySelector('.wc-today');
  const start = (S.project.wordsAtDayStart || {})[todayKey()];
  if (td) td.textContent = start != null ? `+${Math.max(0, total - start).toLocaleString()} today` : '';
}
function flushEditor() { saveSoon.flush(); }

let saving = Promise.resolve();
function saveEditor() {
  saving = saving.then(doSave).catch(e => { console.error(e); toast('Could not save: ' + e.message, 'warn', 8000); });
  return saving;
}
async function doSave() {
  const n = editing.node, ed = editing.el;
  if (!n || !ed || !editing.dirty) return;
  let html = ed.innerHTML;
  if (html === '<p><br></p>' || html === '<br>') html = '';
  const stored = await db.get('nodes', n.id);
  if (stored && (stored.rev || 0) !== editing.loadedRev && stored.content !== n.content) {
    // Someone else (another tab / device) changed this scene since we loaded it. Keep BOTH.
    const copy = await model.createNode(n.projectId, n.parentId, 'scene', n.title + ' (conflict copy ' + fmtDate(Date.now()) + ')', n.order);
    copy.content = html; copy.words = countWords(html); copy.cardIds = [...(n.cardIds || [])];
    await db.save('nodes', copy);
    S.nodes.push(copy);
    Object.assign(n, stored);
    loadEditorContent();
    rebuild(); renderBinder();
    toast('This scene was changed somewhere else. Your version was kept as a “conflict copy” right below it.', 'warn', 9000);
    return;
  }
  if (stored && stored.content === html && stored.title === n.title) { editing.dirty = false; markSaved(); return; }
  n.content = html;
  n.words = countWords(html);
  editing.dirty = false;
  await saveNode(n);
  await db.snapshot(n, 'auto');
  await model.recordProgress(S.project, S.nodes);
  markSaved();
  // refresh the word count in the binder row without re-rendering everything
  const row = document.querySelector(`.tnode[data-id="${n.id}"] .tcount`);
  if (row) row.textContent = n.words ? n.words.toLocaleString() : '';
  const prog = document.querySelector('.bhead .prog span');
  if (prog) prog.textContent = `${model.projectWords(S.nodes).toLocaleString()} words`;
}
function markSaved() {
  const note = document.querySelector('.saved-note');
  if (note && !editing.dirty) { note.textContent = 'Saved on this device ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); note.classList.remove('dirty'); }
}

// ---- scene dates
// A scene's date is its own, or carried over from the nearest earlier dated scene in the same book.
function bookScenes(n) {
  const book = bookOf(n); const out = [];
  const walk = (id) => { for (const c of childrenOf(id)) { if (c.type === 'scene') out.push(c); else walk(c.id); } };
  if (book) walk(book.id);
  return out;
}
function effectiveDate(n) {
  if (n.day != null) return { day: n.day, time: n.time || '', from: null };
  const list = bookScenes(n); const i = list.findIndex(x => x.id === n.id);
  for (let j = i - 1; j >= 0; j--) if (list[j].day != null) return { day: list[j].day, time: '', from: list[j] };
  return null;
}
function sceneDateText(n, short = false) {
  const c = S.project.calendar; const e = c && effectiveDate(n);
  if (!e) return '';
  return (e.from ? '↳ ' : '') + cal.label(c, e.day, { short }) + (e.time ? ' · ' + e.time : '');
}
function dateButton(n) {
  const txt = S.project.calendar ? sceneDateText(n, true) : '';
  const e = S.project.calendar && effectiveDate(n);
  return h('button', { class: 'tbtn date-btn', title: e?.from ? 'Date carried over from “' + e.from.title + '”. Tap to set this scene\'s date' : 'Scene date', onclick: () => dateDialog(n), style: { gap: '6px', display: 'inline-flex', alignItems: 'center', opacity: e?.from ? .7 : 1 } },
    icon('calendar'), txt ? h('span', { class: 'hide-phone small' }, txt) : null);
}
// A month grid for the story calendar. marks(day) returns extra content for a cell (or null).
function calGrid({ calx, year, month, selected = null, marks = () => null, onPick = null, onNav, compact = false }) {
  const g = cal.monthGrid(calx, year, month);
  const nav = (n) => { const t = cal.shiftMonth(calx, year, month, n); onNav(t.year, t.month); };
  const table = h('div', { class: 'cg-grid' + (compact ? ' compact' : ''), style: { gridTemplateColumns: (g.hasRowLabels ? 'auto ' : '') + `repeat(${g.heads.length}, minmax(0, 1fr))` } },
    g.hasRowLabels ? h('div', { class: 'cg-head' }) : null,
    g.heads.map(x => h('div', { class: 'cg-head' }, x)),
    g.rows.flatMap(r => [
      g.hasRowLabels ? h('div', { class: 'cg-week' }, r.label) : null,
      ...r.cells.map(c => !c ? h('div', { class: 'cg-cell empty' }) : (() => {
        const m = marks(c.day);
        return h('div', { class: 'cg-cell' + (c.day === selected ? ' sel' : '') + (m ? ' has' : '') + (onPick ? ' pick' : ''), title: cal.label(calx, c.day), onclick: onPick ? () => onPick(c.day) : null },
          h('div', { class: 'cg-date' }, String(c.date)), m);
      })()),
    ]));
  return h('div', { class: 'cg' },
    h('div', { class: 'cg-top' },
      h('button', { class: 'tbtn', title: 'Previous month', onclick: () => nav(-1) }, '‹'),
      h('div', { class: 'cg-title' }, g.title),
      h('button', { class: 'tbtn', title: 'Next month', onclick: () => nav(1) }, '›')),
    table);
}
const ownDatedDays = () => new Set(S.nodes.filter(n => n.type === 'scene' && n.day != null).map(n => n.day));

// Generic story-date picker. Resolves {day, time} on Save, 'clear' on Clear, or null if closed.
function pickDayDialog({ title, day, time = '', showTime = true, note = null, canClear = false, foot = null }) {
  const c = S.project.calendar;
  if (day == null) day = c.type === 'real' ? Math.floor(Date.now() / 86400000) : 0;
  return new Promise(res => {
    let result = null;
    const timeIn = h('input', { value: time || '', placeholder: 'optional, e.g. late evening', style: { width: '100%' } });
    const label = h('div', { style: { fontWeight: '600', fontSize: '17px' } });
    const pick = h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } });
    let drawPick = () => {
      label.textContent = cal.label(c, day);
      if (c.type === 'real') {
        const inp = h('input', { type: 'date', value: cal.toISO(day), onchange: () => { if (inp.value) { day = cal.fromISO(inp.value); drawPick(); } } });
        pick.replaceChildren(inp);
      } else {
        const p = cal.parts(c, day);
        const dIn = h('input', { type: 'number', min: '1', value: p.date, style: { width: '70px' }, title: 'Day' });
        const mSel = h('select', {}, c.months.map((m, i) => h('option', { value: i, selected: i === p.month }, String(i + 1).padStart(2, '0') + (m.name ? ' ' + m.name : ''))));
        const yIn = h('input', { type: 'number', value: p.year, style: { width: '90px' }, title: 'Year' });
        const upd = () => { day = cal.fromParts(c, parseInt(yIn.value, 10) || 1, parseInt(mSel.value, 10), parseInt(dIn.value, 10) || 1); drawPick(); };
        [dIn, mSel, yIn].forEach(x => x.addEventListener('change', upd));
        pick.replaceChildren(dIn, h('span', { style: { alignSelf: 'center' } }, '/'), mSel, h('span', { style: { alignSelf: 'center' } }, '/'), yIn);
      }
    };
    const gridBox = h('div', {});
    const dated = ownDatedDays();
    let view = null;
    const drawGrid = () => {
      const p0 = cal.parts(c, day);
      if (!view) view = { year: p0.year, month: p0.month };
      gridBox.replaceChildren(calGrid({ calx: c, year: view.year, month: view.month, selected: day, compact: true,
        marks: d => dated.has(d) ? h('i', { class: 'cg-dot' }) : null,
        onPick: d => { day = d; drawPick(); },
        onNav: (y, m) => { view = { year: y, month: m }; drawGrid(); } }));
    };
    const basePick = drawPick;
    drawPick = () => { basePick(); const p1 = cal.parts(c, day); view = { year: p1.year, month: p1.month }; drawGrid(); };
    drawPick();
    const nudge = (txt, fn) => h('button', { class: 'btn ghost', onclick: () => { day = fn(day); drawPick(); } }, txt);
    const wk = cal.weekLength(c);
    modal({
      title,
      body: h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
        note ? h('div', { class: 'muted small' }, note) : null,
        label, pick, gridBox,
        h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
          nudge('−1 day', d => d - 1), nudge('+1 day', d => d + 1), nudge(`+1 week`, d => d + wk), nudge('+1 month', d => cal.addMonths(c, d, 1)), nudge('+1 year', d => cal.addMonths(c, d, c.type === 'real' ? 12 : (c.monthsPerYear || c.months.length)))),
        showTime ? h('div', {}, h('label', {}, 'Time of day'), timeIn) : null,
        foot ? h('div', { class: 'muted small' }, foot) : null),
      buttons: [
        canClear ? { label: 'Clear date', cls: 'ghost', onClick: () => { result = 'clear'; } } : null,
        { label: 'Save', cls: 'primary', onClick: () => { result = { day, time: timeIn.value.trim() }; } },
      ].filter(Boolean),
      onClose: () => res(result),
    });
  });
}
async function dateDialog(n) {
  if (!S.project.calendar) { const ok = await calendarSetup(); if (!ok) return; }
  const e = effectiveDate(n);
  const r = await pickDayDialog({
    title: 'Date: ' + n.title, day: e ? e.day : null, time: n.time || '', canClear: n.day != null,
    note: e?.from && n.day == null ? `Right now this scene uses the date from “${e.from.title}”. Push it forward or pick a date, then Save.` : null,
    foot: 'Scenes after this one with no date of their own will show this date too, until you change one.',
  });
  if (!r) return;
  flushEditor(); await saving;
  if (r === 'clear') { delete n.day; delete n.time; } else { n.day = r.day; n.time = r.time; }
  await saveNode(n); renderMain();
}
function calendarSetup() {
  return new Promise(res => {
    const cur = S.project.calendar;
    let type = cur?.type || 'real';
    const num = (v, w = '70px') => h('input', { type: 'number', min: '1', value: v, style: { width: w } });
    const D = num(cur?.daysPerWeek || 5), W = num(cur?.weeksPerMonth || 6), M = num(cur?.monthsPerYear || 12);
    const names = (arr) => h('input', { value: (arr || []).join(', '), placeholder: 'optional, separated by commas', style: { width: '100%' } });
    const dayN = names(cur?.dayNames), weekN = names(cur?.weekNames), monthN = names(cur?.monthNames);
    const sD = h('input', { type: 'number', min: '1', value: cur?.shortest ? cur.shortest.date : '', placeholder: 'DD', style: { width: '70px' } });
    const sM = h('input', { type: 'number', min: '1', value: cur?.shortest ? cur.shortest.month + 1 : '', placeholder: 'MM', style: { width: '70px' } });
    const row = (...k) => h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } }, ...k);
    const fantasyBox = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
      row(D, h('span', {}, 'days per week'), W, h('span', {}, 'weeks per month'), M, h('span', {}, 'months per year')),
      h('div', {}, h('label', {}, 'Day names'), dayN),
      h('div', {}, h('label', {}, 'Week names'), weekN),
      h('div', {}, h('label', {}, 'Month names'), monthN),
      h('div', {}, h('label', {}, 'Shortest day of the year (for rough seasons, optional)'), row(sD, h('span', {}, '/'), sM, h('span', { class: 'muted small' }, 'DD / MM'))));
    const radio = (val, txt) => h('label', { style: { display: 'flex', gap: '8px', alignItems: 'center', fontSize: '15px', color: 'var(--fg)' } },
      h('input', { type: 'radio', name: 'caltype', checked: type === val, onchange: () => { type = val; fantasyBox.hidden = type !== 'fantasy'; } }), txt);
    fantasyBox.hidden = type !== 'fantasy';
    let done = false;
    const list = inp => inp.value.split(',').map(x => x.trim()).filter(Boolean);
    modal({
      title: 'Story calendar for this project',
      body: h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
        radio('real', 'Real-world calendar'), radio('fantasy', 'My own calendar (DD/MM/YY)'), fantasyBox,
        cur ? h('div', { class: 'muted small' }, 'Changing the calendar keeps each scene the same number of days from the start, but the dates will read differently.') : null),
      buttons: [{ label: 'Cancel', cls: 'ghost' }, { label: 'Save calendar', cls: 'primary', onClick: async () => {
        if (type === 'real') S.project.calendar = { type: 'real' };
        else {
          const c = { type: 'fantasy', daysPerWeek: Math.max(1, +D.value || 5), weeksPerMonth: Math.max(1, +W.value || 6), monthsPerYear: Math.max(1, +M.value || 12), dayNames: list(dayN), weekNames: list(weekN), monthNames: list(monthN) };
          const sd = parseInt(sD.value, 10), sm = parseInt(sM.value, 10);
          if (sd && sm) c.shortest = { date: Math.min(sd, c.daysPerWeek * c.weeksPerMonth), month: Math.min(sm, c.monthsPerYear) - 1 };
          S.project.calendar = c;
        }
        await saveProject(); done = true; res(true); renderMain();
      } }],
      onClose: () => { if (!done) res(false); },
    });
  });
}

// ---- scene history (snapshots)
async function historyDialog(n) {
  flushEditor(); await saving;
  const snaps = await db.snapshotsFor(n.id);
  const preview = h('div', { class: 'snap-preview' }, 'Pick a version to preview it.');
  const list = h('div', { class: 'pick-list' });
  let m;
  if (!snaps.length) list.append(h('div', { class: 'muted' }, 'No earlier versions yet. DraftStar saves one about every 10 minutes while you write.'));
  for (const s of snaps) {
    list.append(h('div', { class: 'snap-row' },
      h('div', { class: 'grow' }, h('div', {}, fmtDate(s.savedAt)), h('div', { class: 'muted small' }, `${(s.words || 0).toLocaleString()} words · ${s.reason}`)),
      h('button', { class: 'btn ghost', onclick: () => { preview.innerHTML = s.content || '<em>(empty)</em>'; } }, 'Preview'),
      h('button', { class: 'btn', onclick: async () => {
        if (!await confirmBox('Restore this version?', 'Your current text is saved as a version first, so nothing is lost.', 'Restore')) return;
        await db.snapshot(n, 'before restore', true);
        n.content = s.content; n.words = countWords(s.content);
        await saveNode(n);
        m.close(); renderMain(); toast('Restored the version from ' + fmtDate(s.savedAt));
      } }, 'Restore')));
  }
  m = modal({ title: 'History: ' + n.title, body: h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } }, list, preview), wide: true });
}

// ---- export
function exportMenu(anchor, n) {
  const book = bookOf(n);
  const items = [
    { label: `This ${n.type === 'scene' ? 'scene' : n.parentId ? 'folder' : 'book'} → Word (.docx)`, onClick: () => exportNode(n, 'docx') },
    { label: `This ${n.type === 'scene' ? 'scene' : n.parentId ? 'folder' : 'book'} → text (.txt)`, onClick: () => exportNode(n, 'txt') },
  ];
  if (book && book.id !== n.id) {
    items.push('-');
    items.push({ label: `Whole book “${book.title}” → Word (.docx)`, onClick: () => exportNode(book, 'docx') });
    items.push({ label: `Whole book “${book.title}” → text (.txt)`, onClick: () => exportNode(book, 'txt') });
  }
  menu(anchor, items);
}
async function exportNode(n, fmt) {
  flushEditor(); await saving;
  const items = exportItems(n, childrenOf);
  const name = safeName(n.title);
  if (fmt === 'docx') download(name + '.docx', buildDocx(n.title, items));
  else download(name + '.txt', buildTxt(items));
}

// ---------------------------------------------------------------- notes panel
function renderNotes() {
  const p = $('#notes');
  const n = S.project && nodeById(S.nodeId);
  if (!n || S.view !== 'node') { p.replaceChildren(); return; }
  const cards = (n.cardIds || []).map(cardById).filter(Boolean);
  const list = h('div', { class: 'nlist' });
  if (!cards.length) list.append(h('div', { class: 'empty small' }, `No notes on this ${n.type === 'scene' ? 'scene' : 'folder'} yet.`));
  for (const c of cards) list.append(cardEl(c, { onUnlink: () => unlinkCard(c, n) }));
  p.replaceChildren(
    h('div', { class: 'nhead' }, h('h3', {}, 'Notes · ' + n.title), h('button', { class: 'tbtn', title: 'Hide notes', onclick: toggleNotes }, icon('x'))),
    list,
    h('div', { class: 'nfoot' },
      h('button', { onclick: (e) => newCardMenu(e.currentTarget, n) }, '+ New note'),
      h('button', { onclick: () => linkExistingDialog(n) }, 'Add existing')));
}
function newCardMenu(anchor, n) {
  const items = S.project.colors.map(c => ({ label: '● ' + c.name, onClick: () => newCard(c.key, n) }));
  items.push({ label: '● Timeline event', onClick: () => newCard(model.TIMELINE, n) });
  menu(anchor, items);
  // colour the dots
  document.querySelectorAll('.menu button').forEach((b, i) => { const key = i < S.project.colors.length ? S.project.colors[i].key : model.TIMELINE; b.style.setProperty('--d', colorHex(key)); b.innerHTML = `<span style="color:${colorHex(key)}">●</span> ${escapeHtml(b.textContent.slice(2))}`; });
}
async function newCard(color, linkTo = null) {
  const c = await model.createCard(S.project.id, color);
  S.cards.push(c);
  if (linkTo) await linkCard(c, linkTo, false);
  renderRail();
  cardDialog(c, true);
}
async function linkCard(card, node, rerender = true) {
  if (node.id === editing.node?.id) { flushEditor(); await saving; }
  node.cardIds = node.cardIds || [];
  if (!node.cardIds.includes(card.id)) { node.cardIds.push(card.id); await saveNode(node); }
  if (rerender) { renderNotes(); renderBinder(); if (S.view !== 'node') renderMain(); }
}
async function unlinkCard(card, node) {
  if (node.id === editing.node?.id) { flushEditor(); await saving; }
  node.cardIds = (node.cardIds || []).filter(id => id !== card.id);
  await saveNode(node);
  renderNotes(); renderBinder();
}
function linkExistingDialog(n) {
  const q = h('input', { placeholder: 'Search notecards…', style: { width: '100%' } });
  const list = h('div', { class: 'pick-list' });
  let m;
  const draw = () => {
    const s = q.value.toLowerCase();
    const have = new Set(n.cardIds || []);
    const matches = S.cards.filter(c => !have.has(c.id) && (!s || (c.title + ' ' + textOf(c.body) + ' ' + (c.labels || []).join(' ')).toLowerCase().includes(s)))
      .sort((a, b) => (a.title || '').localeCompare(b.title || ''));
    list.replaceChildren(...matches.slice(0, 200).map(c => h('button', { class: 'pick-row', onclick: async () => { await linkCard(c, n); m.close(); } },
      h('span', { class: 'd', style: { background: colorHex(c.color) } }), h('span', {}, c.title || '(untitled)'), h('span', { class: 'muted small' }, ' · ' + colorName(c.color)))));
    if (!matches.length) list.append(h('div', { class: 'muted' }, 'No matching notecards.'));
  };
  q.addEventListener('input', draw);
  draw();
  m = modal({ title: 'Add an existing notecard', body: h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } }, q, list) });
  setTimeout(() => q.focus(), 30);
}

function cardEl(c, { onUnlink, showWhen } = {}) {
  const scenes = linkedNodes(c);
  const el = h('div', { class: 'card', style: { '--cc': colorHex(c.color) }, onclick: (e) => { if (e.target.closest('button')) return; cardDialog(c); } },
    showWhen && c.when ? h('div', { class: 'cwhen' }, c.when) : null,
    h('div', { class: 'ct' }, c.title || '(untitled)'),
    c.body ? h('div', { class: 'cb', html: c.body }) : null,
    (c.labels || []).length || scenes.length ? h('div', { class: 'chips' },
      (c.labels || []).map(l => h('span', { class: 'chip label' }, '#' + l)),
      scenes.map(s => h('button', { class: 'chip', title: 'Go to ' + pathOf(s).join(' › '), onclick: () => openNode(s.id) }, (s.type === 'folder' ? '📁 ' : '↪ ') + s.title))) : null,
    onUnlink ? h('button', { class: 'unlink', title: 'Remove from this scene (the card is kept)', onclick: onUnlink }, '×') : null);
  el.style.setProperty('--cc', colorHex(c.color));
  return el;
}

function cardDialog(c, isNew = false) {
  const title = h('input', { value: c.title || '', placeholder: 'Title', style: { width: '100%', fontWeight: '600' } });
  const body = h('div', { class: 'mini-editor', contenteditable: 'true', html: c.body || '' });
  body.addEventListener('paste', e => { e.preventDefault(); const t = e.clipboardData.getData('text/html'); document.execCommand('insertHTML', false, t ? cleanHtml(t) : escapeHtml(e.clipboardData.getData('text/plain')).replace(/\n/g, '<br>')); });
  const when = h('input', { value: c.when || '', placeholder: 'e.g. 2026-03-14, Day 3, or Year 2 Spring', style: { width: '100%' } });
  let cday = c.day ?? null;
  const dayBtn = h('button', { class: 'btn ghost', style: { display: 'inline-flex', gap: '6px', alignItems: 'center' } });
  const drawDay = () => dayBtn.replaceChildren(icon('calendar'), cday != null && S.project.calendar ? cal.label(S.project.calendar, cday) : 'Set story date');
  dayBtn.onclick = async () => {
    if (!S.project.calendar) { const ok = await calendarSetup(); if (!ok) return; }
    const r = await pickDayDialog({ title: 'Story date: ' + (title.value.trim() || 'event'), day: cday, showTime: false, canClear: cday != null, foot: 'Puts this event on the timeline next to the scenes set on the same day.' });
    if (!r) return; cday = r === 'clear' ? null : r.day; drawDay();
  };
  drawDay();
  const whenWrap = h('div', {}, h('label', {}, 'Story date'), dayBtn,
    h('label', { style: { marginTop: '10px' } }, 'Written date (optional, e.g. “Day 3” or “Year 2 Spring”)'), when);
  const labels = h('input', { value: (c.labels || []).join(', '), placeholder: 'optional tags, comma separated', style: { width: '100%' } });
  let color = c.color;
  const pick = h('div', { class: 'colorpick' });
  const drawPick = () => {
    pick.replaceChildren(...[...S.project.colors.map(x => x.key), model.TIMELINE].map(k => h('button', { class: k === color ? 'on' : '', title: colorName(k), style: { background: colorHex(k) }, onclick: () => { color = k; drawPick(); whenWrap.hidden = false; } })));
  };
  drawPick();
  whenWrap.hidden = !(c.color === model.TIMELINE || c.when || c.day != null);
  const fmt = (cmd) => h('button', { class: 'tbtn', onmousedown: (e) => { e.preventDefault(); document.execCommand(cmd); } }, cmd === 'bold' ? h('b', {}, 'B') : cmd === 'italic' ? h('i', {}, 'I') : h('u', {}, 'U'));
  const linksBox = h('div', { class: 'chips' });
  const drawLinks = () => {
    const scenes = linkedNodes(c);
    linksBox.replaceChildren(
      ...scenes.map(s => h('span', { class: 'chip', style: { display: 'inline-flex', gap: '6px', alignItems: 'center' } },
        h('button', { title: 'Go there', onclick: async () => { await commit(); m.close(); openNode(s.id); } }, (s.type === 'folder' ? '📁 ' : '↪ ') + s.title),
        h('button', { title: 'Unlink', onclick: async () => { await unlinkCard(c, s); drawLinks(); } }, '×'))),
      h('button', { class: 'chip', onclick: () => pickNodeDialog(async (node) => { await linkCard(c, node); drawLinks(); }) }, '+ Link to a scene'));
  };
  drawLinks();
  const commit = async () => {
    const next = { title: title.value.trim(), body: cleanHtml(body.innerHTML), when: when.value.trim(), color, labels: labels.value.split(',').map(s => s.trim()).filter(Boolean) };
    const changed = next.title !== c.title || next.body !== (c.body || '') || next.when !== (c.when || '') || next.color !== c.color || next.labels.join(',') !== (c.labels || []).join(',') || cday !== (c.day ?? null);
    if (!changed) return;
    Object.assign(c, next);
    if (cday == null) delete c.day; else c.day = cday;
    await saveCard(c);
    renderRail(); renderNotes(); renderBinder(); if (S.view !== 'node') renderMain();
  };
  const m = modal({
    title: isNew ? 'New notecard' : 'Notecard',
    body: h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
      title, pick,
      h('div', {}, h('div', { style: { display: 'flex', gap: '2px' } }, fmt('bold'), fmt('italic'), fmt('underline')), body),
      whenWrap,
      h('div', {}, h('label', {}, 'Linked scenes'), linksBox),
      h('div', {}, h('label', {}, 'Tags'), labels)),
    buttons: [
      { label: 'Delete card', cls: 'danger', onClick: async () => {
        if (!await confirmBox('Delete this notecard?', 'It will be removed from every scene it is linked to.', 'Delete', true)) return false;
        for (const s of linkedNodes(c)) { s.cardIds = s.cardIds.filter(id => id !== c.id); await saveNode(s); }
        await db.softDelete('cards', c); broadcast('cards', c.id);
        S.cards = S.cards.filter(x => x !== c);
        deletedCard = true;
        renderAll();
      } },
      { label: 'Done', cls: 'primary', onClick: commit },
    ],
    onClose: () => { if (!deletedCard) commit(); },
  });
  let deletedCard = false;
  if (isNew) setTimeout(() => title.focus(), 30);
}
function pickNodeDialog(onPick) {
  const q = h('input', { placeholder: 'Search scenes…', style: { width: '100%' } });
  const list = h('div', { class: 'pick-list' });
  let m;
  const rows = [];
  const walk = (pid, d) => { for (const n of childrenOf(pid)) { rows.push([n, d]); walk(n.id, d + 1); } };
  walk(null, 0);
  const draw = () => {
    const s = q.value.toLowerCase();
    list.replaceChildren(...rows.filter(([n]) => !s || n.title.toLowerCase().includes(s)).map(([n, d]) => h('button', { class: 'pick-row', style: { paddingLeft: (8 + (s ? 0 : d) * 16) + 'px' }, onclick: async () => { m.close(); await onPick(n); } }, icon(n.type === 'folder' ? 'folder' : 'file', 15), n.title)));
  };
  q.addEventListener('input', draw); draw();
  m = modal({ title: 'Link to…', body: h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } }, q, list) });
  setTimeout(() => q.focus(), 30);
}

// ---------------------------------------------------------------- color view
function renderCardView(key) {
  const col = S.project.colors.find(c => c.key === key);
  const nameIn = h('input', { class: 'cv-name', value: col.name, title: 'Rename this color (e.g. Characters)', onchange: async () => { col.name = nameIn.value.trim() || col.name; await saveProject(); renderRail(); } });
  const q = h('input', { placeholder: 'Search these cards…', value: S.cardQ || '', style: { maxWidth: '260px', flex: '1' } });
  const grid = h('div', { class: 'cgrid' });
  const draw = () => {
    S.cardQ = q.value;
    const s = q.value.toLowerCase();
    const cards = S.cards.filter(c => c.color === key && (!s || (c.title + ' ' + textOf(c.body) + ' ' + (c.labels || []).join(' ')).toLowerCase().includes(s)))
      .sort((a, b) => (a.title || '').localeCompare(b.title || '', undefined, { numeric: true }));
    grid.replaceChildren(...cards.map(c => cardEl(c)));
    if (!cards.length) grid.append(h('div', { class: 'empty' }, s ? 'No matches.' : `No ${col.name.toLowerCase()} cards yet.`));
  };
  q.addEventListener('input', draw); draw();
  return h('div', { class: 'scroll' }, h('div', { class: 'cardview' },
    h('div', { class: 'cv-head' }, h('span', { class: 'swatch', style: { background: col.hex } }), nameIn, h('span', { class: 'grow' }), q,
      h('button', { class: 'btn primary', onclick: () => newCard(key) }, '+ New card')),
    grid));
}

// ---------------------------------------------------------------- timeline
const BOOK_HUES = ['#e8739f', '#5b9bd5', '#e0a03c', '#4fb39a', '#a77bd9', '#d9604c', '#3fb0c9', '#9bbd4a', '#c46fc4', '#7f8fa6'];
function timelineBooks() { return childrenOf(null).filter(n => n.type === 'folder'); }
function bookHue(book) { const i = timelineBooks().findIndex(b => b.id === book?.id); return i < 0 ? '#888' : BOOK_HUES[i % BOOK_HUES.length]; }
function tlHiddenKey() { return 'draftstar-tl-hidden-' + S.project.id; }
function tlHidden() { try { return new Set(JSON.parse(localStorage.getItem(tlHiddenKey()) || '[]')); } catch { return new Set(); } }

function renderTimeline() {
  const calx = S.project.calendar;
  const events = S.cards.filter(c => c.color === model.TIMELINE);
  const head = h('div', { class: 'cv-head' }, h('span', { class: 'swatch', style: { background: model.TIMELINE_HEX } }), h('h2', { style: { margin: 0 } }, 'Timeline'), h('span', { class: 'grow' }),
    h('button', { class: 'btn primary', onclick: () => newCard(model.TIMELINE) }, '+ New event'));
  const wrap = h('div', { class: 'cardview' }, head);

  // events that only have a written date (or none) keep the old list layout
  const loose = events.filter(c => c.day == null || !calx);
  const looseList = () => {
    const tl = h('div', { class: 'tl' });
    const dated = loose.filter(c => c.when).sort((a, b) => ((a.order ?? 1e9) - (b.order ?? 1e9)) || compareWhen(a.when, b.when));
    const undated = loose.filter(c => !c.when);
    for (const c of dated) tl.append(h('div', { class: 'tl-item' }, h('div', { class: 'tl-date' }, c.when), cardEl(c)));
    if (undated.length) { tl.append(h('div', { class: 'tl-nodate' }, 'No date yet')); for (const c of undated) tl.append(h('div', { class: 'tl-item' }, cardEl(c))); }
    return tl;
  };

  if (!calx) {
    wrap.append(h('div', { class: 'tl-hint' }, 'Give your scenes dates (the 📅 button on any scene) and they will show up here, grouped by day across all your books. ',
      h('button', { class: 'btn ghost', onclick: async () => { if (await calendarSetup()) renderMain(); } }, 'Set up story calendar')));
    if (!events.length) wrap.append(h('div', { class: 'empty' }, 'No timeline events yet.'));
    else wrap.append(looseList());
    return h('div', { class: 'scroll' }, wrap);
  }

  // gather dated scenes (own or carried-over date), in binder order
  const hidden = tlHidden();
  const books = timelineBooks();
  const byDay = new Map();
  const add = (day, item) => { if (!byDay.has(day)) byDay.set(day, { cards: [], scenes: [] }); byDay.get(day)[item.card ? 'cards' : 'scenes'].push(item); };
  const spans = [];
  for (const b of books) {
    let lo = null, hi = null, last = null, own = 0;
    const walk = (id) => { for (const c of childrenOf(id)) { if (c.type === 'scene') {
      if (c.day != null) { last = c.day; own++; }
      if (last == null) continue;
      lo = lo == null ? last : Math.min(lo, last); hi = hi == null ? last : Math.max(hi, last);
      if (!hidden.has(b.id)) add(last, { scene: c, book: b, inherited: c.day == null, time: c.day != null ? c.time : '' });
    } else walk(c.id); } };
    walk(b.id);
    if (lo != null) spans.push({ book: b, lo, hi, own });
  }
  for (const c of events) if (c.day != null) add(c.day, { card: c });

  // book chips + span bars
  if (spans.length) {
    const min = Math.min(...spans.map(x => x.lo)), max = Math.max(...spans.map(x => x.hi));
    const range = Math.max(1, max - min + 1);
    const short = d => cal.label(calx, d, { short: true });
    const toggle = (b) => { const hs = tlHidden(); hs.has(b.id) ? hs.delete(b.id) : hs.add(b.id); localStorage.setItem(tlHiddenKey(), JSON.stringify([...hs])); renderMain(); };
    wrap.append(h('div', { class: 'tl-spans' },
      h('div', { class: 'muted small', style: { marginBottom: '6px' } }, 'Books in this story’s time. Tap a book to hide or show its scenes.'),
      spans.map(sp => h('div', { class: 'tl-span' + (hidden.has(sp.book.id) ? ' off' : ''), onclick: () => toggle(sp.book), title: hidden.has(sp.book.id) ? 'Show this book' : 'Hide this book' },
        h('div', { class: 'tl-span-name' }, h('span', { class: 'bdot', style: { background: bookHue(sp.book) } }), sp.book.title),
        h('div', { class: 'tl-span-track' }, h('div', { class: 'tl-span-bar', style: { background: bookHue(sp.book), left: ((sp.lo - min) / range * 100) + '%', width: Math.max(1.5, (sp.hi - sp.lo + 1) / range * 100) + '%' } })),
        h('div', { class: 'tl-span-dates muted small' }, sp.lo === sp.hi ? short(sp.lo) : short(sp.lo) + ' – ' + short(sp.hi))))));
  }

  const days = [...byDay.keys()].sort((a, b) => a - b);
  const mode = S.tlMode || 'list';
  head.insertBefore(h('div', { class: 'seg' },
    h('button', { class: mode === 'list' ? 'on' : '', onclick: () => { S.tlMode = 'list'; renderMain(); } }, 'List'),
    h('button', { class: mode === 'calendar' ? 'on' : '', onclick: () => { S.tlMode = 'calendar'; renderMain(); } }, 'Calendar')), head.lastChild);
  if (mode === 'calendar') {
    if (S.tlMonthPid !== S.project.id) { S.tlMonth = null; S.tlMonthPid = S.project.id; }
    if (!S.tlMonth) { const p0 = cal.parts(calx, days.length ? days[0] : (calx.type === 'real' ? Math.floor(Date.now() / 86400000) : 0)); S.tlMonth = { year: p0.year, month: p0.month }; }
    const marks = (d) => {
      const g = byDay.get(d); if (!g) return null;
      return h('div', { class: 'cg-items' },
        g.cards.map(x => h('button', { class: 'cg-chip ev', title: x.card.title, onclick: () => cardDialog(x.card) }, x.card.title || 'Event')),
        g.scenes.map(it => h('button', { class: 'cg-chip' + (it.inherited ? ' inh' : ''), style: { '--bk': bookHue(it.book) }, title: it.book.title + ' › ' + it.scene.title, onclick: () => openNode(it.scene.id) }, it.scene.title)));
    };
    wrap.append(calGrid({ calx, year: S.tlMonth.year, month: S.tlMonth.month, marks, onNav: (y, m) => { S.tlMonth = { year: y, month: m }; renderMain(); } }));
    if (days.length) wrap.append(h('div', { class: 'cg-jump' }, h('span', { class: 'muted small' }, 'Jump to: '),
      [...new Set(days.map(d => { const p1 = cal.parts(calx, d); return p1.year + ':' + p1.month; }))].slice(0, 40).map(k => { const [y, m] = k.split(':').map(Number); return h('button', { class: 'chip' + (S.tlMonth.year === y && S.tlMonth.month === m ? ' on' : ''), onclick: () => { S.tlMonth = { year: y, month: m }; renderMain(); } }, cal.monthGrid(calx, y, m).title); })));
    if (loose.length) { wrap.append(h('h3', { class: 'tl-loose-h' }, 'Events without a story date')); wrap.append(looseList()); }
    return h('div', { class: 'scroll' }, wrap);
  }
  const tl = h('div', { class: 'tl' });
  if (!days.length) tl.append(h('div', { class: 'empty' }, 'Nothing dated yet. Tap the 📅 button on a scene to give it a date, or set a story date on a timeline card.'));
  for (const d of days) {
    const g = byDay.get(d);
    const groups = [];
    for (const it of g.scenes) { let gr = groups.find(x => x.book === it.book); if (!gr) groups.push(gr = { book: it.book, items: [] }); gr.items.push(it); }
    tl.append(h('div', { class: 'tl-item' },
      h('div', { class: 'tl-date' }, cal.label(calx, d)),
      g.cards.map(x => cardEl(x.card)),
      groups.map(gr => h('div', { class: 'tl-book', style: { '--bk': bookHue(gr.book) } },
        h('div', { class: 'tl-book-name' }, gr.book.title),
        h('div', { class: 'tl-scenes' }, gr.items.map(it => h('button', { class: 'chip tl-scene' + (it.inherited ? ' inh' : ''), title: (it.inherited ? 'Carries the date of the scene before it. ' : '') + pathOf(it.scene).join(' › '), onclick: () => openNode(it.scene.id) },
          (it.inherited ? '↳ ' : '') + it.scene.title + (it.time ? ' · ' + it.time : ''))))))));
  }
  wrap.append(tl);
  if (loose.length) { wrap.append(h('h3', { class: 'tl-loose-h' }, 'Events without a story date')); wrap.append(looseList()); }
  return h('div', { class: 'scroll' }, wrap);
}

// ---------------------------------------------------------------- search
function renderSearch() {
  const q = h('input', { class: 'search-in', placeholder: 'Search all scenes and notecards…', value: S.searchQ, style: { width: '100%', fontSize: '16px' } });
  const out = h('div', { style: { marginTop: '14px' } });
  const draw = debounce(() => {
    S.searchQ = q.value;
    const s = q.value.trim().toLowerCase();
    out.replaceChildren();
    if (s.length < 2) return;
    const snippet = (text) => {
      const i = text.toLowerCase().indexOf(s);
      if (i < 0) return escapeHtml(text.slice(0, 120));
      const a = Math.max(0, i - 60);
      return (a ? '…' : '') + escapeHtml(text.slice(a, i)) + '<mark>' + escapeHtml(text.slice(i, i + s.length)) + '</mark>' + escapeHtml(text.slice(i + s.length, i + s.length + 80)) + '…';
    };
    let count = 0;
    for (const n of S.nodes) {
      const t = n.type === 'scene' ? textOf(n.content) : '';
      if (n.title.toLowerCase().includes(s) || t.toLowerCase().includes(s)) {
        count++;
        out.append(h('div', { class: 'search-row', onclick: () => openNode(n.id) }, h('div', {}, h('b', {}, n.title), h('span', { class: 'muted small' }, '  ' + pathOf(n).slice(0, -1).join(' › '))), t ? h('div', { class: 'muted small', html: snippet(t) }) : null));
      }
    }
    for (const c of S.cards) {
      const t = textOf(c.body);
      if ((c.title || '').toLowerCase().includes(s) || t.toLowerCase().includes(s) || (c.labels || []).join(' ').toLowerCase().includes(s)) {
        count++;
        out.append(h('div', { class: 'search-row', style: { borderLeft: '5px solid ' + colorHex(c.color) }, onclick: () => cardDialog(c) }, h('div', {}, h('b', {}, c.title || '(untitled)'), h('span', { class: 'muted small' }, '  ' + colorName(c.color) + ' card')), t ? h('div', { class: 'muted small', html: snippet(t) }) : null));
      }
    }
    if (!count) out.append(h('div', { class: 'empty' }, 'Nothing found.'));
  }, 200);
  q.addEventListener('input', draw); draw();
  return h('div', { class: 'scroll' }, h('div', { class: 'cardview', style: { maxWidth: '820px' } }, q, out));
}

// ---------------------------------------------------------------- sync panel (part 2)
function openSyncPanel() {
  const st = sync.state;
  const body = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } });
  let m;
  (async () => {
    body.append(h('p', { style: { margin: 0 } }, 'Everything you type is saved on this device right away, even offline.'));
    body.append(h('p', { style: { margin: 0 } }, h('b', {}, st.message)));
    if (st.connected) {
      body.append(h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
        h('button', { class: 'btn primary', onclick: async () => { m.close(); await runSync(true); } }, 'Sync now'),
        h('button', { class: 'btn ghost', onclick: async () => { await sync.disconnect(); m.close(); toast('Google Drive disconnected. Your work stays on this device.'); } }, 'Disconnect Drive')));
    } else if (await sync.hasClientId()) {
      body.append(h('p', { class: 'muted small', style: { margin: 0 } }, 'DraftStar only gets access to the files it creates in a "DraftStar" folder in your Drive.'));
      body.append(h('button', { class: 'btn primary', onclick: async () => { m.close(); await runSync(true); } }, 'Connect Google Drive'));
    } else {
      body.append(h('p', { class: 'muted small', style: { margin: 0 } }, 'Google setup is not finished yet. Paste the Client ID from the setup steps here:'));
      const idIn = h('input', { placeholder: '…apps.googleusercontent.com', style: { width: '100%' } });
      body.append(idIn, h('button', { class: 'btn primary', onclick: async () => { if (!idIn.value.trim()) return; await sync.setClientId(idIn.value); m.close(); await runSync(true); } }, 'Save and connect'));
    }
    if (S.project) body.append(h('button', { class: 'btn ghost', onclick: () => backupProject(S.project.id) }, 'Download a backup of this project'));
  })();
  m = modal({ title: 'Saving & sync', body });
}
async function runSync(interactive = false) {
  flushEditor(); await saving;
  const r = await sync.syncNow({ interactive });
  if (interactive) toast(r.ok ? 'Synced with Google Drive' : 'Sync did not finish: ' + r.reason + '. Your work is safe on this device.', r.ok ? '' : 'warn', 6000);
  return r;
}
// Drive brought in changes: reload what's on screen without touching unsaved typing.
async function onSyncApplied({ changedIds, conflicts }) {
  conflicts.forEach(c => toast(c, 'warn', 10000));
  if (!S.project) { if (S.view === 'library') renderMain(); return; }
  const { project, nodes, cards } = await model.loadProject(S.project.id);
  if (!project || project.deleted) return showLibrary();
  const editingId = editing.node?.id;
  S.project = project; S.cards = cards;
  S.nodes = nodes.map(n => n.id === editingId && editing.dirty ? editing.node : n);
  rebuild();
  if (editingId && changedIds.includes(editingId) && !editing.dirty && S.view === 'node') {
    const fresh = nodeById(editingId);
    if (fresh) { editing.node = fresh; loadEditorContent(); }
    renderRail(); renderBinder(); renderNotes();
  } else if (S.view === 'node' && editingId) { renderRail(); renderBinder(); renderNotes(); }
  else renderAll();
}

// ---------------------------------------------------------------- backup / restore (DraftStar JSON)
async function backupProject(id) {
  flushEditor(); await saving;
  const { project, nodes, cards } = await model.loadProject(id);
  const data = { format: 'draftstar-backup', version: 1, savedAt: Date.now(), project, nodes, cards };
  download(safeName(project.title) + ' ' + todayKey() + '.draftstar', new Blob([JSON.stringify(data)], { type: 'application/json' }));
}
// ---- weekly folder backup (computer only)
let backupNagShown = false;
async function checkWeeklyBackup() {
  if (!backup.supported() || !(await backup.isDue())) return;
  flushEditor(); await saving;
  const perm = await backup.permission(false);
  if (perm === 'granted') return doFolderBackup(false);
  if (perm === 'prompt' && !backupNagShown) {
    backupNagShown = true;
    const t = h('div', { class: 'toast', style: { display: 'flex', gap: '10px', alignItems: 'center' } },
      h('span', {}, 'Your weekly backup is due.'),
      h('button', { class: 'btn primary', onclick: async () => { t.remove(); if (await backup.permission(true) === 'granted') doFolderBackup(true); else toast('Backup skipped: DraftStar wasn’t allowed to use the folder.', 'warn', 6000); } }, 'Back up now'),
      h('button', { class: 'btn ghost', onclick: () => t.remove() }, 'Later'));
    document.getElementById('toast-root').append(t);
  }
}
async function doFolderBackup(loud) {
  try {
    flushEditor(); await saving;
    const r = await backup.runBackup();
    toast(`Weekly backup saved: ${r.projects} project(s) in “${r.folder}”.`, '', loud ? 6000 : 4000);
  } catch (e) { console.error(e); toast('Weekly backup failed: ' + e.message, 'warn', 8000); }
}
function backupSettings() {
  const box = h('div', {}, h('label', {}, 'Weekly backup to a folder on this computer'));
  if (!backup.supported()) { box.append(h('div', { class: 'muted small' }, 'Works in Chrome or Edge on a computer. Your phone is covered by Google Drive sync.')); return box; }
  const info = h('div', { class: 'muted small', style: { marginBottom: '6px' } }, 'Loading…');
  const btns = h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } });
  box.append(info, btns);
  const draw = async () => {
    const st = await backup.status();
    info.textContent = st.handle ? `Folder: “${st.name}”. Last backup: ${st.last ? fmtDate(st.last) : 'not yet'}. Runs once a week when DraftStar is open, and keeps the last 8.` : 'Pick a folder (for example one inside your OneDrive folder) and DraftStar will save a copy of every project there once a week, plus a Word file of each book.';
    btns.replaceChildren(
      h('button', { class: 'btn', onclick: async () => { try { await backup.chooseFolder(); await doFolderBackup(true); draw(); } catch (e) { if (e.name !== 'AbortError') toast(e.message, 'warn'); } } }, st.handle ? 'Change folder' : 'Choose folder'),
      st.handle ? h('button', { class: 'btn', onclick: async () => { if (await backup.permission(true) === 'granted') { await doFolderBackup(true); draw(); } } }, 'Back up now') : null);
  };
  draw();
  return box;
}

async function restoreBackup(file) {
  const data = JSON.parse(await file.text());
  if (data.format !== 'draftstar-backup') throw new Error('Not a DraftStar backup file.');
  // always restore as a separate copy so nothing existing is overwritten
  const map = new Map();
  const nid = (old) => { if (!old) return old; if (!map.has(old)) map.set(old, db.uid()); return map.get(old); };
  const now = Date.now();
  const p = { ...data.project, id: nid(data.project.id), title: data.project.title + ' (restored ' + fmtDate(now) + ')', rev: 1, dirty: true, updatedAt: now };
  await db.putRaw('projects', p);
  await db.putManyRaw('cards', data.cards.map(c => ({ ...c, id: nid(c.id), projectId: p.id, rev: 1, dirty: true })));
  await db.putManyRaw('nodes', data.nodes.map(n => ({ ...n, id: nid(n.id), parentId: nid(n.parentId), projectId: p.id, cardIds: (n.cardIds || []).map(nid), rev: 1, dirty: true })));
  return p;
}

// ---------------------------------------------------------------- settings
function openSettings() {
  const theme = document.documentElement.dataset.theme;
  const parts = [];
  parts.push(h('div', {}, h('label', {}, 'Look'),
    h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
      h('button', { class: 'btn', onclick: () => { toggleTheme(); m.close(); openSettings(); } }, theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'),
      h('button', { class: 'btn', onclick: () => screenSize(-1) }, 'A− text'),
      h('button', { class: 'btn', onclick: () => screenSize(+1) }, 'A+ text'))));
  if (S.project) {
    const p = S.project;
    const tIn = h('input', { value: p.title, style: { width: '100%' } });
    const gIn = h('input', { type: 'number', min: '0', step: '1000', value: p.goal || '', placeholder: 'e.g. 90000', style: { width: '100%' } });
    parts.push(h('div', {}, h('label', {}, 'Project name'), tIn));
    parts.push(h('div', {}, h('label', {}, 'Word goal for the progress bar (optional)'), gIn));
    const colorInputs = p.colors.map(c => h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
      h('span', { style: { width: '18px', height: '18px', borderRadius: '50%', background: c.hex, flex: 'none' } }),
      h('input', { value: c.name, 'data-key': c.key, style: { flex: 1, minWidth: 0 } }),
      h('input', { value: c.code || '', 'data-code': c.key, maxlength: '4', placeholder: 'CODE', title: 'Up to 4 letters shown on the color button', style: { width: '74px', textTransform: 'uppercase' } })));
    parts.push(h('div', {}, h('label', {}, 'What each color means, and an optional short code for its button (e.g. Characters → CHAR)'), h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } }, colorInputs)));
    parts.push(h('div', {}, h('label', {}, 'Story calendar'), h('button', { class: 'btn', onclick: () => { m.close(); calendarSetup(); } }, p.calendar ? (p.calendar.type === 'real' ? 'Real-world calendar · change' : 'Fantasy calendar · edit') : 'Set up a calendar')));
    parts.push(h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
      h('button', { class: 'btn', onclick: () => { m.close(); const fi = h('input', { type: 'file', multiple: true, onchange: () => doImport(fi.files) }); fi.click(); } }, 'Import Word book (.docx)'),
      h('button', { class: 'btn', onclick: () => { m.close(); claudeDialog(null); } }, '✨ Code In a plan from Claude'),
      h('button', { class: 'btn', onclick: () => backupProject(p.id) }, 'Download backup'),
      h('button', { class: 'btn', onclick: () => { m.close(); trashDialog(); } }, 'Recently deleted'),
      h('button', { class: 'btn danger', onclick: async () => { m.close(); await deleteProject(); } }, 'Delete project')));
    var save = async () => {
      p.title = tIn.value.trim() || p.title;
      p.goal = parseInt(gIn.value, 10) || 0;
      colorInputs.forEach(row => {
        const inp = row.querySelector('input[data-key]'), code = row.querySelector('input[data-code]');
        const c = p.colors.find(x => x.key === inp.dataset.key);
        if (c) { c.name = inp.value.trim() || c.name; c.code = code.value.trim().toUpperCase().slice(0, 4); }
      });
      await saveProject();
      renderAll();
    };
  }
  parts.push(backupSettings());
  parts.push(h('p', { class: 'muted small' }, 'DraftStar · your writing is stored on this device first.'));
  const m = modal({ title: 'Settings', body: h('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px' } }, parts), buttons: [{ label: 'Done', cls: 'primary', onClick: () => save && save() }] });
}
async function deleteProject() {
  const p = S.project;
  const name = await promptBox(`Type the project name to delete it: ${p.title}`, '', 'Delete');
  if (name !== p.title) { if (name != null) toast('Name did not match. Nothing deleted.'); return; }
  await backupProject(p.id);
  await db.softDelete('projects', p);
  toast('Project deleted. A backup file was downloaded first, just in case.', '', 6000);
  showLibrary();
}
function trashDialog() {
  const list = h('div', { class: 'pick-list' });
  let m;
  const items = S.deleted.slice().sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
  if (!items.length) list.append(h('div', { class: 'muted' }, 'Nothing deleted.'));
  for (const n of items) {
    list.append(h('div', { class: 'snap-row' }, icon(n.type === 'folder' ? 'folder' : 'file', 16),
      h('div', { class: 'grow' }, h('div', {}, n.title), h('div', { class: 'muted small' }, `deleted ${fmtDate(n.deletedAt)}${n.words ? ' · ' + n.words.toLocaleString() + ' words' : ''}`)),
      h('button', { class: 'btn', onclick: async () => {
        n.deleted = false; delete n.deletedAt;
        if (n.parentId && !nodeById(n.parentId) && !S.deleted.some(d => d.id === n.parentId && !d.deleted)) n.parentId = n.type === 'folder' ? null : (S.nodes.find(x => x.type === 'folder')?.id || null);
        await saveNode(n);
        S.deleted = S.deleted.filter(x => x !== n); S.nodes.push(n); rebuild();
        m.close(); renderAll(); toast('Restored “' + n.title + '”');
      } }, 'Restore')));
  }
  m = modal({ title: 'Recently deleted', body: list });
}

boot().catch(e => { console.error(e); document.body.append(h('pre', { style: { color: 'red', padding: '20px' } }, 'DraftStar failed to start: ' + e.message)); });

// expose for testing
window.__draftstar = { S, db, model };
