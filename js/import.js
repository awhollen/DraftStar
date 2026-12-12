// Import Wavemaker 4 (.wm4) files. Wavemaker 3 import comes once we have a sample file.
import { uid, putManyRaw, putRaw } from './db.js';
import { cleanHtml, countWords } from './util.js';
import { defaultColors } from './model.js';

export async function importFile(file) {
  const text = await file.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('That file does not look like a Wavemaker file.'); }
  if (data && data.formatName === 'dexie' && data.data && data.data.databaseName === 'wavemakerv4') return importWm4(data, file.name);
  if (data && data.formatName === 'dexie') throw new Error('This looks like a Wavemaker 3 database. Wavemaker 3 import is coming soon. Please send this file to Claude so it can be added.');
  throw new Error('Unrecognised file. Right now DraftStar can import Wavemaker 4 (.wm4) files.');
}

function tables(data) {
  const t = {};
  for (const tab of data.data.data || []) t[tab.tableName] = tab.rows || [];
  return t;
}

export async function importWm4(data, fileName = '') {
  const T = tables(data);
  const settings = (T.Settings || [])[0] || {};
  const now = Date.now();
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
    cards.push({
      id, projectId, title: c.title || '', body: cleanHtml((c.description || '') + (c.content || '')),
      color: defaultColors()[colorIdx].key, labels: c.labels || [], when: '',
      createdAt: c.lastupdated || now, updatedAt: c.lastupdated || now, rev: 1, dirty: true,
    });
  }

  const nodes = [];
  const wordLog = {};
  const usedFiles = new Set();
  let bookOrder = 0;
  for (const w of T.Writer || []) {
    const bookId = uid();
    nodes.push({ id: bookId, projectId, parentId: null, type: 'folder', title: w.title || 'Book', order: bookOrder++, cardIds: [], open: true, createdAt: w.lastupdated || now, updatedAt: w.lastupdated || now, rev: 1, dirty: true });
    for (const [day, n] of Object.entries(w.log || {})) wordLog[day] = (wordLog[day] || 0) + (Number(n) || 0);
    const walk = (items, parentId) => {
      let order = 0;
      for (const it of items || []) {
        if (it.type === 'folder') {
          const id = uid();
          nodes.push({ id, projectId, parentId, type: 'folder', title: it.title || 'Folder', order: order++, cardIds: [], open: false, createdAt: now, updatedAt: now, rev: 1, dirty: true });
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
  // any scene files not referenced in a book tree: keep them, never drop words
  const orphans = (T.Files || []).filter(f => !usedFiles.has(f.uuid) && (f.content || '').trim());
  if (orphans.length) {
    const fid = uid();
    nodes.push({ id: fid, projectId, parentId: null, type: 'folder', title: 'Recovered scenes (not in a book)', order: bookOrder++, cardIds: [], open: false, createdAt: now, updatedAt: now, rev: 1, dirty: true });
    orphans.forEach((f, i) => nodes.push(sceneFrom(f, fid, i)));
  }

  function sceneFrom(f, parentId, order) {
    const content = cleanHtml(f.content || '');
    const cardIds = (f.notes || []).map(n => cardIdMap.get(n.uuid)).filter(Boolean);
    const id = uid();
    return { id, projectId, parentId, type: 'scene', title: f.title || 'Scene', order, content, words: countWords(content), cardIds, excludeFromExport: !!f.excludefromwordcount, createdAt: f.lastupdated || now, updatedAt: f.lastupdated || now, rev: 1, dirty: true };
  }

  const words = nodes.reduce((s, n) => s + (n.words || 0), 0);
  const project = {
    id: projectId, title, createdAt: now, updatedAt: now, rev: 1, dirty: true,
    colors: defaultColors(), goal: 0, wordLog, wordsAtDayStart: { [todayKey()]: words },
    importedFrom: { kind: 'wm4', fileName, at: now },
  };
  await putRaw('projects', project);
  await putManyRaw('nodes', nodes);
  await putManyRaw('cards', cards);
  return { project, scenes: nodes.filter(n => n.type === 'scene').length, cards: cards.length, words };
}

function todayKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
