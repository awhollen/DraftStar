// Import Wavemaker 4 (.wm4) and Wavemaker 3 (.wavemakerData) files.
// Importers first BUILD a project in memory ({project, nodes, cards}); saveBuilt() then stores it
// either as a new project or merged into an existing one. Nothing is ever overwritten:
// clashing book names get a "(Wavemaker 3)" / "(Wavemaker 4)" suffix.
import { uid, putManyRaw, putRaw, byIndex, get } from './db.js';
import { cleanHtml, countWords, escapeHtml } from './util.js';
import { defaultColors, TIMELINE } from './model.js';

const COLOR_KEYS = defaultColors().map(c => c.key);
const now = () => Date.now();
const base = () => ({ createdAt: now(), updatedAt: now(), rev: 1, dirty: true });

// Read a file and work out what it is. Returns {kind, items:[{title, words, build()}]}
export async function readImport(file) {
  if (/\.docx$/i.test(file.name)) {
    const { buildDocx } = await import('./docx-import.js');
    const b = await buildDocx(file);
    const scenes = b.nodes.filter(n => n.type === 'scene').length;
    return { kind: 'Word', book: true, items: [{ title: b.project.title, words: words(b), detail: `${b.chapters} chapters, ${scenes} scenes`, build: () => buildDocx(file) }] };
  }
  const text = await file.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('That file does not look like a Wavemaker file.'); }
  if (data?.formatName === 'dexie' && data.data?.databaseName === 'wavemakerv4') {
    const built = buildWm4(data, file.name);
    return { kind: 'Wavemaker 4', items: [{ title: built.project.title, words: words(built), build: () => buildWm4(data, file.name) }] };
  }
  if (data && Array.isArray(data.projects)) {
    return {
      kind: 'Wavemaker 3',
      items: data.projects.map(p => { const b = buildWm3(p); return { title: b.project.title, words: words(b), build: () => buildWm3(p) }; }),
    };
  }
  throw new Error('Unrecognised file. DraftStar can import Word (.docx), Wavemaker 4 (.wm4) and Wavemaker 3 (.wavemakerData) files.');
}
export const words = b => b.nodes.reduce((s, n) => s + (n.words || 0), 0);

// ------------------------------------------------------------------ Wavemaker 4
export function buildWm4(data, fileName = '') {
  const T = {};
  for (const tab of data.data.data || []) T[tab.tableName] = tab.rows || [];
  const settings = (T.Settings || [])[0] || {};
  const projectId = uid();
  const title = settings.ProjectName || fileName.replace(/\.wm4$/i, '') || 'Imported project';
  const filesById = new Map((T.Files || []).map(f => [f.uuid, f]));
  const cardIdMap = new Map();
  const cards = [];
  for (const c of T.Cards || []) {
    const id = uid();
    cardIdMap.set(c.uuid, id);
    const m = /card(\d+)/.exec(c.color || '');
    const colorIdx = m ? Math.max(0, Math.min(7, parseInt(m[1], 10) - 1)) : 0;
    cards.push({ ...base(), id, projectId, title: c.title || '', body: cleanHtml((c.description || '') + (c.content || '')), color: COLOR_KEYS[colorIdx], labels: c.labels || [], when: '' });
  }
  const nodes = [];
  const wordLog = {};
  const usedFiles = new Set();
  let bookOrder = 0;
  const sceneFrom = (f, parentId, order) => {
    const content = cleanHtml(f.content || '');
    return { ...base(), id: uid(), projectId, parentId, type: 'scene', title: f.title || 'Scene', order, content, words: countWords(content), cardIds: (f.notes || []).map(n => cardIdMap.get(n.uuid)).filter(Boolean), excludeFromExport: !!f.excludefromwordcount };
  };
  for (const w of T.Writer || []) {
    const bookId = uid();
    nodes.push({ ...base(), id: bookId, projectId, parentId: null, type: 'folder', title: w.title || 'Book', order: bookOrder++, cardIds: [], open: true });
    for (const [day, n] of Object.entries(w.log || {})) wordLog[day] = (wordLog[day] || 0) + (Number(n) || 0);
    const walk = (items, parentId) => {
      let order = 0;
      for (const it of items || []) {
        if (it.type === 'folder') {
          const id = uid();
          nodes.push({ ...base(), id, projectId, parentId, type: 'folder', title: it.title || 'Folder', order: order++, cardIds: [], open: false });
          walk(it.children, id);
        } else {
          const f = filesById.get(it.uuid);
          if (!f) continue;
          usedFiles.add(f.uuid);
          nodes.push(sceneFrom(f, parentId, order++));
        }
      }
    };
    walk(w.files, bookId);
  }
  const orphans = (T.Files || []).filter(f => !usedFiles.has(f.uuid) && (f.content || '').trim());
  if (orphans.length) {
    const fid = uid();
    nodes.push({ ...base(), id: fid, projectId, parentId: null, type: 'folder', title: 'Recovered scenes (not in a book)', order: bookOrder++, cardIds: [], open: false });
    orphans.forEach((f, i) => nodes.push(sceneFrom(f, fid, i)));
  }
  const project = { ...base(), id: projectId, title, colors: defaultColors(), goal: 0, wordLog, wordsAtDayStart: {}, importedFrom: { kind: 'wm4', fileName, at: now() } };
  return { project, nodes, cards, source: 'Wavemaker 4' };
}

