// Google Drive sync.
// Safety rules:
//  1. Pull before push, always. The phone never uploads before it has seen what's on Drive.
//  2. Each record (project, scene, folder, card) is compared on its own, using a "stamp"
//     (rev:updatedAt:device) remembered from the last time both sides agreed (baseStamp).
//  3. If only one side changed, that side wins. If BOTH changed, nothing is thrown away:
//     scenes and cards get a "conflict copy", folders/projects are merged.
//  4. A deleted item that was edited elsewhere comes back (edits beat deletes).
//  5. Before uploading, the Drive file version is re-checked; if another device wrote
//     in the meantime, the whole sync starts over with the newer file.
import * as db from './db.js';
import { CONFIG } from './config.js';

const listeners = new Set(), appliedListeners = new Set();
export const state = { connected: false, status: 'local', lastSync: null, pending: 0, message: '' };
export function onStatus(fn) { listeners.add(fn); fn(state); }
export function onApplied(fn) { appliedListeners.add(fn); }
function emit() { state.message = describe(); listeners.forEach(fn => { try { fn(state); } catch (e) { console.error(e); } }); }

function describe() {
  const ago = state.lastSync ? timeAgo(state.lastSync) : null;
  if (!state.connected) return state.pending ? `Saved on this device. Google Drive not connected (${state.pending} unsynced changes).` : 'Saved on this device. Google Drive not connected.';
  if (state.status === 'syncing') return 'Syncing with Google Drive…';
  if (state.status === 'needs-tap') return `Saved on this device. Sync is resting: tap anywhere outside the page to wake it${ago ? ` (last synced ${ago})` : ''}.`;
  if (state.status === 'error') return 'Sync problem: ' + (state.error || 'unknown') + '. Your work is safe on this device.' + (ago ? ` Last synced ${ago}.` : '');
  if (state.status === 'offline') return `Offline. Showing this device's copy${ago ? `, last synced ${ago}` : ''}.`;
  if (state.pending) return `${state.pending} change(s) waiting to sync. Last synced ${ago || 'never'}.`;
  return `Synced with Google Drive ${ago || ''}.`;
}
function timeAgo(ms) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return Math.round(s / 60) + ' min ago';
  if (s < 86400) return Math.round(s / 3600) + ' h ago';
  return Math.round(s / 86400) + ' day(s) ago';
}

export async function refreshPending() {
  let n = 0;
  for (const s of ['projects', 'nodes', 'cards']) n += (await db.all(s)).filter(r => r.dirty).length;
  state.pending = n;
  emit();
}

// ------------------------------------------------------------------ Google auth + Drive REST
let token = null, tokenExp = 0, tokenClient = null;
async function clientId() { return (await db.kvGet('googleClientId')) || CONFIG.googleClientId || ''; }

