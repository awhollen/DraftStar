// Unicorn Sprint: a write-or-get-caught game that runs above the scene you're writing.
// Keep typing and the unicorn gallops ahead of the storm. Stop for too long and the storm catches up.
// Your words go straight into the scene (the game never touches the text).
import { h, countWords } from './util.js';
import { modal } from './ui.js';

const LS = 'draftstar-sprint';
const prefs = () => { try { return { mode: 'minutes', minutes: 15, words: 500, level: 'normal', sound: true, ...JSON.parse(localStorage.getItem(LS) || '{}') }; } catch { return { mode: 'minutes', minutes: 15, words: 500, level: 'normal', sound: true }; } };
const LEVELS = { gentle: { grace: 8, catchIn: 12, label: 'Gentle' }, normal: { grace: 5, catchIn: 8, label: 'Steady' }, fierce: { grace: 3, catchIn: 5, label: 'Fierce' } };

let G = null; // the running sprint

export const active = () => !!G;
export const nodeId = () => G?.nodeId;

// ---------------------------------------------------------------- setup dialog
export function setup({ slot, editor, nodeId, onEnd }) {
  if (G) return;
  const p = prefs();
  const radio = (name, val, txt, cur) => h('label', { class: 'sp-opt' }, h('input', { type: 'radio', name, value: val, checked: cur === val }), txt);
  const minIn = h('input', { type: 'number', min: '1', value: p.minutes, style: { width: '70px' } });
  const wIn = h('input', { type: 'number', min: '10', step: '50', value: p.words, style: { width: '90px' } });
  const snd = h('input', { type: 'checkbox', checked: p.sound });
  const body = h('div', { class: 'sp-setup' },
    h('p', { class: 'muted small', style: { margin: 0 } }, 'Keep typing to keep your unicorn ahead of the storm. Pause too long and it catches you. Everything you type goes right into this scene.'),
    h('div', {}, h('label', {}, 'Goal'),
      h('div', { class: 'sp-row' }, radio('spmode', 'minutes', '', p.mode), minIn, h('span', {}, 'minutes')),
      h('div', { class: 'sp-row' }, radio('spmode', 'words', '', p.mode), wIn, h('span', {}, 'words')),
      h('div', { class: 'sp-row' }, radio('spmode', 'endless', 'Endless: run until the storm gets you', p.mode))),
    h('div', {}, h('label', {}, 'How patient is the storm?'),
      h('div', { class: 'sp-row' }, ...Object.entries(LEVELS).map(([k, v]) => radio('splevel', k, `${v.label} (${v.grace}s)`, p.level)))),
    h('label', { class: 'sp-opt', style: { color: 'var(--fg)' } }, snd, 'Sounds'));
  modal({
    title: '🦄 Unicorn Sprint',
    body,
    buttons: [{ label: 'Cancel', cls: 'ghost' }, { label: 'Start running', cls: 'primary', onClick: () => {
      const q = (n) => body.querySelector(`input[name="${n}"]:checked`)?.value;
      const np = { mode: q('spmode') || 'minutes', minutes: Math.max(1, parseInt(minIn.value, 10) || 15), words: Math.max(10, parseInt(wIn.value, 10) || 500), level: q('splevel') || 'normal', sound: snd.checked };
      localStorage.setItem(LS, JSON.stringify(np));
      setTimeout(() => start({ slot, editor, nodeId, onEnd, opts: np }), 50);
    } }],
  });
}

// ---------------------------------------------------------------- game
function start({ slot, editor, nodeId, onEnd, opts }) {
  const canvas = h('canvas', { class: 'sp-canvas' });
  const hud = h('div', { class: 'sp-hud' });
  const stopBtn = h('button', { class: 'sp-stop', title: 'End sprint', onclick: () => finish('stopped') }, '■ End');
  const wrap = h('div', { class: 'sprint' }, canvas, hud, stopBtn);
  const lvl = LEVELS[opts.level] || LEVELS.normal;
  G = {
    nodeId, onEnd, opts, lvl, wrap, canvas, hud, editor: null,
    startWords: countWords(editor.innerHTML), words: 0, startAt: performance.now(), elapsed: 0,
    lastType: performance.now(), lastLen: editor.textContent.length,
    gap: 0.75, speed: 0, t: 0, scroll: 0, caught: 0, goalHit: false, warnBeep: 0, milestones: 0,
    particles: [], stars: Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random() * 0.62, s: Math.random() * 1.6 + 0.4, tw: Math.random() * 6 })),
    raf: 0, last: performance.now(), paused: false, over: null, samples: [[0, 0]], best: 0,
  };
  attach(slot, editor);
  G.ro = new ResizeObserver(size); G.ro.observe(wrap);
  size();
  G.raf = requestAnimationFrame(loop);
  document.addEventListener('visibilitychange', onVis);
  editor.focus();
  sound('start');
}

