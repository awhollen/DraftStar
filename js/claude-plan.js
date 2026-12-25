// Work on a book with Claude (or any AI) by copy & paste instead of files.
// "Copy for Claude" turns a book (folders, scenes, linked notecards) into plain text with short ids.
// Claude edits that text and sends it back; "Paste" reads it and updates the book in place:
// matching ids are updated, items without ids are added. Nothing is ever deleted, and a scene's
// old text is saved to its history before it is replaced.
import * as db from './db.js';
import { countWords, escapeHtml } from './util.js';

export const START = '<<<DRAFTSTAR PLAN v1>>>', END = '<<<END PLAN>>>';
const short = id => String(id).replace(/-/g, '').slice(-6);

export const RULES = [
  'This is a DraftStar plan. Please keep this exact format when you send back an updated version:',
  '- Headings: "# BOOK:", then "## FOLDER:" for chapters/parts (one more # for each level of nesting), and "### SCENE:" inside a folder (always one # more than its folder).',
  '- Keep every {b:…} {f:…} {s:…} {c:…} tag exactly as it is, so DraftStar knows which item is which. New items get NO tag.',
  '- Text under a SCENE heading is that scene\'s text. Leave a scene\'s text out (heading only) to keep it unchanged.',
  '- Notecards go after "# CARDS" as "## CARD: Title", then a "Color:" line (a color name from the list below), an optional "Linked:" line naming the scenes it belongs to (their {s:…} tags or exact scene titles, separated by commas), then the card text.',
  '- Use *italic* and **bold** only. You can send back the whole plan or just the parts you changed or added. Nothing is ever deleted by DraftStar, so leaving something out is safe.',
  '- Put the plan between the two <<< >>> marker lines.',
];

// ---------------------------------------------------------------- HTML <-> text
export function htmlToText(html) {
  if (!html) return '';
  const d = document.createElement('div'); d.innerHTML = html;
  const walk = (n) => {
    if (n.nodeType === 3) return n.nodeValue.replace(/\s+/g, ' ');
    const inner = [...n.childNodes].map(walk).join('');
    switch (n.nodeName) {
      case 'STRONG': case 'B': return inner.trim() ? `**${inner}**` : inner;
      case 'EM': case 'I': return inner.trim() ? `*${inner}*` : inner;
      case 'BR': return '\n';
      case 'P': case 'DIV': case 'H1': case 'H2': case 'H3': case 'LI': return inner.trim() + '\n';
      default: return inner;
    }
  };
  return walk(d).replace(/\n{2,}/g, '\n').trim();
}
function inline(s) {
  s = escapeHtml(s);
  s = s.replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^\w*])\*([^*\s][^*]*?)\*(?![\w*])/g, '$1<em>$2</em>');
  return s;
}
export function textToHtml(t) {
  return String(t || '').replace(/\r/g, '').split('\n').map(l => l.trim()).filter(Boolean)
    .map(l => '<p>' + inline(l.replace(/^[-*•]\s+(?=\S)/, '• ')) + '</p>').join('');
}
const norm = t => String(t || '').replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------- export
export function exportBook({ book, nodes, cards, colors, colorName, includeText = true }) {
  const kids = (id) => nodes.filter(n => n.parentId === id && !n.deleted).sort((a, b) => a.order - b.order);
  const out = [START, ...RULES.map(r => '> ' + r), '> Colors: ' + colors.map(c => c.name).join(', ') + ', Timeline', ''];
  out.push(`# BOOK: ${book.title} {b:${short(book.id)}}`);
  const used = new Set();
  const walk = (parentId, level) => {
    for (const n of kids(parentId)) {
      (n.cardIds || []).forEach(id => used.add(id));
      if (n.type === 'folder') { out.push('', `${'#'.repeat(Math.min(6, level))} FOLDER: ${n.title} {f:${short(n.id)}}`); walk(n.id, level + 1); }
      else {
        out.push('', `${'#'.repeat(Math.min(6, level))} SCENE: ${n.title} {s:${short(n.id)}}`);
        if (includeText && n.content) out.push(htmlToText(n.content));
      }
    }
  };
  walk(book.id, 2);
  const linked = cards.filter(c => used.has(c.id) && !c.deleted);
  if (linked.length) {
    out.push('', '# CARDS');
    for (const c of linked) {
      const scenes = nodes.filter(n => (n.cardIds || []).includes(c.id) && !n.deleted);
      out.push('', `## CARD: ${c.title || '(untitled)'} {c:${short(c.id)}}`, `Color: ${colorName(c.color)}`);
      if (scenes.length) out.push('Linked: ' + scenes.map(s => `{${s.type === 'folder' ? 'f' : 's'}:${short(s.id)}}`).join(', '));
      const body = htmlToText(c.body); if (body) out.push(body);
    }
  }
  out.push('', END);
  return out.join('\n');
}

