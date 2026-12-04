/* ==========================================================================
   EXPORT TIME PERIOD (2026-12-03, panel revisions 1.3 / 1.4)
   The "Choose the time period" window uses these helpers. Dates are plain
   "YYYY-MM-DD" strings on the SHOP's calendar (Asia/Manila), the same days
   the server uses, so "This month" is the same month for everyone.
   The last choice for each report is remembered in this browser.
   ========================================================================== */

const SHOP_TIME_ZONE = 'Asia/Manila';
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const pad = (n) => String(n).padStart(2, '0');
const keyOf = (year, month, day) => `${year}-${pad(month)}-${pad(day)}`;   // month: 1–12
const partsOf = (key) => {
  const [year, month, day] = String(key || '').split('-').map(Number);
  return year && month && day ? { year, month, day } : null;
};
const lastDayOf = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();
/* The first day of the month `back` months before the given month. */
const monthStartBefore = (year, month, back) => {
  const date = new Date(Date.UTC(year, month - 1 - back, 1));
  return keyOf(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
};

/** Today on the shop's calendar, e.g. "2026-12-03". */
export function shopTodayKey() {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: SHOP_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date()).map(({ type, value }) => [type, value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  } catch {
    const now = new Date();
    return keyOf(now.getFullYear(), now.getMonth() + 1, now.getDate());
  }
}

/** "2026-09-01" → "Sep 1, 2026". */
export function formatPeriodDate(key) {
  const p = partsOf(key);
  return p ? `${SHORT_MONTHS[p.month - 1]} ${p.day}, ${p.year}` : '';
}

/* Quick choices, in the order they are shown. */
export const PERIOD_CHOICES = [
  { key: 'this-month', label: 'This month' },
  { key: 'last-month', label: 'Last month' },
  { key: 'last-3-months', label: 'Last 3 months' },
  { key: 'last-6-months', label: 'Last 6 months' },
  { key: 'this-year', label: 'This year' },
  { key: 'last-year', label: 'Last year' },
  { key: 'all', label: 'All records' },
  { key: 'custom', label: 'Custom dates' },
];

/* Reports & Analytics screen period (2026-12-04): the same choices plus
   "Last 8 weeks" (the screen's default — the same 8 Monday-start weeks the
   Stock In vs Stock Out chart always showed). */
export const SCREEN_PERIOD_CHOICES = [
  { key: 'last-8-weeks', label: 'Last 8 weeks' },
  ...PERIOD_CHOICES,
];

/**
 * The dates of a quick choice. "Last 3 months" = this month and the 2
 * before it (same idea as the system's "last 12 months"). "All records"
 * has no start date: the server starts at the oldest record.
 * "Last 8 weeks" = this week (Monday start) and the 7 weeks before it.
 * @returns {{ from: string, to: string }}
 */
export function rangeForChoice(choice, today = shopTodayKey()) {
  const { year, month, day } = partsOf(today);
  switch (choice) {
    case 'last-8-weeks': {
      const date = new Date(Date.UTC(year, month - 1, day));
      const sinceMonday = (date.getUTCDay() + 6) % 7;
      date.setUTCDate(date.getUTCDate() - sinceMonday - 7 * 7);
      return { from: keyOf(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()), to: today };
    }
    case 'this-month': return { from: keyOf(year, month, 1), to: today };
    case 'last-month': {
      const from = monthStartBefore(year, month, 1);
      const p = partsOf(from);
      return { from, to: keyOf(p.year, p.month, lastDayOf(p.year, p.month)) };
    }
    case 'last-3-months': return { from: monthStartBefore(year, month, 2), to: today };
    case 'last-6-months': return { from: monthStartBefore(year, month, 5), to: today };
    case 'this-year': return { from: keyOf(year, 1, 1), to: today };
    case 'last-year': return { from: keyOf(year - 1, 1, 1), to: keyOf(year - 1, 12, 31) };
    case 'all': return { from: '', to: today };
    default: return { from: keyOf(year, month, 1), to: today };
  }
}

/** Problem with a custom period, or '' when it is fine. */
export function periodProblem({ from, to }, today = shopTodayKey()) {
  if (!to) return 'Choose the last day of the period.';
  if (to > today) return 'The period cannot end after today.';
  if (from && from > to) return 'The first day must be on or before the last day.';
  return '';
}

/** "Sep 1, 2026 – Nov 30, 2026", or "All records up to Dec 3, 2026". */
export function periodLabel({ from, to }) {
  if (!from) return `All records up to ${formatPeriodDate(to)}`;
  if (from === to) return formatPeriodDate(from);
  return `${formatPeriodDate(from)} – ${formatPeriodDate(to)}`;
}

/** For file names: "2026-09-01-to-2026-11-30" or "all-records-to-2026-12-03". */
export function periodFileTag({ from, to }) {
  return from ? `${from}-to-${to}` : `all-records-to-${to}`;
}

/** The query string for the server: "from=…&to=…" (no from = all records). */
export function periodQuery({ from, to }) {
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  params.set('to', to);
  return params.toString();
}

/* ===== REMEMBER THE LAST CHOICE (per report, this browser) ===== */
const storageKey = (key) => `ggg-export-period:${key}`;

/* choices / fallback (2026-12-04): the Reports screen uses its own list
   (with "Last 8 weeks") and opens on "Last 8 weeks". Exports are unchanged. */
export function loadPeriodChoice(key, { choices = PERIOD_CHOICES, fallback = 'this-month' } = {}) {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(key)) || 'null');
    if (saved && choices.some((choice) => choice.key === saved.choice)) return saved;
  } catch { /* nothing saved */ }
  return { choice: fallback };
}

export function savePeriodChoice(key, value) {
  try {
    // Quick choices are saved by name, so "This month" is still this month next time.
    const toSave = value.choice === 'custom' ? value : { choice: value.choice };
    localStorage.setItem(storageKey(key), JSON.stringify(toSave));
  } catch { /* storage may be off: just don't remember */ }
}
