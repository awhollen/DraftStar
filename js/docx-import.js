// Read a Word .docx into a DraftStar book: Heading 1 → chapter folder, Heading 2 → scene
// (titled with the heading, e.g. the POV character). Bold / italic / underline are kept.
import { uid } from './db.js';
import { cleanHtml, countWords, escapeHtml } from './util.js';
import { defaultColors } from './model.js';

const now = () => Date.now();
const base = () => ({ createdAt: now(), updatedAt: now(), rev: 1, dirty: true });
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

// --- minimal zip reader (central directory + deflate via DecompressionStream)
async function unzip(buf, wanted) {
  const v = new DataView(buf); const u8 = new Uint8Array(buf);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 66000); i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('That file is not a Word .docx file.');
  const count = v.getUint16(eocd + 10, true); let p = v.getUint32(eocd + 16, true);
  const out = {};
  for (let k = 0; k < count; k++) {
    const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true);
    const nlen = v.getUint16(p + 28, true), xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (!wanted.includes(name)) continue;
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const data = u8.subarray(start, start + csize);
    let bytes;
    if (method === 0) bytes = data;
    else if (method === 8) bytes = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    else throw new Error('This .docx uses a compression DraftStar can’t read.');
    out[name] = new TextDecoder().decode(bytes);
  }
  return out;
}

const on = (el, tag) => { const x = el && el.getElementsByTagNameNS(W, tag)[0]; if (!x) return false; const val = x.getAttributeNS(W, 'val'); return !(val === '0' || val === 'false' || val === 'none'); };

function headingLevels(stylesXml) {
  const map = {};
  if (!stylesXml) return map;
  const doc = new DOMParser().parseFromString(stylesXml, 'application/xml');
  for (const s of doc.getElementsByTagNameNS(W, 'style')) {
    const id = s.getAttributeNS(W, 'styleId');
    const name = (s.getElementsByTagNameNS(W, 'name')[0]?.getAttributeNS(W, 'val') || '').toLowerCase();
    let m = /^heading\s*(\d)$/.exec(name) || /^heading(\d)$/i.exec(id || '');
    if (m) map[id] = +m[1];
    else if (name === 'title') map[id] = 0;
    else { const ol = s.getElementsByTagNameNS(W, 'outlineLvl')[0]; if (ol) map[id] = +ol.getAttributeNS(W, 'val') + 1; }
  }
  return map;
}

function paraHtml(p) {
  let html = '', text = '';
  const runs = [];
  const walk = (el) => { for (const c of el.children) { if (c.namespaceURI !== W) continue; if (c.localName === 'r') runs.push(c); else if (['hyperlink', 'ins', 'smartTag', 'sdt', 'sdtContent', 'fldSimple'].includes(c.localName)) walk(c); } };
  walk(p);
  for (const r of runs) {
    const rPr = r.getElementsByTagNameNS(W, 'rPr')[0];
    let t = '';
    for (const c of r.children) {
      if (c.localName === 't') t += c.textContent;
      else if (c.localName === 'tab') t += ' ';
      else if (c.localName === 'br' && c.getAttributeNS(W, 'type') !== 'page') t += '\n';
      else if (c.localName === 'noBreakHyphen') t += '-';
    }
    if (!t) continue;
    text += t;
    let piece = escapeHtml(t).replace(/\n/g, '<br>');
    if (on(rPr, 'u')) piece = `<u>${piece}</u>`;
    if (on(rPr, 'i')) piece = `<em>${piece}</em>`;
    if (on(rPr, 'b')) piece = `<strong>${piece}</strong>`;
    html += piece;
  }
  html = html.replace(/<\/strong><strong>|<\/em><em>|<\/u><u>/g, '');
  return { html, text: text.trim() };
}

export async function buildDocx(file) {
  const files = await unzip(await file.arrayBuffer(), ['word/document.xml', 'word/styles.xml']);
  if (!files['word/document.xml']) throw new Error('That file is not a Word .docx file.');
  const levels = headingLevels(files['word/styles.xml']);
  const doc = new DOMParser().parseFromString(files['word/document.xml'], 'application/xml');
  const body = doc.getElementsByTagNameNS(W, 'body')[0];
  const projectId = uid();
  const bookTitle = file.name.replace(/\.docx$/i, '').replace(/[_]+/g, ' ').trim() || 'Imported book';
  const nodes = [];
  const bookId = uid();
  nodes.push({ ...base(), id: bookId, projectId, parentId: null, type: 'folder', title: bookTitle, order: 0, cardIds: [], open: true });
  let chapter = null, scene = null, chOrder = 0, scOrder = 0, topOrder = 0;
  const newScene = (title) => {
    const parent = chapter ? chapter.id : bookId;
    scene = { ...base(), id: uid(), projectId, parentId: parent, type: 'scene', title, order: chapter ? scOrder++ : topOrder++, content: '', words: 0, cardIds: [], parts: [] };
    nodes.push(scene);
  };
  const paras = [];
  const collect = (el) => { for (const c of el.children) { if (c.namespaceURI !== W) continue; if (c.localName === 'p') paras.push(c); else if (['sdt', 'sdtContent', 'tbl', 'tr', 'tc'].includes(c.localName)) collect(c); } };
  collect(body);
  for (const p of paras) {
    const pPr = p.getElementsByTagNameNS(W, 'pPr')[0];
    const sid = pPr?.getElementsByTagNameNS(W, 'pStyle')[0]?.getAttributeNS(W, 'val');
    let lvl = sid != null ? levels[sid] : undefined;
    const ol = pPr?.getElementsByTagNameNS(W, 'outlineLvl')[0];
    if (lvl == null && ol) lvl = +ol.getAttributeNS(W, 'val') + 1;
    const { html, text } = paraHtml(p);
    if (lvl === 1) {
      if (!text) continue;
      chapter = { ...base(), id: uid(), projectId, parentId: bookId, type: 'folder', title: text, order: topOrder++, cardIds: [], open: false };
      nodes.push(chapter); scene = null; scOrder = 0; chOrder++;
      continue;
    }
    if (lvl === 2) { if (!text) continue; newScene(text); continue; }
    if (lvl === 0 && !nodes.some(n => n.type === 'scene')) continue; // a Title line at the very top
    if (!text) continue;
    if (!scene) newScene(chapter ? chapter.title : 'Opening');
    scene.parts.push(lvl >= 3 ? `<p><strong>${html}</strong></p>` : `<p>${html}</p>`);
  }
  for (const n of nodes) if (n.type === 'scene') { n.content = cleanHtml(n.parts.join('')); n.words = countWords(n.content); delete n.parts; }
  const project = { ...base(), id: projectId, title: bookTitle, colors: defaultColors(), goal: 0, wordLog: {}, wordsAtDayStart: {}, importedFrom: { kind: 'docx', fileName: file.name, at: now() } };
  return { project, nodes, cards: [], source: 'Word', chapters: chOrder };
}