// ------------------------------------------------------------------ Wavemaker 3
// WM3 scene text is markdown-style plain text: *italic*, _italic_, **bold**, \* escapes.
export function wm3TextToHtml(text) {
  if (!text) return '';
  const lines = String(text).replace(/\r/g, '').split(/\n/).map(l => l.trim()).filter(l => l.length);
  return lines.map(l => '<p>' + inlineMd(l) + '</p>').join('');
}
function inlineMd(s) {
  s = s.replace(/\\\*/g, '\u0001').replace(/\\_/g, '\u0002');
  s = escapeHtml(s);
  s = s.replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^_]+?)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^\w*])\*([^*\s][^*]*?)\*(?![\w*])/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^\w])_([^_\s][^_]*?)_(?!\w)/g, '$1<em>$2</em>');
  return s.replace(/\u0001/g, '*').replace(/\u0002/g, '_');
}
const decode = (t) => { const d = document.createElement('textarea'); d.innerHTML = t || ''; return d.value; };
const plainToHtml = t => t ? String(t).replace(/\r/g, '').split(/\n/).map(l => l.trim()).filter(Boolean).map(l => `<p>${escapeHtml(l)}</p>`).join('') : '';

export function buildWm3(p) {
  const D = p.data || {};
  const projectId = uid();
  const title = decode(p.title) || 'Imported project';
  const nodes = [], cards = [];
  const noteColor = (bg) => { const n = parseInt(bg, 10); return Number.isFinite(n) ? COLOR_KEYS[Math.max(0, Math.min(7, n))] : COLOR_KEYS[0]; };
  const notesToCards = (notes) => (notes || []).filter(n => (n.title || '').trim() || (n.content || '').trim()).map(n => {
    const c = { ...base(), id: uid(), projectId, title: decode(n.title), body: wm3TextToHtml(n.content), color: noteColor(n.backgroundColor), labels: n.completed ? ['done'] : [], when: '' };
    cards.push(c);
    return c.id;
  });

  const writer = D.writer || [];
  // Top level = books. An empty top-level item becomes an empty book; loose top-level scenes WITH text
  // are gathered into one book named after the project (scenes must live inside a book).
  const hasText = n => !!String((n.data || {}).content || '').trim();
  // empty top-level items are planned books only if this project is organised into books at all
  const bookStyle = writer.some(n => n.children && n.children.length);
  const isLoose = n => !(n.children && n.children.length) && (hasText(n) || !bookStyle);
  const looseWithText = writer.filter(isLoose);
  let looseBook = null;
  if (looseWithText.length) {
    looseBook = uid();
    nodes.push({ ...base(), id: looseBook, projectId, parentId: null, type: 'folder', title, order: -1, cardIds: [], open: true });
  }
  const walk = (items, parentId, depth, startOrder = 0) => {
    let order = startOrder;
    for (const n of items || []) {
      const data = n.data || {};
      const kids = n.children || [];
      const content = wm3TextToHtml(data.content);
      const cardIds = notesToCards(data.notes);
      if (kids.length || (depth === 0 && !isLoose(n))) {
        const id = uid();
        nodes.push({ ...base(), id, projectId, parentId, type: 'folder', title: decode(n.title) || 'Folder', order: order++, cardIds, open: depth === 0 });
        // folders can't hold text in DraftStar, so any text on this item becomes its first scene
        let first = 0;
        if (content) nodes.push({ ...base(), id: uid(), projectId, parentId: id, type: 'scene', title: (decode(n.title) || 'Text') + ' (text)', order: first++, content, words: countWords(content), cardIds: [] });
        walk(kids, id, depth + 1, first);
      } else {
        const pid = depth === 0 ? looseBook : parentId;
        nodes.push({ ...base(), id: uid(), projectId, parentId: pid, type: 'scene', title: decode(n.title) || 'Scene', order: order++, content, words: countWords(content), cardIds });
      }
    }
  };
  walk(writer, null, 0);

  // project cards
  for (const c of D.cards || []) {
    if (!(c.title || '').trim() && !(c.content || '').trim()) continue;
    cards.push({ ...base(), id: uid(), projectId, title: decode(c.title), body: wm3TextToHtml(c.content), color: COLOR_KEYS[6], labels: (c.tags || []).filter(Boolean), when: '' });
  }
  // timeline (keeps Wavemaker's order)
  (D.timeline || []).forEach((t, i) => {
    if (!(t.title || '').trim() && !(t.content || '').trim()) return;
    const content = String(t.content || '').trim();
    const short = content && content.length <= 80 && !content.includes('\n');
    cards.push({ ...base(), id: uid(), projectId, title: short ? content : (t.title || 'Event'), body: short ? '' : wm3TextToHtml(content), color: TIMELINE, labels: [], when: t.title || '', order: i });
  });
  // grid planner, snowflake and mind maps: kept as purple notecards so nothing is lost
  const grid = D.gridplanner || [];
  const headers = (grid[0] || []).map(h => (h && h.title) || '');
  grid.slice(1).forEach(row => (row || []).forEach((cell, ci) => {
    const items = Array.isArray(cell?.content) ? cell.content : (cell?.content ? [cell.content] : []);
    items.filter(x => String(x || '').trim()).forEach(x => {
      const lines = String(x).trim().split('\n');
      cards.push({ ...base(), id: uid(), projectId, title: lines[0], body: plainToHtml(lines.slice(1).join('\n')), color: COLOR_KEYS[7], labels: ['grid planner', headers[ci]].filter(Boolean), when: '' });
    });
  }));
  for (const s of D.snowflake || []) {
    const parts = [s, s.subcard1, s.subcard2, s.subcard3].filter(x => x && ((x.title || '').trim() || (x.content || '').trim()));
    if (!parts.length) continue;
    cards.push({ ...base(), id: uid(), projectId, title: s.title || 'Snowflake', body: parts.map(x => `<p><strong>${escapeHtml(x.title || '')}</strong></p>${wm3TextToHtml(x.content)}`).join(''), color: COLOR_KEYS[7], labels: ['snowflake'], when: '' });
  }
  for (const m of D.mindmaps || []) {
    const items = (m.items || []).map(i => i.content).filter(Boolean);
    if (!items.length) continue;
    cards.push({ ...base(), id: uid(), projectId, title: 'Mind map: ' + (m.title || ''), body: items.map(t => `<p>${escapeHtml(t)}</p>`).join(''), color: COLOR_KEYS[7], labels: ['mind map'], when: '' });
  }
  const project = { ...base(), id: projectId, title, colors: defaultColors(), goal: 0, wordLog: {}, wordsAtDayStart: {}, importedFrom: { kind: 'wm3', at: now() } };
  return { project, nodes, cards, source: 'Wavemaker 3' };
}

