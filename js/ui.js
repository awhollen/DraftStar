// Small UI helpers: icons, modals, menus, toasts.
import { h } from './util.js';

const P = {
  menu: 'M3 6h18M3 12h18M3 18h18',
  home: 'M3 11l9-8 9 8v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5',
  notes: 'M4 4h12l4 4v12H4zM16 4v4h4M8 12h8M8 16h5',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 3',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M20 14.5A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.5z',
  gear: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  cloud: 'M7 18a5 5 0 0 1-.5-10A6 6 0 0 1 18 9a4.5 4.5 0 0 1-.5 9z',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v5M16 3v5',
  bolt: 'M13 2L4 14h7l-1 8 9-12h-7z',
  book: 'M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5zM5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3M9 7h6',
  folder: 'M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 8v4l3 2',
  x: 'M6 6l12 12M18 6L6 18',
  plus: 'M12 5v14M5 12h14',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  back: 'M15 6l-6 6 6 6',
  upload: 'M12 20V9M7 14l5-5 5 5M5 4h14',
  sidebar: 'M4 4h16v16H4zM15 4v16',
};
export function icon(name, size) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', name === 'more' ? '3' : '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  if (size) { svg.style.width = size + 'px'; svg.style.height = size + 'px'; }
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', P[name] || '');
  svg.append(p);
  return svg;
}

export function toast(msg, kind = '', ms = 3500) {
  const t = h('div', { class: 'toast ' + kind }, msg);
  document.getElementById('toast-root').append(t);
  setTimeout(() => t.remove(), ms);
}

let modalStack = [];
export function modal({ title, body, buttons = [], onClose, wide = false }) {
  const root = document.getElementById('modal-root');
  const close = (result) => {
    overlay.remove();
    modalStack = modalStack.filter(m => m !== api);
    document.removeEventListener('keydown', onKey);
    if (onClose) onClose(result);
  };
  const foot = buttons.length ? h('div', { class: 'mfoot' }, buttons.map(b => h('button', { class: 'btn ' + (b.cls || ''), onclick: async () => { const r = b.onClick ? await b.onClick() : undefined; if (r !== false) close(b.value); } }, b.label))) : null;
  const box = h('div', { class: 'modal', style: wide ? { width: 'min(760px, 100%)' } : null },
    h('div', { class: 'mhead' }, h('h3', {}, title || ''), h('button', { class: 'tbtn', title: 'Close', onclick: () => close() }, icon('x'))),
    h('div', { class: 'mbody' }, body),
    foot);
  const overlay = h('div', { class: 'overlay', onmousedown: (e) => { if (e.target === overlay) close(); } }, box);
  const onKey = (e) => { if (e.key === 'Escape' && modalStack[modalStack.length - 1] === api) close(); };
  document.addEventListener('keydown', onKey);
  root.append(overlay);
  const api = { close, box };
  modalStack.push(api);
  return api;
}
export function closeAllModals() { [...modalStack].forEach(m => m.close()); }

export function confirmBox(title, text, okLabel = 'OK', danger = false) {
  return new Promise(res => {
    let answered = false;
    modal({
      title, body: h('div', {}, text),
      buttons: [
        { label: 'Cancel', cls: 'ghost', onClick: () => { answered = true; res(false); } },
        { label: okLabel, cls: danger ? 'danger' : 'primary', onClick: () => { answered = true; res(true); } },
      ],
      onClose: () => { if (!answered) res(false); },
    });
  });
}
export function promptBox(title, value = '', okLabel = 'OK') {
  return new Promise(res => {
    const input = h('input', { value, style: { width: '100%' } });
    let done = false;
    const m = modal({
      title, body: input,
      buttons: [
        { label: 'Cancel', cls: 'ghost', onClick: () => { done = true; res(null); } },
        { label: okLabel, cls: 'primary', onClick: () => { done = true; res(input.value.trim()); } },
      ],
      onClose: () => { if (!done) res(null); },
    });
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { done = true; res(input.value.trim()); m.close(); } });
    setTimeout(() => { input.focus(); input.select(); }, 30);
  });
}

let openMenu = null;
export function menu(anchor, items) {
  closeMenu();
  const m = h('div', { class: 'menu' }, items.map(it => it === '-' ? h('hr') : h('button', { class: it.danger ? 'danger' : '', onclick: () => { closeMenu(); it.onClick(); } }, it.label)));
  document.body.append(m);
  const r = anchor.getBoundingClientRect();
  const mw = m.offsetWidth, mh = m.offsetHeight;
  let left = Math.min(r.left, innerWidth - mw - 8), top = r.bottom + 4;
  if (top + mh > innerHeight - 8) top = Math.max(8, r.top - mh - 4);
  m.style.left = Math.max(8, left) + 'px'; m.style.top = top + 'px';
  openMenu = m;
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  function outside(e) { if (!m.contains(e.target)) { closeMenu(); } }
  m._outside = outside;
}
export function closeMenu() {
  if (openMenu) { document.removeEventListener('pointerdown', openMenu._outside, true); openMenu.remove(); openMenu = null; }
}