// ---------------------------------------------------------------- parse
const HEAD = /^(#{1,6})\s*(BOOK|FOLDER|SCENE|CARDS|CARD)\b:?\s*(.*?)\s*$/i;
const TAG = /\s*\{([bfsc]):([A-Za-z0-9]{3,12})\}\s*$/;
export function parsePlan(text) {
  let t = String(text || '').replace(/\r/g, '');
  const a = t.indexOf(START); if (a >= 0) t = t.slice(a + START.length);
  const b = t.indexOf(END); if (b >= 0) t = t.slice(0, b);
  const lines = t.split('\n');
  const items = []; let cur = null, inCards = false;
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (/^\s*>/.test(line) && !cur) continue; // rules block
    const m = HEAD.exec(line.trim().replace(/^\*\*(.*)\*\*$/, '$1'));
    if (m) {
      const kind = m[2].toUpperCase();
      if (kind === 'CARDS') { inCards = true; cur = null; continue; }
      let title = m[3].replace(/^\*\*|\*\*$/g, '').trim(); let tag = null;
      const tm = TAG.exec(title); if (tm) { tag = { t: tm[1], id: tm[2] }; title = title.replace(TAG, '').trim(); }
      cur = { kind: kind === 'CARD' ? 'card' : kind.toLowerCase(), level: m[1].length, title, tag, lines: [] };
      if (cur.kind !== 'card' && inCards) inCards = false;
      items.push(cur); continue;
    }
    if (cur) cur.lines.push(line);
  }
  for (const it of items) {
    if (it.kind === 'card') {
      const body = [];
      for (const l of it.lines) {
        const c = /^\s*(color|colour)\s*:\s*(.+)$/i.exec(l), k = /^\s*(linked|links|scenes)\s*:\s*(.+)$/i.exec(l);
        if (c && it.color == null) it.color = c[2].trim();
        else if (k && it.linked == null) it.linked = k[2].split(/\s*[,;]\s*/).map(s => s.trim()).filter(Boolean);
        else body.push(l);
      }
      it.text = body.join('\n').trim();
    } else it.text = it.lines.join('\n').trim();
    delete it.lines;
  }
  return items;
}