// ------------------------------------------------------------------ saving
// targetProjectId: null → new project; otherwise add the built books/cards into that project.
export async function saveBuilt(built, targetProjectId = null) {
  const { project, nodes, cards, source } = built;
  if (!targetProjectId) {
    await putRaw('projects', project);
    await putManyRaw('nodes', nodes);
    await putManyRaw('cards', cards);
    return { project, scenes: nodes.filter(n => n.type === 'scene').length, cards: cards.length, words: words(built) };
  }
  const existingNodes = (await byIndex('nodes', 'projectId', targetProjectId)).filter(n => !n.deleted);
  const topTitles = new Set(existingNodes.filter(n => !n.parentId).map(n => (n.title || '').trim().toLowerCase().replace(/\s+/g, '')));
  let maxOrder = Math.max(-1, ...existingNodes.filter(n => !n.parentId).map(n => n.order));
  const tops = nodes.filter(n => !n.parentId).sort((a, b) => a.order - b.order);
  for (const n of nodes) n.projectId = targetProjectId;
  for (const c of cards) c.projectId = targetProjectId;
  for (const t of tops) {
    if (topTitles.has((t.title || '').trim().toLowerCase().replace(/\s+/g, ''))) t.title = `${t.title} (${source})`;
    t.order = ++maxOrder;
  }
  await putManyRaw('nodes', nodes);
  await putManyRaw('cards', cards);
  const p = await get('projects', targetProjectId);
  if (p) { p.updatedAt = now(); p.rev = (p.rev || 0) + 1; p.dirty = true; await putRaw('projects', p); }
  return { project: p, scenes: nodes.filter(n => n.type === 'scene').length, cards: cards.length, words: words(built), merged: true };
}
