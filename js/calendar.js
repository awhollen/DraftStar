// Story calendars. A scene's date is stored as one whole number: `day`.
// Real calendar: days since 1970-01-01. Fantasy calendar: days since Year 1, first day of first month.
// project.calendar = { type: 'real' } | { type: 'fantasy', yearName, months: [{name, days}], weekdays: [names] }

const MS_DAY = 86400000;

export function daysInYear(cal) { return cal.months.reduce((s, m) => s + (m.days || 0), 0) || 1; }

// -> {year, month (0-based), date (1-based), weekday|null}
export function parts(cal, day) {
  if (!cal || day == null) return null;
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
export function weekLength(cal) { return cal.type === 'real' ? 7 : ((cal.weekdays || []).length || 7); }

// "Name, days" per line -> months
export function parseMonths(text) {
  return text.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const m = /^(.*?)[,:\s]+(\d+)\s*$/.exec(l);
    return m ? { name: m[1].trim(), days: Math.max(1, parseInt(m[2], 10)) } : { name: l, days: 30 };
  });
}
export const monthsToText = ms => (ms || []).map(m => `${m.name}, ${m.days}`).join('\n');