// ---------------------------------------------------------------- apply
// Works out the changes first (so they can be previewed), then applies them.
export async function planChanges({ projectId, items, defaultBookId = null, colors }) {
  const nodes = (await db.byIndex('nodes', 'projectId', projectId)).filter(n => !n.deleted);
  const cards = (await db.byIndex('cards', 'projectId', projectId)).filter(c => !c.deleted);
  const bySuffix = (list, tagId) => list.find(x => short(x.id) === tagId);
  const colorKey = (name) => {
    const s = String(name || '').trim().toLowerCase();
    if (s === 'timeline') return 'timeline';
    const hit = colors.find(c => c.name.toLowerCase() === s || (c.code || '').toLowerCase() === s || c.key === s)
      || colors.find(c => s && (c.name.toLowerCase().startsWith(s) || s.startsWith(c.name.toLowerCase())));
    return hit ? hit.key : null;
  };
  const ops = [], sum = { newFolders: 0, newScenes: 0, textUpdates: 0, renamed: 0, newCards: 0, cardUpdates: 0, links: 0, newBook: null };
  const created = new Map(); // parsed item -> node (existing or new placeholder)
  // book
  let bookItem = items.find(i => i.kind === 'book');
  let book = null;
  if (bookItem?.tag) book = bySuffix(nodes.filter(n => !n.parentId), bookItem.tag.id);
  if (!book && bookItem) book = nodes.find(n => !n.parentId && norm(n.title).toLowerCase() === norm(bookItem.title).toLowerCase());
  if (!book && !bookItem && defaultBookId) book = nodes.find(n => n.id === defaultBookId);
  if (!book) {
    const tops = nodes.filter(n => !n.parentId);
    book = { id: db.uid(), projectId, parentId: null, type: 'folder', title: bookItem?.title || 'Plan from Claude', order: tops.length ? Math.max(...tops.map(t => t.order)) + 1 : 0, cardIds: [], open: true, createdAt: Date.now(), _new: true };
    ops.push({ store: 'nodes', rec: book }); sum.newBook = book.title;
  }
  const working = [...nodes];
  const stack = [{ level: bookItem ? bookItem.level : 1, node: book }];
  const lastChildOrder = new Map(); // parentId -> order of the last item placed there from the plan
  const nextOrder = (parentId) => {
    const sibs = working.filter(n => n.parentId === parentId);
    const prev = lastChildOrder.get(parentId);
    if (prev == null) return sibs.length ? Math.max(...sibs.map(s => s.order)) + 1 : 0;
    const after = sibs.map(s => s.order).filter(o => o > prev).sort((a, b) => a - b)[0];
    return after == null ? prev + 1 : (prev + after) / 2;
  };
  for (const it of items) {
    if (it.kind !== 'folder' && it.kind !== 'scene') continue;
    while (stack.length > 1 && stack[stack.length - 1].level >= it.level) stack.pop();
    const parent = stack[stack.length - 1].node;
    if (parent.type !== 'folder') continue;
    let node = it.tag ? bySuffix(working.filter(n => n.type === it.kind), it.tag.id) : null;
    if (!node && !it.tag && it.title) {
      // no tag (e.g. pasted twice): reuse a same-named item in the same place instead of duplicating it
      const same = working.filter(n => n.parentId === parent.id && n.type === it.kind && norm(n.title).toLowerCase() === norm(it.title).toLowerCase());
      if (it.kind === 'scene') { if (same.length === 1) node = same[0]; }
      else if (same.length) {
        const idx = items.indexOf(it), kidTitles = [];
        for (let j = idx + 1; j < items.length && items[j].kind !== 'card' && items[j].level > it.level; j++) if (items[j].level === it.level + 1) kidTitles.push(norm(items[j].title).toLowerCase());
        if (!kidTitles.length) { if (same.length === 1) node = same[0]; }
        else node = same.find(f => { const have = new Set(working.filter(n => n.parentId === f.id).map(n => norm(n.title).toLowerCase())); return kidTitles.some(t => have.has(t)); }) || null;
      }
    }
    if (node) {
      const changes = {};
      if (it.title && norm(it.title) !== norm(node.title)) { changes.title = it.title; sum.renamed++; }
      if (it.kind === 'scene' && it.text) {
        const html = textToHtml(it.text);
        if (norm(htmlToText(html)) !== norm(htmlToText(node.content))) { changes.content = html; changes.words = countWords(html); sum.textUpdates++; }
      }
      if (Object.keys(changes).length) ops.push({ store: 'nodes', rec: node, changes, snapshot: 'content' in changes });
      lastChildOrder.set(node.parentId, node.order);
    } else {
      const html = it.kind === 'scene' ? textToHtml(it.text) : '';
      node = { id: db.uid(), projectId, parentId: parent.id, type: it.kind, title: it.title || (it.kind === 'scene' ? 'New scene' : 'New folder'), order: nextOrder(parent.id), cardIds: [], createdAt: Date.now(), open: false, _new: true };
      if (it.kind === 'scene') { node.content = html; node.words = countWords(html); sum.newScenes++; } else sum.newFolders++;
      working.push(node); ops.push({ store: 'nodes', rec: node });
      lastChildOrder.set(parent.id, node.order);
    }
    created.set(it, node);
    if (it.kind === 'folder') stack.push({ level: it.level, node });
  }
  // cards
  const inBook = (n) => { let x = n; while (x && x.parentId) x = working.find(y => y.id === x.parentId); return x && x.id === book.id; };
  const findScene = (ref) => {
    const tm = /\{?([sf]):([A-Za-z0-9]{3,12})\}?/.exec(ref);
    if (tm) return bySuffix(working, tm[2]);
    const t = norm(ref.replace(/^["“]|["”]$/g, '')).toLowerCase();
    return working.find(n => inBook(n) && norm(n.title).toLowerCase() === t) || working.find(n => norm(n.title).toLowerCase() === t);
  };
  const linkAdds = new Map(); // nodeId -> Set(cardId)
  for (const it of items) {
    if (it.kind !== 'card') continue;
    const key = it.color != null ? colorKey(it.color) : null;
    let card = it.tag ? bySuffix(cards, it.tag.id) : null;
    if (!card && it.title) card = cards.find(c => norm(c.title).toLowerCase() === norm(it.title).toLowerCase() && (!key || c.color === key));
    if (card) {
      const changes = {};
      if (it.title && norm(it.title) !== norm(card.title)) changes.title = it.title;
      if (it.text) { const html = textToHtml(it.text); if (norm(htmlToText(html)) !== norm(htmlToText(card.body))) changes.body = html; }
      if (key && key !== card.color) changes.color = key;
      if (Object.keys(changes).length) { ops.push({ store: 'cards', rec: card, changes }); sum.cardUpdates++; }
    } else {
      card = { id: db.uid(), projectId, title: it.title || '', body: textToHtml(it.text), color: key || colors[0].key, labels: [], when: '', createdAt: Date.now() };
      cards.push(card); ops.push({ store: 'cards', rec: card }); sum.newCards++;
    }
    for (const ref of it.linked || []) {
      const n = findScene(ref);
      if (!n || (n.cardIds || []).includes(card.id)) continue;
      if (!linkAdds.has(n.id)) linkAdds.set(n.id, { node: n, ids: new Set() });
      linkAdds.get(n.id).ids.add(card.id);
    }
  }
  for (const { node, ids } of linkAdds.values()) { sum.links += ids.size; ops.push({ store: 'nodes', rec: node, addCards: [...ids] }); }
  return { ops, sum, book };
}

export async function applyChanges(ops, save) {
  // merge multiple ops on the same record
  for (const op of ops) {
    const rec = op.rec;
    if (op.snapshot) await db.snapshot(rec, 'before Claude plan', true);
    if (op.changes) Object.assign(rec, op.changes);
    if (op.addCards) rec.cardIds = [...new Set([...(rec.cardIds || []), ...op.addCards])];
    delete rec._new;
    await save(op.store, rec);
  }
}
