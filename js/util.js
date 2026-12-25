export function $(sel, root = document) { return root.querySelector(sel); }
export function $$(sel, root = document) { return [...root.querySelectorAll(sel)]; }

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') { for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith('--')) el.style.setProperty(sk, sv); else el.style[sk] = sv; } }
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

export function textOf(html) {
  const d = document.createElement('div');
  d.innerHTML = html || '';
  // keep paragraph breaks as spaces so words don't merge
  d.querySelectorAll('p,div,br,li,h1,h2,h3').forEach(e => e.after(' '));
  return d.textContent || '';
}
export function countWords(html) {
  const t = textOf(html).trim();
  if (!t) return 0;
  return t.split(/\s+/).filter(w => /[\p{L}\p{N}]/u.test(w)).length;
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Clean HTML down to what the editor supports: paragraphs, bold, italic, underline, size spans, line breaks.
const KEEP = { P: 'p', DIV: 'p', H1: 'p', H2: 'p', H3: 'p', H4: 'p', LI: 'p', BLOCKQUOTE: 'p', B: 'strong', STRONG: 'strong', I: 'em', EM: 'em', U: 'u', BR: 'br', SPAN: 'span', FONT: 'span' };
export function cleanHtml(html) {
  const src = document.createElement('div');
  src.innerHTML = html || '';
  const out = document.createElement('div');
  function walk(node, parent) {
    for (const ch of [...node.childNodes]) {
      if (ch.nodeType === 3) { parent.append(ch.textContent); continue; }
      if (ch.nodeType !== 1) continue;
      const tag = KEEP[ch.tagName];
      if (!tag) { walk(ch, parent); continue; }
      let el = document.createElement(tag);
      if (tag === 'span') {
        const fs = ch.style && ch.style.fontSize;
        const cls = ch.classList && [...ch.classList].find(c => /^fs-/.test(c));
        if (cls) el.className = cls;
        else if (fs) el.style.fontSize = fs;
        else { walk(ch, parent); continue; }
        // inline styles from Word for bold/italic
      }
      if (tag !== 'span' && tag !== 'br' && ch.style) {
        // nothing
      }
      if (tag === 'p' && parent !== out) {
        // nested block: flatten into the top level
        walk(ch, parent); continue;
      }
      parent.append(el);
      if (tag !== 'br') walk(ch, el);
    }
  }
  walk(src, out);
  // wrap stray top-level inline content into paragraphs
  const final = document.createElement('div');
  let cur = null;
  for (const ch of [...out.childNodes]) {
    if (ch.nodeType === 1 && ch.tagName === 'P') { cur = null; final.append(ch); continue; }
    if (ch.nodeType === 3 && !ch.textContent.trim() && !cur) continue;
    if (!cur) { cur = document.createElement('p'); final.append(cur); }
    cur.append(ch);
  }
  return final.innerHTML;
}

export function fmtDate(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
export function todayKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function debounce(fn, ms) {
  let t;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  d.flush = (...a) => { clearTimeout(t); return fn(...a); };
  return d;
}

export function download(name, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}

export function safeName(s) { return (s || 'untitled').replace(/[\\/:*?"<>|]+/g, '').trim().slice(0, 80) || 'untitled'; }

// natural compare so "Day 2" < "Day 10", real dates sort as dates
export function compareWhen(a, b) {
  return String(a || '').localeCompare(String(b || ''), undefined, { numeric: true, sensitivity: 'base' });
}
