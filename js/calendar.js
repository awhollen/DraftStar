// Story calendars. A scene's date is stored as one whole number: `day`.
// Real calendar: days since 1970-01-01. Fantasy calendar: days since Year 1, first day of first month.
// project.calendar = { type: 'real' } | { type: 'fantasy', yearName, months: [{name, days}], weekdays: [names] }

const MS_DAY = 86400000;

// Fantasy calendars are regular: daysPerWeek × weeksPerMonth × monthsPerYear, names optional.
export function norm(cal) {
  if (!cal || cal.type !== 'fantasy' || !cal.daysPerWeek || cal._n) return cal;
  const D = cal.daysPerWeek, W = cal.weeksPerMonth, M = cal.monthsPerYear;
  const months = Array.from({ length: M }, (_, i) => ({ name: (cal.monthNames || [])[i] || '', days: D * W }));
  const weekdays = Array.from({ length: D }, (_, i) => (cal.dayNames || [])[i] || '');
  Object.defineProperty(cal, '_n', { value: true, enumerable: false });
  Object.defineProperty(cal, 'months', { value: months, enumerable: false, writable: true });
  Object.defineProperty(cal, 'weekdays', { value: weekdays, enumerable: false, writable: true });
  return cal;
}
export function daysInYear(cal) { norm(cal); return cal.months.reduce((s, m) => s + (m.days || 0), 0) || 1; }

// -> {year, month (0-based), date (1-based), weekday|null}
export function parts(cal, day) {
  if (!cal || day == null) return null;
  norm(cal);
  if (cal.type === 'real') {
    const d = new Date(day * MS_DAY);
    return { year: d.getUTCFullYear(), month: d.getUTCMonth(), date: d.getUTCDate(), weekday: d.getUTCDay() };
  }
  const per = daysInYear(cal);
  const year = Math.floor(day / per) + 1;
  let rest = day - (year - 1) * per;
  let month = 0;
  while (month < cal.months.length - 1 && rest >= cal.months[month].days) { rest -= cal.months[month].days; month++; }
  const wd = (cal.weekdays || []).length ? ((day % cal.weekdays.length) + cal.weekdays.length) % cal.weekdays.length : null;
  return { year, month, date: rest + 1, weekday: wd };
}

export function fromParts(cal, year, month, date) {
  norm(cal);
  if (cal.type === 'real') return Math.round(Date.UTC(year, month, date) / MS_DAY);
  const per = daysInYear(cal);
  let day = (year - 1) * per;
  for (let i = 0; i < month; i++) day += cal.months[i].days;
  return day + Math.max(0, Math.min(date, cal.months[month].days) - 1);
}

export function fromISO(iso) { const [y, m, d] = iso.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / MS_DAY); }
export function toISO(day) { return new Date(day * MS_DAY).toISOString().slice(0, 10); }

const REAL_WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const REAL_M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function label(cal, day, { short = false } = {}) {
  const p = parts(cal, day);
  if (!p) return '';
  if (cal.type === 'real') {
    const s = `${REAL_M[p.month]} ${p.date}, ${p.year}`;
    return short ? s : `${REAL_WD[p.weekday]}, ${s}`;
  }
  if (cal.daysPerWeek) {
    const pad = n => String(n).padStart(2, '0');
    const dd = `${pad(p.date)}/${pad(p.month + 1)}/${pad(p.year)}`;
    if (short) return dd;
    const week = Math.floor((p.date - 1) / cal.daysPerWeek);
    const bits = [];
    const dn = (cal.dayNames || [])[(p.date - 1) % cal.daysPerWeek];
    const wn = (cal.weekNames || [])[week];
    const mn = (cal.monthNames || [])[p.month];
    if (dn) bits.push(dn);
    bits.push(wn || `week ${week + 1}`);
    if (mn) bits.push(mn);
    const se = season(cal, day);
    return `${dd} · ${bits.join(', ')}${se ? ' · ' + se : ''}`;
  }
  const m = cal.months[p.month]?.name || `Month ${p.month + 1}`;
  const wd = p.weekday != null && !short ? cal.weekdays[p.weekday] + ', ' : '';
  return `${wd}${p.date} ${m}, ${cal.yearName || 'Year'} ${p.year}`;
}