// Re-mount after the app redraws the scene (same element, new editor).
export function attach(slot, editor) {
  if (!G) return;
  slot.replaceChildren(G.wrap);
  if (G.editor !== editor) {
    if (G.editor) G.editor.removeEventListener('input', onType);
    G.editor = editor; G.lastLen = editor.textContent.length;
    editor.addEventListener('input', onType);
  }
}

function onVis() { if (!G) return; if (document.hidden) G.paused = true; else { G.paused = false; G.last = performance.now(); G.lastType = performance.now(); } }

function onType() {
  if (!G || G.over) return;
  const len = G.editor.textContent.length;
  const added = len - G.lastLen; G.lastLen = len;
  if (added <= 0) return; // deleting doesn't move you forward (but doesn't count as stopping either)
  const now = performance.now();
  G.lastType = now;
  G.gap = Math.min(1, G.gap + Math.min(added, 8) * 0.012);
  G.speed = Math.min(1, G.speed + 0.08);
  G.words = Math.max(0, countWords(G.editor.innerHTML) - G.startWords);
  if (Math.floor(G.words / 100) > G.milestones) { G.milestones = Math.floor(G.words / 100); burst(30); sound('sparkle'); }
  if (Math.random() < 0.5) G.particles.push(spark());
}

function size() {
  if (!G) return;
  const r = G.wrap.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  G.w = Math.max(200, r.width); G.h = Math.max(80, r.height);
  G.canvas.width = G.w * dpr; G.canvas.height = G.h * dpr;
  G.ctx = G.canvas.getContext('2d'); G.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function loop(now) {
  if (!G) return;
  const dt = Math.min(0.1, (now - G.last) / 1000); G.last = now;
  if (!G.paused && !G.over) step(dt, now);
  draw(now);
  G.raf = requestAnimationFrame(loop);
}

function step(dt, now) {
  G.elapsed += dt; G.t += dt;
  const idle = (now - G.lastType) / 1000;
  // the storm creeps slowly even while you type, and races in once you stop past the grace time
  const pull = idle > G.lvl.grace ? 0.8 / G.lvl.catchIn : 0.01;
  G.gap = Math.max(0, G.gap - pull * dt);
  G.speed = Math.max(0, G.speed - dt * (idle > 1.5 ? 0.6 : 0.15));
  G.scroll += dt * (40 + G.speed * 260);
  G.danger = idle > G.lvl.grace || G.gap < 0.3;
  // words-per-minute: "now" is the pace over the last minute (or since start), "avg" is the whole sprint
  const last = G.samples[G.samples.length - 1];
  if (G.elapsed - last[0] >= 1) { G.samples.push([G.elapsed, G.words]); while (G.samples.length > 2 && G.elapsed - G.samples[1][0] >= 60) G.samples.shift(); }
  const s0 = G.samples[0], span = G.elapsed - s0[0];
  G.wpm = span >= 5 ? Math.round((G.words - s0[1]) / span * 60) : 0;
  if (G.elapsed >= 30) G.best = Math.max(G.best, G.wpm);
  if (G.danger && G.opts.sound && now - G.warnBeep > 1200) { G.warnBeep = now; sound('warn'); }
  for (const p of G.particles) { p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 30 * dt; p.life -= dt; }
  G.particles = G.particles.filter(p => p.life > 0);
  // goal?
  if (!G.goalHit && ((G.opts.mode === 'minutes' && G.elapsed >= G.opts.minutes * 60) || (G.opts.mode === 'words' && G.words >= G.opts.words))) {
    G.goalHit = true; burst(120); sound('win'); G.over = 'goal'; showOverlay();
    return;
  }
  if (G.gap <= 0) { G.caught++; sound('caught'); G.over = 'caught'; showOverlay(); }
  hudText();
}

function hudText() {
  const t = Math.floor(G.elapsed);
  const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  let goal = '';
  if (G.opts.mode === 'minutes') goal = `${clock(Math.max(0, G.opts.minutes * 60 - t))} left`;
  else if (G.opts.mode === 'words') goal = `${Math.max(0, G.opts.words - G.words).toLocaleString()} to go`;
  else goal = clock(t);
  const pct = G.opts.mode === 'minutes' ? G.elapsed / (G.opts.minutes * 60) : G.opts.mode === 'words' ? G.words / G.opts.words : 0;
  const avg = G.elapsed >= 10 ? Math.round(G.words / G.elapsed * 60) : 0;
  G.hud.innerHTML = `<b>${G.words.toLocaleString()}</b> words · ${goal} · <b>${G.wpm || 0}</b> wpm${avg ? ` <span class="sp-dim">(avg ${avg})</span>` : ''}${G.opts.mode !== 'endless' ? `<span class="sp-bar"><i style="width:${Math.min(100, pct * 100)}%"></i></span>` : ''}`;
}

function showOverlay() {
  hudText();
  const ov = h('div', { class: 'sp-over' });
  const close = () => ov.remove();
  if (G.over === 'goal') {
    ov.append(h('div', { class: 'sp-big' }, '🌈 You made it!'),
      h('div', {}, `${G.words.toLocaleString()} words in ${G.elapsed < 90 ? Math.round(G.elapsed) + ' seconds' : Math.round(G.elapsed / 60) + ' minutes'} · ${Math.round(G.words / Math.max(G.elapsed, 1) * 60)} wpm average${G.best ? `, best ${G.best}` : ''}. They’re already saved in your scene.`),
      h('div', { class: 'sp-btns' },
        h('button', { class: 'btn primary', onclick: () => finish('goal') }, 'Done'),
        h('button', { class: 'btn ghost', onclick: () => { close(); G.opts = { ...G.opts, mode: 'endless' }; resume(0.7); } }, 'Keep running')));
  } else {
    ov.append(h('div', { class: 'sp-big' }, '⛈️ The storm caught you!'),
      h('div', {}, `${G.words.toLocaleString()} words so far. Your words are safe in the scene.`),
      h('div', { class: 'sp-btns' },
        h('button', { class: 'btn primary', onclick: () => { close(); resume(0.6); } }, 'Get back up and run'),
        h('button', { class: 'btn ghost', onclick: () => finish('caught') }, 'End sprint')));
  }
  G.wrap.append(ov);
}
function resume(gap) { G.over = null; G.gap = gap; G.lastType = performance.now(); G.last = performance.now(); G.editor?.focus(); }

export function finish(why = 'stopped') {
  if (!G) return;
  const g = G; G = null;
  cancelAnimationFrame(g.raf); g.ro?.disconnect();
  g.editor?.removeEventListener('input', onType);
  document.removeEventListener('visibilitychange', onVis);
  g.wrap.remove();
  g.onEnd?.({ words: g.words, minutes: g.elapsed / 60, caught: g.caught, why });
}

// ---------------------------------------------------------------- drawing
const isLight = () => document.documentElement.dataset.theme === 'light' || document.body.classList.contains('light');
function spark(x, y) {
  const ux = G.w * (0.25 + G.gap * 0.45);
  return { x: x ?? ux - 20, y: y ?? G.h * 0.62 + (Math.random() - 0.5) * 16, vx: -60 - Math.random() * 80, vy: -40 + Math.random() * 40, life: 0.8 + Math.random() * 0.6, hue: Math.random() * 360, r: 1.5 + Math.random() * 2 };
}
function burst(n) { for (let i = 0; i < n; i++) { const p = spark(G.w * (0.25 + G.gap * 0.45), G.h * 0.45); p.vx = (Math.random() - 0.5) * 300; p.vy = -Math.random() * 200; p.life = 1 + Math.random(); G.particles.push(p); } }

function draw(now) {
  const { ctx: c, w, h: H } = G; if (!c) return;
  const light = isLight();
  const ground = H * 0.78;
  // sky
  const sky = c.createLinearGradient(0, 0, 0, ground);
  if (light) { sky.addColorStop(0, '#cfe9ff'); sky.addColorStop(0.6, '#f6d3ec'); sky.addColorStop(1, '#ffe7c7'); }
  else { sky.addColorStop(0, '#0d0820'); sky.addColorStop(0.6, '#3a1257'); sky.addColorStop(1, '#a8306e'); }
  c.fillStyle = sky; c.fillRect(0, 0, w, H);
  // stars / sparkles
  for (const s of G.stars) {
    const x = ((s.x * w - G.scroll * 0.05) % w + w) % w;
    c.globalAlpha = light ? 0.35 : 0.5 + 0.5 * Math.sin(now / 500 + s.tw);
    c.fillStyle = light ? '#fff' : '#fff6ff'; c.fillRect(x, s.y * H, s.s, s.s);
  }
  c.globalAlpha = 1;
  // sun / moon
  c.fillStyle = light ? 'rgba(255,214,120,.85)' : 'rgba(255,170,220,.8)';
  c.beginPath(); c.arc(w * 0.82, H * 0.32, H * 0.16, 0, 7); c.fill();
  // mountains (two parallax layers)
  const hills = (speed, base, amp, col, seed) => {
    c.fillStyle = col; c.beginPath(); c.moveTo(0, ground);
    for (let x = 0; x <= w + 20; x += 20) { const X = x + G.scroll * speed; c.lineTo(x, base - amp * (0.5 + 0.5 * Math.sin(X / 90 + seed) * Math.cos(X / 37 + seed * 2))); }
    c.lineTo(w, ground); c.closePath(); c.fill();
  };
  hills(0.15, ground - 2, H * 0.3, light ? '#c9b6ee' : '#2a1550', 1);
  hills(0.35, ground, H * 0.18, light ? '#a6dfd6' : '#1b2a5e', 4);
  // ground with scrolling grid
  const gg = c.createLinearGradient(0, ground, 0, H);
  gg.addColorStop(0, light ? '#ffc4dd' : '#2b0f3d'); gg.addColorStop(1, light ? '#f3a6c8' : '#12061d');
  c.fillStyle = gg; c.fillRect(0, ground, w, H - ground);
  c.strokeStyle = light ? 'rgba(255,255,255,.7)' : 'rgba(255,90,200,.55)'; c.lineWidth = 1;
  for (let x = -((G.scroll) % 40); x < w; x += 40) { c.beginPath(); c.moveTo(x, ground); c.lineTo(x - 30, H); c.stroke(); }
  c.beginPath(); c.moveTo(0, ground + 0.5); c.lineTo(w, ground + 0.5); c.stroke();

  const ux = w * (0.25 + G.gap * 0.45);
  // rainbow trail
  const bands = ['#ff6b9a', '#ffb05c', '#ffe66b', '#7de38f', '#6bc6ff', '#b18cff'];
  const tailY = ground - H * 0.2;
  bands.forEach((col, i) => {
    c.strokeStyle = col; c.lineWidth = 3; c.globalAlpha = 0.85; c.beginPath();
    for (let x = 0; x <= ux - 18; x += 6) { const y = tailY + i * 3 + Math.sin((x + G.scroll) / 18) * (1 + G.speed * 3); x === 0 ? c.moveTo(x, y) : c.lineTo(x, y); }
    c.stroke();
  });
  c.globalAlpha = 1;
  // storm chaser
  drawStorm(c, w * 0.02 + (1 - G.gap) * w * 0.12, ground - H * 0.34, H, now);
  // unicorn
  drawUnicorn(c, ux, ground, H, now);
  // particles
  for (const p of G.particles) { c.globalAlpha = Math.max(0, Math.min(1, p.life)); c.fillStyle = `hsl(${p.hue},95%,72%)`; c.beginPath(); c.arc(p.x, p.y, p.r, 0, 7); c.fill(); }
  c.globalAlpha = 1;
  // danger flash
  if (G.danger && !G.over) {
    const a = 0.25 + 0.25 * Math.sin(now / 120);
    c.strokeStyle = `rgba(255,40,110,${a + 0.2})`; c.lineWidth = 8; c.strokeRect(4, 4, w - 8, H - 8);
    G.wrap.classList.add('danger');
  } else G.wrap.classList.remove('danger');
  if (G.paused) { c.fillStyle = 'rgba(0,0,0,.4)'; c.fillRect(0, 0, w, H); c.fillStyle = '#fff'; c.font = '600 16px system-ui'; c.fillText('Paused', w / 2 - 28, H / 2); }
}

function drawStorm(c, x, y, H, now) {
  const s = H / 120;
  c.save(); c.translate(x, y);
  c.fillStyle = '#3d3552';
  for (const [dx, dy, r] of [[0, 10, 22], [24, 0, 28], [52, 8, 22], [36, 20, 20], [12, 22, 18]]) { c.beginPath(); c.arc(dx * s, dy * s, r * s, 0, 7); c.fill(); }
  c.fillStyle = '#5b5276';
  for (const [dx, dy, r] of [[18, -6, 14], [40, -4, 12]]) { c.beginPath(); c.arc(dx * s, dy * s, r * s, 0, 7); c.fill(); }
  // eyes
  const glare = G.danger ? '#ff3b7a' : '#ffd84a';
  c.fillStyle = glare; c.beginPath(); c.ellipse(30 * s, 8 * s, 5 * s, 3 * s, -0.3, 0, 7); c.ellipse(46 * s, 8 * s, 5 * s, 3 * s, 0.3, 0, 7); c.fill();
  // lightning
  if (Math.sin(now / 90) > 0.6 || G.danger && Math.sin(now / 50) > 0.2) {
    c.strokeStyle = '#fff59a'; c.lineWidth = 2.5 * s; c.beginPath();
    c.moveTo(26 * s, 30 * s); c.lineTo(20 * s, 46 * s); c.lineTo(30 * s, 46 * s); c.lineTo(22 * s, 64 * s); c.stroke();
  }
  c.restore();
}

function drawUnicorn(c, x, ground, H, now) {
  const s = H / 175;
  const run = G.t * (6 + G.speed * 10);
  const bob = Math.sin(run * 2) * 3 * s * (0.4 + G.speed);
  c.save(); c.translate(x, ground - 40 * s + bob);
  const body = isLight() ? '#ffffff' : '#fbf4ff', shade = '#e3d6f5';
  // legs
  c.strokeStyle = shade; c.lineWidth = 5 * s; c.lineCap = 'round';
  const leg = (lx, ph) => { const a = Math.sin(run + ph) * 0.7; c.beginPath(); c.moveTo(lx * s, 10 * s); c.lineTo(lx * s + Math.sin(a) * 16 * s, 10 * s + Math.cos(a) * 30 * s); c.stroke(); };
  leg(-14, 0); leg(-8, Math.PI); leg(14, Math.PI / 2); leg(20, Math.PI * 1.5);
  // tail
  const tail = ['#ff6b9a', '#ffb05c', '#7de38f', '#6bc6ff', '#b18cff'];
  tail.forEach((col, i) => { c.strokeStyle = col; c.lineWidth = 3 * s; c.beginPath(); c.moveTo(-24 * s, -2 * s); c.quadraticCurveTo(-40 * s, (-4 + i * 4) * s + Math.sin(run + i) * 4 * s, -50 * s, (6 + i * 4) * s); c.stroke(); });
  // body
  c.fillStyle = body; c.strokeStyle = shade; c.lineWidth = 1.5 * s;
  c.beginPath(); c.ellipse(0, 0, 28 * s, 15 * s, 0, 0, 7); c.fill(); c.stroke();
  // neck + head
  c.beginPath(); c.moveTo(16 * s, -8 * s); c.lineTo(30 * s, -30 * s); c.lineTo(40 * s, -26 * s); c.lineTo(28 * s, 2 * s); c.closePath(); c.fill();
  c.beginPath(); c.ellipse(40 * s, -30 * s, 13 * s, 8 * s, 0.35, 0, 7); c.fill(); c.stroke();
  // horn
  const hg = c.createLinearGradient(36 * s, -38 * s, 50 * s, -60 * s); hg.addColorStop(0, '#ffd36b'); hg.addColorStop(1, '#ff9be0');
  c.fillStyle = hg; c.beginPath(); c.moveTo(36 * s, -37 * s); c.lineTo(52 * s, -62 * s); c.lineTo(42 * s, -35 * s); c.closePath(); c.fill();
  // mane
  tail.forEach((col, i) => { c.strokeStyle = col; c.lineWidth = 3 * s; c.beginPath(); c.moveTo((34 - i * 3) * s, (-36 + i * 6) * s); c.quadraticCurveTo((22 - i * 3) * s, (-30 + i * 6) * s + Math.sin(run + i) * 3 * s, (14 - i * 2) * s, (-20 + i * 6) * s); c.stroke(); });
  // eye
  c.fillStyle = '#2b1640'; c.beginPath(); c.arc(43 * s, -32 * s, 2 * s, 0, 7); c.fill();
  c.restore();
}

// ---------------------------------------------------------------- sound
let ac = null;
function sound(kind) {
  if (!G || !G.opts.sound) return;
  try {
    ac = ac || new (window.AudioContext || window.webkitAudioContext)();
    const notes = { start: [523, 659, 784], sparkle: [1047, 1319, 1568], warn: [330, 262], caught: [220, 165, 131], win: [523, 659, 784, 1047, 1319] }[kind] || [440];
    notes.forEach((f, i) => {
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = kind === 'warn' || kind === 'caught' ? 'sawtooth' : 'triangle'; o.frequency.value = f;
      const t = ac.currentTime + i * 0.09;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(kind === 'warn' ? 0.05 : 0.08, t + 0.02); g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
      o.connect(g).connect(ac.destination); o.start(t); o.stop(t + 0.3);
    });
  } catch { /* no audio, no problem */ }
}
