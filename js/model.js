// Project-level helpers: creating projects/nodes/cards, tree ordering, word counts.
import * as db from './db.js';
import { countWords, todayKey } from './util.js';

export const TIMELINE = 'timeline';
export function defaultColors() {
  return [
    { key: 'c1', name: 'Pink', hex: '#e86fa3' },
    { key: 'c2', name: 'Red', hex: '#e05a4f' },
    { key: 'c3', name: 'Orange', hex: '#ee9a3a' },
    { key: 'c4', name: 'Yellow', hex: '#e2c43b' },
    { key: 'c5', name: 'Green', hex: '#5bb36a' },
    { key: 'c6', name: 'Teal', hex: '#3fb3b0' },
    { key: 'c7', name: 'Blue', hex: '#4f86e0' },
    { key: 'c8', name: 'Purple', hex: '#9a6be0' },
  ];
}
export const TIMELINE_HEX = '#c9a227';

export async function createProject(title) {
  const id = db.uid();
  const p = { id, title: title || 'New project', createdAt: Date.now(), colors: defaultColors(), goal: 0, wordLog: {}, wordsAtDayStart: {} };
  await db.save('projects', p);
  const book = await createNode(id, null, 'folder', 'Book 1');
  const ch = await createNode(id, book.id, 'folder', 'Chapter 1');
  await createNode(id, ch.id, 'scene', 'Scene 1');
  return p;
}

export async function createNode(projectId, parentId, type, title, afterOrder = null) {
  const siblings = (await db.byIndex('nodes', 'projectId', projectId)).filter(n => !n.deleted && n.parentId === parentId);
  let order;
  if (afterOrder == null) order = siblings.length ? Math.max(...siblings.map(s => s.order)) + 1 : 0;
  else {
    const next = siblings.map(s => s.order).filter(o => o > afterOrder).sort((a, b) => a - b)[0];
    order = next == null ? afterOrder + 1 : (afterOrder + next) / 2;
  }
  const n = { id: db.uid(), projectId, parentId, type, title: title || (type === 'folder' ? 'New folder' : 'New scene'), order, cardIds: [], createdAt: Date.now(), open: true };
  if (type === 'scene') { n.content = ''; n.words = 0; }
  return db.save('nodes', n);
}

export async function createCard(projectId, color, extra = {}) {
  const c = { id: db.uid(), projectId, title: '', body: '', color, labels: [], when: '', createdAt: Date.now(), ...extra };
  return db.save('cards', c);
}

export async function loadProject(projectId) {
  const [project, nodes, cards] = await Promise.all([
    db.get('projects', projectId),
    db.byIndex('nodes', 'projectId', projectId),
    db.byIndex('cards', 'projectId', projectId),
  ]);
  return { project, nodes: nodes.filter(n => !n.deleted), cards: cards.filter(c => !c.deleted) };
}

export function childrenMap(nodes) {
  const m = new Map();
  for (const n of nodes) {
    const k = n.parentId || null;
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(n);
  }
  for (const list of m.values()) list.sort((a, b) => a.order - b.order);
  return m;
}

export function projectWords(nodes) {
  return nodes.reduce((s, n) => s + (n.type === 'scene' && !n.deleted ? (n.words || 0) : 0), 0);
}

// Record today's progress: words written today = total now - total at start of day (never negative in the log)
export async function recordProgress(project, nodes) {
  const total = projectWords(nodes);
  const key = todayKey();
  project.wordsAtDayStart = project.wordsAtDayStart || {};
  project.wordLog = project.wordLog || {};
  if (project.wordsAtDayStart[key] == null) {
    project.wordsAtDayStart[key] = total;
    // keep only the last ~10 start markers
    const keys = Object.keys(project.wordsAtDayStart).sort();
    keys.slice(0, -10).forEach(k => delete project.wordsAtDayStart[k]);
  }
  const today = Math.max(0, total - project.wordsAtDayStart[key]);
  if (project.wordLog[key] !== today) {
    project.wordLog[key] = today;
    await db.save('projects', project);
  }
  return { total, today };
}

export { countWords };