// Add n months (keeps the day of month where possible)
export function addMonths(cal, day, n) {
  const p = parts(cal, day);
  if (cal.type === 'real') {
    const d = new Date(Date.UTC(p.year, p.month + n, 1));
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    return fromParts(cal, d.getUTCFullYear(), d.getUTCMonth(), Math.min(p.date, last));
  }
  const total = p.month + n, len = cal.months.length;
  const year = p.year + Math.floor(total / len), month = ((total % len) + len) % len;
  return fromParts(cal, year, month, Math.min(p.date, cal.months[month].days));
}
export function weekLength(cal) { norm(cal); return cal.type === 'real' ? 7 : (cal.daysPerWeek || (cal.weekdays || []).length || 7); }

// Rough season from the shortest day of the year (northern-style: shortest day = midwinter).
export function season(cal, day) {
  if (!cal.shortest) return '';
  const per = daysInYear(cal);
  const s = fromParts(cal, 1, cal.shortest.month, cal.shortest.date);
  const off = ((day - s) % per + per) % per; // days since midwinter
  const q = per / 4;
  const names = ['Winter', 'Spring', 'Summer', 'Autumn'];
  const idx = Math.floor(((off + q / 2) % per) / q) % 4;
  return names[idx];
}

// "Name, days" per line -> months
export function parseMonths(text) {
  return text.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const m = /^(.*?)[,:\s]+(\d+)\s*$/.exec(l);
    return m ? { name: m[1].trim(), days: Math.max(1, parseInt(m[2], 10)) } : { name: l, days: 30 };
  });
}
export const monthsToText = ms => (ms || []).map(m => `${m.name}, ${m.days}`).join('\n');

// A month laid out as a grid: {title, heads: [column names], rows: [{label, cells: [{day, date} | null]}]}
const REAL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function monthGrid(cal, year, month) {
  norm(cal);
  const pad = n => String(n).padStart(2, '0');
  let cols, days, lead, heads, title, rowLabel = () => '';
  if (cal.type === 'real') {
    cols = 7; days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    lead = new Date(Date.UTC(year, month, 1)).getUTCDay();
    heads = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
    title = `${REAL_MONTHS[month]} ${year}`;
  } else if (cal.daysPerWeek) {
    cols = cal.daysPerWeek; days = cal.months[month].days; lead = 0;
    heads = Array.from({ length: cols }, (_, i) => ((cal.dayNames || [])[i] || String(i + 1)).slice(0, 3));
    const mn = (cal.monthNames || [])[month];
    title = `${mn ? mn + ' · ' : ''}${pad(month + 1)}/${pad(year)}`;
    rowLabel = (r) => (cal.weekNames || [])[r] || `wk ${r + 1}`;
  } else {
    cols = (cal.weekdays || []).length || 7; days = cal.months[month].days;
    const first = fromParts(cal, year, month, 1);
    lead = (cal.weekdays || []).length ? ((first % cols) + cols) % cols : 0;
    heads = Array.from({ length: cols }, (_, i) => ((cal.weekdays || [])[i] || String(i + 1)).slice(0, 3));
    title = `${cal.months[month].name || 'Month ' + (month + 1)}, ${cal.yearName || 'Year'} ${year}`;
  }
  const first = fromParts(cal, year, month, 1);
  const cells = Array(lead).fill(null);
  for (let d = 1; d <= days; d++) cells.push({ day: first + d - 1, date: d });
  while (cells.length % cols) cells.push(null);
  const rows = [];
  for (let i = 0; i < cells.length; i += cols) rows.push({ label: rowLabel(rows.length), cells: cells.slice(i, i + cols) });
  return { title, heads, rows, hasRowLabels: !!cal.daysPerWeek && cal.type !== 'real' };
}
export function shiftMonth(cal, year, month, n) {
  norm(cal);
  const len = cal.type === 'real' ? 12 : cal.months.length;
  const t = month + n;
  return { year: year + Math.floor(t / len), month: ((t % len) + len) % len };
}