function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = res; s.onerror = () => rej(new Error('Could not load Google sign-in (offline?)'));
    document.head.append(s);
  });
}
// Google only hands browser apps 1-hour tokens. To ask as little as possible:
//  - the token is kept on this device until it expires, so reopening the app doesn't ask again;
//  - the account is remembered and passed as a hint, so Google can refresh without the account picker;
//  - background syncs never pop up a window; when the token runs out, the next tap anywhere
//    in DraftStar quietly renews it (Google needs a tap to open its window) and syncs.
const TOK = 'draftstar-gtoken';
try { const saved = JSON.parse(localStorage.getItem(TOK) || 'null'); if (saved && saved.exp > Date.now() + 60000) { token = saved.t; tokenExp = saved.exp; } } catch {}
class NeedsTap extends Error {}
let armed = false;
function armTapRefresh() {
  if (armed) return; armed = true;
  const go = (e) => {
    if (e.target.closest?.('.editor, .sprint')) return; // never interrupt writing; any other tap renews
    document.removeEventListener('pointerdown', go, true); armed = false;
    if (!state.connected) return;
    getToken(true).then(() => syncNow()).catch(() => {});
  };
  document.addEventListener('pointerdown', go, true);
}
const tokenValid = () => token && Date.now() < tokenExp - 60000;
async function getToken(interactive) {
  if (tokenValid()) return token;
  if (!interactive) { armTapRefresh(); throw new NeedsTap('needs-tap'); }
  const id = await clientId();
  if (!id) throw new Error('Google setup not finished (no client ID)');
  await loadGis();
  const email = await db.kvGet('googleEmail', '');
  const firstTime = !state.connected || !email;
  return new Promise((res, rej) => {
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: id, scope: 'https://www.googleapis.com/auth/drive.file', include_granted_scopes: true,
      ...(email ? { hint: email, login_hint: email } : {}),
      callback: async (r) => {
        if (r.error) return rej(new Error(r.error));
        if (google.accounts.oauth2.hasGrantedAllScopes && !google.accounts.oauth2.hasGrantedAllScopes(r, 'https://www.googleapis.com/auth/drive.file')) return rej(new Error('Google did not give DraftStar permission to its Drive files. Tap Connect again and tick the permission box'));
        token = r.access_token; tokenExp = Date.now() + (r.expires_in || 3600) * 1000;
        try { localStorage.setItem(TOK, JSON.stringify({ t: token, exp: tokenExp })); } catch {}
        if (!email) { try { const a = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)', { headers: { Authorization: 'Bearer ' + token } }).then(x => x.json()); if (a.user?.emailAddress) await db.kvSet('googleEmail', a.user.emailAddress); } catch {} }
        res(token);
      },
      error_callback: (e) => rej(new Error(e?.type === 'popup_closed' ? 'Sign-in window was closed' : (e?.message || 'Sign-in failed'))),
    });
    tokenClient.requestAccessToken({ prompt: firstTime ? 'consent' : '', ...(email ? { hint: email, login_hint: email } : {}) });
  });
}
function dropToken() { token = null; tokenExp = 0; try { localStorage.removeItem(TOK); } catch {} }
async function api(path, opts = {}, raw = false) {
  const t = await getToken(false);
  const r = await fetch('https://www.googleapis.com' + path, { ...opts, headers: { Authorization: 'Bearer ' + t, ...(opts.headers || {}) } });
  if (r.status === 401) { dropToken(); armTapRefresh(); throw new NeedsTap('needs-tap'); }
  if (!r.ok) {
    let reason = '', msg = '';
    try { const j = await r.json(); reason = j.error?.errors?.[0]?.reason || j.error?.status || ''; msg = j.error?.message || ''; } catch {}
    console.error('Drive error', r.status, reason, msg);
    if (/accessNotConfigured|SERVICE_DISABLED/i.test(reason + msg)) throw new Error('Google Drive API is switched off in the DraftStar Google Cloud project (setup step 3)');
    if (/insufficient|scope/i.test(reason + msg)) { dropToken(); throw new Error('Google did not give DraftStar permission to its Drive files. Tap Sync and tick the permission box when Google asks'); }
    throw new Error(`Drive error ${r.status}${reason ? ' (' + reason + ')' : ''}${msg ? ': ' + msg.slice(0, 160) : ''}`);
  }
  return raw ? r : r.json();
}
// The Drive adapter. Tests replace this with an in-memory fake (window.__draftstarDriveMock).
const realDrive = {
  async list() {
    const q = encodeURIComponent("appProperties has { key='draftstar' and value='1' } and trashed=false");
    const r = await api(`/drive/v3/files?q=${q}&fields=files(id,name,version,modifiedTime,appProperties)&pageSize=1000&spaces=drive`);
    return r.files.map(f => ({ id: f.id, projectId: f.appProperties.projectId, version: f.version }));
  },
  async meta(fileId) { const f = await api(`/drive/v3/files/${fileId}?fields=id,version`); return { id: f.id, version: f.version }; },
  async download(fileId) { return (await api(`/drive/v3/files/${fileId}?alt=media`, {}, true)).json(); },
  async folder() {
    let id = await db.kvGet('driveFolderId');
    if (id) return id;
    const q = encodeURIComponent("name='DraftStar' and mimeType='application/vnd.google-apps.folder' and trashed=false");
    const r = await api(`/drive/v3/files?q=${q}&fields=files(id)`);
    id = r.files[0]?.id;
    if (!id) id = (await api('/drive/v3/files', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'DraftStar', mimeType: 'application/vnd.google-apps.folder' }) })).id;
    await db.kvSet('driveFolderId', id);
    return id;
  },
  async upload(fileId, projectId, title, doc) {
    const meta = fileId ? { name: title + '.draftstar.json' } : { name: title + '.draftstar.json', parents: [await this.folder()], appProperties: { draftstar: '1', projectId } };
    const boundary = 'draftstar' + Math.random().toString(36).slice(2);
    const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(doc)}\r\n--${boundary}--`;
    const url = fileId ? `/upload/drive/v3/files/${fileId}?uploadType=multipart&fields=id,version` : '/upload/drive/v3/files?uploadType=multipart&fields=id,version';
    const r = await api(url, { method: fileId ? 'PATCH' : 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + boundary }, body });
    return { id: r.id, version: r.version };
  },
};
const drive = () => window.__draftstarDriveMock || realDrive;

// ------------------------------------------------------------------ merge
const stamp = r => r ? `${r.rev || 0}:${r.updatedAt || 0}:${r.by || ''}` : '';
const STRIP = ['dirty', 'baseStamp', 'open'];
function clean(r) { const o = { ...r }; STRIP.forEach(k => delete o[k]); return o; }
function same(a, b) { return JSON.stringify(clean(a)) === JSON.stringify(clean(b)); }

async function mergeProject(projectId, remoteDoc, device) {
  const conflicts = [];
  const changedIds = [];
  const out = { project: null, nodes: [], cards: [] };
  const localProject = await db.get('projects', projectId);
  const sets = [
    ['projects', localProject ? [localProject] : [], remoteDoc ? [remoteDoc.project] : [], 'project'],
    ['nodes', await db.byIndex('nodes', 'projectId', projectId), remoteDoc?.nodes || [], 'nodes'],
    ['cards', await db.byIndex('cards', 'projectId', projectId), remoteDoc?.cards || [], 'cards'],
  ];
  const writes = { projects: [], nodes: [], cards: [] };
  for (const [store, locals, remotes] of sets) {
    const L = new Map(locals.map(r => [r.id, r])), R = new Map(remotes.filter(Boolean).map(r => [r.id, r]));
    const ids = new Set([...L.keys(), ...R.keys()]);
    for (const id of ids) {
      const l = L.get(id), r = R.get(id);
      let result;
      if (l && !r) result = l;                                        // never uploaded yet → push
      else if (!l && r) { result = { ...r }; writes[store].push(taken(r)); changedIds.push(id); }   // new from elsewhere
      else {
        const remoteChanged = stamp(r) !== (l.baseStamp || '');
        const localChanged = !!l.dirty;
        if (!remoteChanged) result = l;                               // remote same as last agreed → local (maybe edited) wins
        else if (!localChanged || same(l, r)) { result = { ...r }; writes[store].push(taken(r)); changedIds.push(id); }
        else {
          // BOTH changed since last sync — keep everything.
          const res = resolveConflict(store, l, r, device);
          result = res.keep;
          writes[store].push(res.keep);
          for (const extra of res.extra) { writes[extra.store].push(extra.rec); (extra.store === 'nodes' ? out.nodes : out.cards).push(extra.rec); }
          if (res.note) conflicts.push(res.note);
          changedIds.push(id);
        }
      }
      if (store === 'projects') out.project = result; else out[store].push(result);
    }
  }
  for (const [store, recs] of Object.entries(writes)) if (recs.length) await db.putManyRaw(store, recs);
  return { out, conflicts, changedIds };
}
function taken(r) { return { ...r, dirty: false, baseStamp: stamp(r) }; }
function resolveConflict(store, l, r, device) {
  const now = Date.now();
  const base = { ...r, baseStamp: stamp(r) };
  // Edits beat deletes.
  if (l.deleted && !r.deleted) return { keep: { ...base, dirty: false }, extra: [] };
  if (r.deleted && !l.deleted) return { keep: { ...l, deleted: false, baseStamp: stamp(r), dirty: true }, extra: [] };
  if (store === 'projects') {
    const newer = (l.updatedAt || 0) >= (r.updatedAt || 0) ? l : r;
    const wordLog = { ...(r.wordLog || {}) };
    for (const [k, v] of Object.entries(l.wordLog || {})) wordLog[k] = Math.max(v, wordLog[k] || 0);
    return { keep: { ...newer, wordLog, baseStamp: stamp(r), dirty: true, updatedAt: now, rev: Math.max(l.rev || 0, r.rev || 0) + 1, by: device }, extra: [] };
  }
  if (store === 'nodes' && l.type === 'folder') {
    const newer = (l.updatedAt || 0) >= (r.updatedAt || 0) ? l : r;
    const cardIds = [...new Set([...(r.cardIds || []), ...(l.cardIds || [])])];
    return { keep: { ...newer, cardIds, baseStamp: stamp(r), dirty: true, updatedAt: now, rev: Math.max(l.rev || 0, r.rev || 0) + 1, by: device }, extra: [] };
  }
  if (store === 'nodes' && (l.content || '') === (r.content || '')) {
    // only metadata differs (title, position, links) — merge, newest wins, links combined
    const newer = (l.updatedAt || 0) >= (r.updatedAt || 0) ? l : r;
    const cardIds = [...new Set([...(r.cardIds || []), ...(l.cardIds || [])])];
    return { keep: { ...newer, cardIds, baseStamp: stamp(r), dirty: true, updatedAt: now, rev: Math.max(l.rev || 0, r.rev || 0) + 1, by: device }, extra: [] };
  }
  // Scene text or card text changed on both sides: Drive's version stays in place, this device's version becomes a copy right after it.
  const copy = { ...l, id: db.uid(), title: (l.title || '') + ' (conflict copy ' + new Date(now).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ')', order: (r.order ?? l.order ?? 0) + 0.001, rev: 1, updatedAt: now, by: device, dirty: true, baseStamp: '' };
  if (store === 'nodes') copy.parentId = r.parentId ?? l.parentId;
  return { keep: { ...base, dirty: false }, extra: [{ store, rec: copy }], note: `“${r.title || 'Untitled'}” was changed on two devices. Both versions are kept; this device's is “${copy.title}”.` };
}

