// Weekly backup to a folder on the computer (e.g. inside OneDrive, so it also goes to OneDrive).
// Uses Chrome/Edge's folder access (desktop only; phones can't do this, but they sync to Drive).
// Each run writes a dated folder with: one .draftstar file per project (restorable in DraftStar)
// and one Word file per book (readable without DraftStar). Keeps the 8 most recent runs.
import * as db from './db.js';
import * as model from './model.js';
import { buildDocx, exportItems } from './export.js';
import { safeName, todayKey } from './util.js';

const WEEK = 7 * 24 * 3600 * 1000;
const KEEP = 8;

export const supported = () => 'showDirectoryPicker' in window;

export async function status() {
  const handle = await db.kvGet('backupDir');
  return { handle, name: handle?.name || null, last: await db.kvGet('lastFolderBackup', null) };
}

export async function chooseFolder() {
  const handle = await window.showDirectoryPicker({ id: 'draftstar-backup', mode: 'readwrite' });
  await db.kvSet('backupDir', handle);
  return handle;
}
export async function forget() { await db.kvSet('backupDir', null); }

// 'granted' | 'prompt' | 'none'
export async function permission(ask = false) {
  const handle = await db.kvGet('backupDir');
  if (!handle) return 'none';
  const opts = { mode: 'readwrite' };
  let p = await handle.queryPermission(opts);
  if (p !== 'granted' && ask) p = await handle.requestPermission(opts);
  return p === 'granted' ? 'granted' : 'prompt';
}

export async function isDue() {
  const { handle, last } = await status();
  return !!handle && (!last || Date.now() - last > WEEK);
}

export async function runBackup() {
  const handle = await db.kvGet('backupDir');
  if (!handle) throw new Error('No backup folder chosen');
  const stamp = todayKey();
  const dir = await handle.getDirectoryHandle('DraftStar backup ' + stamp, { create: true });
  const projects = (await db.all('projects')).filter(p => !p.deleted);
  let files = 0;
  for (const p of projects) {
    const { project, nodes, cards } = await model.loadProject(p.id);
    await write(dir, safeName(project.title) + '.draftstar', JSON.stringify({ format: 'draftstar-backup', version: 1, savedAt: Date.now(), project, nodes, cards }));
    files++;
    const kids = model.childrenMap(nodes);
    const childrenOf = id => kids.get(id || null) || [];
    const books = childrenOf(null).filter(n => n.type === 'folder');
    if (books.length) {
      const pdir = await dir.getDirectoryHandle(safeName(project.title) + ' (Word)', { create: true });
      for (const b of books) {
        await write(pdir, safeName(b.title) + '.docx', buildDocx(b.title, exportItems(b, childrenOf)));
        files++;
      }
    }
  }
  await db.kvSet('lastFolderBackup', Date.now());
  // tidy: keep the newest KEEP backup folders
  const old = [];
  for await (const [name, h] of handle.entries()) if (h.kind === 'directory' && /^DraftStar backup \d{4}-\d{2}-\d{2}$/.test(name)) old.push(name);
  old.sort().reverse().slice(KEEP).forEach(name => handle.removeEntry(name, { recursive: true }).catch(() => {}));
  return { folder: 'DraftStar backup ' + stamp, files, projects: projects.length };
}

async function write(dir, name, data) {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(data);
  await w.close();
}
