// DraftStar local database (IndexedDB). Everything is saved on the device first.
// Every record carries: id, updatedAt (ms), rev (int, +1 per local change), dirty (true until synced).
// Those fields are what the Drive sync (part 2) uses to never overwrite newer text with older text.

const DB_NAME = 'draftstar';
const DB_VERSION = 1;
export const STORES = ['projects', 'nodes', 'cards', 'snapshots', 'kv'];

let dbp = null;
function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('nodes')) {
        const s = db.createObjectStore('nodes', { keyPath: 'id' });
        s.createIndex('projectId', 'projectId');
      }
      if (!db.objectStoreNames.contains('cards')) {
        const s = db.createObjectStore('cards', { keyPath: 'id' });
        s.createIndex('projectId', 'projectId');
      }
      if (!db.objectStoreNames.contains('snapshots')) {
        const s = db.createObjectStore('snapshots', { keyPath: 'id' });
        s.createIndex('nodeId', 'nodeId');
      }
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function wrap(req) {
  return new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
}

export async function get(store, id) {
  const db = await open();
  return wrap(db.transaction(store).objectStore(store).get(id));
}
export async function all(store) {
  const db = await open();
  return wrap(db.transaction(store).objectStore(store).getAll());
}
export async function byIndex(store, index, value) {
  const db = await open();
  return wrap(db.transaction(store).objectStore(store).index(index).getAll(value));
}
// raw put: stores exactly what it is given (used by import and by sync)
export async function putRaw(store, rec) {
  const db = await open();
  return wrap(db.transaction(store, 'readwrite').objectStore(store).put(rec));
}
export async function putManyRaw(store, recs) {
  const db = await open();
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  recs.forEach(r => os.put(r));
  return new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
}
// local edit: bumps rev/updatedAt and marks dirty for sync
const beforeSave = [];
export function onBeforeSave(fn) { beforeSave.push(fn); }
export async function save(store, rec) {
  for (const fn of beforeSave) await fn(rec);
  // the sync bookkeeping field belongs to whatever is stored, never to a possibly stale in-memory copy
  const cur = rec.id ? await get(store, rec.id) : null;
  if (cur && 'baseStamp' in cur) rec.baseStamp = cur.baseStamp; else delete rec.baseStamp;
  rec.updatedAt = Date.now();
  rec.rev = (rec.rev || 0) + 1;
  rec.dirty = true;
  await putRaw(store, rec);
  markChanged();
  return rec;
}
export async function del(store, id) {
  const db = await open();
  await wrap(db.transaction(store, 'readwrite').objectStore(store).delete(id));
}
// soft delete keeps a tombstone so the deletion can sync to other devices
export async function softDelete(store, rec) {
  rec.deleted = true;
  return save(store, rec);
}

export async function kvGet(key, fallback = null) {
  const r = await get('kv', key);
  return r ? r.value : fallback;
}
export async function kvSet(key, value) {
  return putRaw('kv', { key, value });
}

export function uid() {
  return (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Math.random().toString(36).slice(2) + Date.now().toString(36));
}

export async function deviceId() {
  let id = await kvGet('deviceId');
  if (!id) { id = uid(); await kvSet('deviceId', id); }
  return id;
}

// listeners for "something changed locally" (sync status light, etc.)
const changeListeners = new Set();
export function onChange(fn) { changeListeners.add(fn); }
function markChanged() { changeListeners.forEach(fn => { try { fn(); } catch (e) { console.error(e); } }); }

// Snapshots: keep scene history so words can always be recovered.
const SNAP_MIN_GAP = 10 * 60 * 1000; // at most one automatic snapshot per scene every 10 minutes
const SNAP_KEEP = 40;
export async function snapshot(node, reason = 'auto', force = false) {
  if (!node || node.type !== 'scene') return;
  const snaps = (await byIndex('snapshots', 'nodeId', node.id)).sort((a, b) => b.savedAt - a.savedAt);
  const last = snaps[0];
  if (!force && last && (Date.now() - last.savedAt < SNAP_MIN_GAP || last.content === node.content)) return;
  await putRaw('snapshots', { id: uid(), nodeId: node.id, projectId: node.projectId, title: node.title, content: node.content || '', words: node.words || 0, savedAt: Date.now(), reason });
  for (const s of snaps.slice(SNAP_KEEP - 1)) await del('snapshots', s.id);
}
export async function snapshotsFor(nodeId) {
  return (await byIndex('snapshots', 'nodeId', nodeId)).sort((a, b) => b.savedAt - a.savedAt);
}