// ------------------------------------------------------------------ sync loop
let running = null;
export function syncNow(opts = {}) {
  if (!running) running = doSync(opts).finally(() => { running = null; });
  return running;
}
async function doSync({ interactive = false } = {}) {
  if (!state.connected && !interactive) return { ok: false, reason: 'not-connected' };
  if (!navigator.onLine && !window.__draftstarDriveMock) { state.status = 'offline'; emit(); return { ok: false, reason: 'offline' }; }
  state.status = 'syncing'; emit();
  try {
    if (!window.__draftstarDriveMock) await getToken(interactive);
    if (interactive && !state.connected) { state.connected = true; await db.kvSet('driveConnected', true); }
    const device = await db.deviceId();
    const d = drive();
    const remoteFiles = await d.list();
    const fileByProject = new Map(remoteFiles.map(f => [f.projectId, f]));
    const localProjects = await db.all('projects');
    const ids = new Set([...localProjects.map(p => p.id), ...fileByProject.keys()]);
    const allConflicts = [], allChanged = [];
    for (const pid of ids) {
      for (let attempt = 0; attempt < 4; attempt++) {
        const f = fileByProject.get(pid);
        const remoteDoc = f ? await d.download(f.id) : null;
        const startRevs = await revMap(pid);
        const { out, conflicts, changedIds } = await mergeProject(pid, remoteDoc, device);
        allConflicts.push(...conflicts); allChanged.push(...changedIds);
        const needsUpload = !remoteDoc || (await anyDirty(pid));
        if (!needsUpload) break;
        if (f) { const m = await d.meta(f.id); if (m.version !== f.version) { f.version = m.version; continue; } } // someone wrote meanwhile → redo
        const doc = { format: 'draftstar-sync', version: 1, savedAt: Date.now(), by: device, project: clean(out.project), nodes: out.nodes.map(clean), cards: out.cards.map(clean) };
        if (!doc.project) break;
        const res = await d.upload(f?.id, pid, doc.project.title || 'project', doc);
        fileByProject.set(pid, { id: res.id, projectId: pid, version: res.version });
        await markUploaded(pid, doc, startRevs);
        break;
      }
    }
    state.lastSync = Date.now(); await db.kvSet('lastSync', state.lastSync);
    state.status = 'ok'; state.error = null;
    await refreshPending();
    if (allChanged.length || allConflicts.length) appliedListeners.forEach(fn => fn({ changedIds: allChanged, conflicts: allConflicts }));
    return { ok: true, conflicts: allConflicts };
  } catch (e) {
    if (e instanceof NeedsTap) { state.status = 'needs-tap'; emit(); return { ok: false, reason: 'Google needs a quick tap to keep syncing' }; }
    console.error(e);
    state.status = 'error'; state.error = e.message; emit();
    return { ok: false, reason: e.message };
  }
}
async function revMap(pid) {
  const m = new Map();
  const p = await db.get('projects', pid); if (p) m.set(p.id, p.rev);
  for (const s of ['nodes', 'cards']) for (const r of await db.byIndex(s, 'projectId', pid)) m.set(r.id, r.rev);
  return m;
}
async function anyDirty(pid) {
  const p = await db.get('projects', pid); if (p?.dirty) return true;
  for (const s of ['nodes', 'cards']) if ((await db.byIndex(s, 'projectId', pid)).some(r => r.dirty)) return true;
  return false;
}
// After upload: records now match Drive. Only clear "dirty" if nobody typed during the sync.
async function markUploaded(pid, doc, startRevs) {
  const recs = [['projects', [doc.project]], ['nodes', doc.nodes], ['cards', doc.cards]];
  for (const [store, list] of recs) {
    const updates = [];
    for (const up of list) {
      const cur = await db.get(store, up.id);
      if (!cur) continue;
      if ((cur.rev || 0) === (up.rev || 0) && (cur.updatedAt || 0) === (up.updatedAt || 0)) updates.push({ ...cur, dirty: false, baseStamp: stamp(up) });
      else updates.push({ ...cur, baseStamp: stamp(up) }); // edited during sync → stays dirty, goes next time
    }
    if (updates.length) await db.putManyRaw(store, updates);
  }
}

