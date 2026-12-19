// Natural-language quick add parser. Pure function (also used by unit tests).
// Example: "Pay internet bill friday !high #finance @sara every month"

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const CATEGORIES = ['general', 'it', 'hr', 'finance', 'office', 'security'];
const PRIORITY_ALIASES = { low: 'low', l: 'low', medium: 'medium', med: 'medium', m: 'medium', normal: 'medium', high: 'high', h: 'high', urgent: 'urgent', u: 'urgent', '1': 'urgent', '2': 'high', '3': 'medium', '4': 'low' };

const pad = (n) => String(n).padStart(2, '0');
const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const plus = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

export function parseQuickAdd(text, { today = new Date(), users = [], categories = CATEGORIES } = {}) {
  const base = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const out = { title: '', due_date: null, due_time: null, priority: null, category: null, labels: [], assignee_id: null, recurrence: null };
  const cats = (categories || CATEGORIES).map((c) => String(c).toLowerCase());
  let s = ` ${String(text ?? '')} `;
  const take = (re, fn) => { s = s.replace(re, (...m) => { const keep = fn(...m); return keep === false ? m[0] : ' '; }); };

  // Recurrence (more specific patterns first)
  take(/\s(?:every\s+(?:weekday|work\s?day|business\s+day)s?|on\s+weekdays|weekdays)(?=\s)/i, () => { out.recurrence ||= 'weekdays'; });
  take(/\s(?:every\s+(?:2|two|other)\s+weeks?|biweekly|fortnightly)(?=\s)/i, () => { out.recurrence ||= 'biweekly'; });
  take(/\s(?:every\s+(?:quarter|3\s+months)|quarterly)(?=\s)/i, () => { out.recurrence ||= 'quarterly'; });
  take(/\s(?:every\s+year|yearly|annually)(?=\s)/i, () => { out.recurrence ||= 'yearly'; });
  take(/\s(?:every\s+day|daily)(?=\s)/i, () => { out.recurrence ||= 'daily'; });
  take(/\s(?:every\s+week|weekly)(?=\s)/i, () => { out.recurrence ||= 'weekly'; });
  take(/\s(?:every\s+month|monthly)(?=\s)/i, () => { out.recurrence ||= 'monthly'; });

  // Time: "at 3pm", "3:30pm", "at 14:30" (a bare number is never taken as a time)
  take(/\s(?:at\s+)?(\d{1,2})(?::([0-5]\d))?\s?(am|pm)(?=\s)/i, (m, hh, mm, ap) => {
    let hr = Number(hh);
    if (hr < 1 || hr > 12 || out.due_time) return false;
    if (ap.toLowerCase() === 'pm' && hr < 12) hr += 12;
    if (ap.toLowerCase() === 'am' && hr === 12) hr = 0;
    out.due_time = `${pad(hr)}:${mm ?? '00'}`;
  });
  take(/\s(?:at\s+)([01]?\d|2[0-3]):([0-5]\d)(?=\s)/i, (m, hh, mm) => {
    if (out.due_time) return false;
    out.due_time = `${pad(Number(hh))}:${mm}`;
  });

  // Priority: !high, !urgent, !1 ... (first one wins)
  take(/\s!([a-z0-9]+)(?=\s)/gi, (m, p) => {
    const v = PRIORITY_ALIASES[p.toLowerCase()];
    if (!v) return false;
    if (!out.priority) out.priority = v;
  });

  // Labels / category: #it #onboarding
  take(/\s#([\p{L}\p{N}_-]{1,30})(?=\s)/giu, (m, l) => {
    const v = l.toLowerCase();
    if (cats.includes(v) && !out.category) out.category = v;
    else if (!out.labels.includes(v) && out.labels.length < 10) out.labels.push(v);
  });

  // Assignee: @me, @sara, @sara.khan
  take(/\s@([\p{L}\p{N}._-]{1,40})(?=\s)/giu, (m, n) => {
    const q = n.toLowerCase();
    let u = null;
    if (q === 'me') u = users.find((x) => x.isMe);
    u ||= users.find((x) => x.active !== false && (
      x.name.toLowerCase().split(/\s+/)[0] === q
      || x.email.toLowerCase().split('@')[0] === q
      || x.name.toLowerCase().replace(/\s+/g, '') === q));
    u ||= users.find((x) => x.active !== false && x.name.toLowerCase().startsWith(q));
    if (!u) return false;
    out.assignee_id = u.id;
  });

  // Dates (first match wins)
  const setDue = (d) => { if (!out.due_date) out.due_date = fmt(d); };
  take(/\s(\d{4})-(\d{2})-(\d{2})(?=\s)/, (m, y, mo, d) => {
    const dt = new Date(Number(y), Number(mo) - 1, Number(d));
    if (dt.getMonth() !== Number(mo) - 1) return false;
    setDue(dt);
  });
  take(/\s(?:today|tod|eod)(?=\s)/i, () => setDue(base));
  take(/\s(?:tomorrow|tmrw|tmr|tom)(?=\s)/i, () => setDue(plus(base, 1)));
  take(/\snext\s+week(?=\s)/i, () => setDue(plus(base, ((8 - base.getDay()) % 7) || 7)));
  take(/\sin\s+(\d{1,3})\s+(day|days|week|weeks)(?=\s)/i, (m, n, unit) => setDue(plus(base, Number(n) * (unit.startsWith('week') ? 7 : 1))));
  take(/\s(?:next\s+|on\s+)?(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|nesday|sday|urday)?(?=\s)/i, (m, d) => {
    const idx = WEEKDAYS.findIndex((w) => w.startsWith(d.toLowerCase().slice(0, 3)));
    const delta = (idx - base.getDay() + 7) % 7;
    setDue(plus(base, delta));
  });
  const monthDay = (mon, day) => {
    const mi = MONTHS.indexOf(mon.toLowerCase().slice(0, 3));
    const dn = Number(day);
    if (mi < 0 || dn < 1 || dn > 31) return false;
    let dt = new Date(base.getFullYear(), mi, dn);
    if (dt.getMonth() !== mi) return false;
    if (dt < base) dt = new Date(base.getFullYear() + 1, mi, dn);
    setDue(dt);
    return true;
  };
  take(/\s(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?=\s)/i, (m, mo, d) => monthDay(mo, d));
  take(/\s(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?(?=\s)/i, (m, d, mo) => monthDay(mo, d));

  if ((out.recurrence || out.due_time) && !out.due_date) out.due_date = fmt(base);
  out.title = s.replace(/\s+/g, ' ').trim();
  return out;
}