// ------------------------------------------------------------------ connect / timers
export async function connect() { return syncNow({ interactive: true }); }
export async function disconnect() {
  state.connected = false; await db.kvSet('driveConnected', false);
  if (token && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(token, () => {});
  dropToken(); await db.kvSet('googleEmail', ''); emit();
}
export async function hasClientId() { return !!(await clientId()); }
export async function setClientId(id) { await db.kvSet('googleClientId', id.trim()); }

let timer = null;
export async function init() {
  state.connected = !!(await db.kvGet('driveConnected', false));
  state.lastSync = await db.kvGet('lastSync', null);
  await refreshPending();
  if (await clientId()) loadGis().catch(() => {}); // preload so the sign-in popup opens right on tap
  db.onChange(debounced);
  clearInterval(timer);
  timer = setInterval(() => { if (state.connected) syncNow(); else emit(); }, (CONFIG.autoSyncMinutes || 5) * 60 * 1000);
  // sync when you come back to the app AND when you leave it, so the other device finds your latest words
  document.addEventListener('visibilitychange', () => { if (state.connected) setTimeout(() => syncNow(), document.hidden ? 400 : 0); });
  window.addEventListener('online', () => { if (state.connected) syncNow(); });
  window.addEventListener('offline', () => { state.status = 'offline'; emit(); });
}
let t;
function debounced() { clearTimeout(t); t = setTimeout(refreshPending, 1500); }
// stamp each local edit with this device's id so stamps differ across devices
db.onBeforeSave?.(async rec => { rec.by = await db.deviceId(); });
