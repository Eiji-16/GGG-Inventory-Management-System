import { Fragment, useState, useEffect, useLayoutEffect, useMemo, useId, useRef } from 'react';
import { PageToast } from '../../utils/toast';
import { createPortal } from 'react-dom';
import {
  X, ChevronRight, ChevronDown, Search, Package, Wallet,
  ShoppingBag, TrendingUp, Calculator, Hourglass, ArrowUpDown,
} from 'lucide-react';
import './reports.css';
import exportReportWorkbook, { printReportPdf } from '../../utils/exportReportWorkbook';
import { useCurrency } from '../../CurrencyContext';
import useFillToBottom from '../../utils/fillToBottom';
import { CountUpText } from '../../utils/countUp';
import MarqueeText from '../../utils/marqueeText';
import CustomSelect from '../Forecasting/CustomSelect';
import { usePagedRows, RowsFooter } from '../RowsPicker/RowsPicker';
import ExportMenu from '../ExportMenu/ExportMenu';
import {
  SCREEN_PERIOD_CHOICES, formatPeriodDate, periodFileTag, periodLabel,
  periodQuery, rangeForChoice, shopTodayKey,
} from '../../utils/exportPeriod';

/* ===== REPORTS & ANALYTICS: ONE OVERALL REPORT =====
   One page, no tabs. Reworked 2026-12-04 (approved mockup
   Reports-rework-mockup.html) on a 12-column grid:
     header : Export report (Excel or PDF → choose the dates)
     row 1  : Inventory Value (4) · Products · Units Sold · Forecast This Month · Aging Stock (2 each)
     row 2  : Stock In vs Stock Out chart (8) | Stock Health + Needs Reorder (4)
     row 3  : tabbed table (7) | Fast & Slow Moving (5)
   The whole screen shows the last 8 weeks (/api/reports?from=&to=), so
   every card, chart and table shows the same dates. The dates of a file are
   chosen inside the export (Export ▾ → Excel / PDF → time period window),
   like every other export in the system (2026-12-04, team). Every card still opens
   its full report in a pop-up with all of its rows and its own Export ▾.
   Role Access (Settings) still decides which reports a role can see: the
   server leaves hidden ones out of /api/reports, so their cards don't show. */

/* Status/urgency/confidence → badge colour. */
const BADGE = {
  'In Stock': 'r-badge-good', Healthy: 'r-badge-good', High: 'r-badge-good',
  'Low Stock': 'r-badge-bad', Critical: 'r-badge-bad', Low: 'r-badge-warn',
  'Out of Stock': 'r-badge-bad', 'Slow Mover': 'r-badge-bad',
  'Fast-Moving': 'r-badge-good', 'Slow-Moving': 'r-badge-bad',
  Aging: 'r-badge-warn', Watch: 'r-badge-warn', Medium: 'r-badge-warn', Unknown: 'r-badge-warn',
  'No Stock Records': 'r-badge-neutral',   // no Stock Control entries yet
  Overstock: 'r-badge-over',                // above its maximum level (2026-12-04)
};
/* Phone cards in the report pop-up (2026-11-16): shorter labels so they fit
   on one line, the status badge in the top-right corner, and Units Needed
   in bold gold when more than 0 (0 stays grey). Laptop tables and exports
   keep the full column names. */
const SHORT_LABEL = { 'Forecasted Demand': 'Forecast' };
/* ===== MAIN NUMBER OF EACH REPORT (2026-11-18) =====
   Shown in amber (like "Units Needed" on the Reorder List) so the value
   that matters most stands out in every row. */
const KEY_COLUMN = {
  stockSummary: (h) => h === 'Value',
  stockMovement: (h) => h === 'Net Change',
  topMoving: (h) => h === 'Units Sold',
  fastSlowMoving: (h) => h.startsWith('Units Sold'),
  autoCalculator: (h) => h === 'Result',
  inventoryAging: (h) => h === 'Days in Stock',
  reorderPoint: (h) => h.startsWith('Reorder Point'),
  categoryBreakdown: (h) => h === 'Inventory Value',
  stockHealth: (h) => h === 'Products',
  overstock: (h) => h === 'Over by',
  priceChanges: (h) => h === 'New Price',
};
/* ===== COLUMN ALIGNMENT (2026-12-03, panel: "Net change is not straight") =====
   Table rule: the first column and name/text columns stay left; number and
   status columns are centred, so values like "+12" and "−5" line up.
   Laptop only — phones show the rows as cards. */
const TEXT_COLUMNS = new Set(['Product', 'Category', 'Product ID', 'Formula', 'Demand Source', 'Computed By', 'Movement']);
const isCentredColumn = (header, index) => index > 0 && !TEXT_COLUMNS.has(header);
const cellClass = (header, cell, index, sectionKey) => {
  if (index === 0) return 'r-cell-first';
  if (typeof cell === 'string' && BADGE[cell]) return 'r-cell-badge';
  if (header === 'Units Needed') return Number(cell) > 0 ? 'r-cell-need' : 'r-cell-zero';
  if (KEY_COLUMN[sectionKey]?.(header)) return 'r-cell-key';
  return '';
};

/* ===== SEARCH + SORT HELPERS (2026-11-18) =====
   cellText: what a cell holds as plain text (lists join their names).
   sortValue: numbers ("$1,234.50", "48 (est.)", "+12", "7%") sort as numbers,
   dates (2026-11-18) and words sort A–Z; a list sorts by how many it holds. */
const cellText = (cell) => (Array.isArray(cell) ? cell.join(' ') : String(cell ?? ''));
const sortValue = (cell) => {
  if (Array.isArray(cell)) return cell.length;
  if (typeof cell === 'number') return cell;
  const text = String(cell ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text;
  const match = text.match(/^[^\d\-−+]{0,3}([-−+]?[\d,]*\.?\d+)/);
  if (match) return Number(match[1].replace(/,/g, '').replace('−', '-'));
  return text.toLowerCase();
};
const isBlank = (value) => value === '' || value === '—';
const compareCells = (a, b, dir = 1) => {
  const av = sortValue(a);
  const bv = sortValue(b);
  if (isBlank(av) || isBlank(bv)) return isBlank(av) - isBlank(bv);   // "—" always last
  if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
  if (typeof av === 'number') return -1;   // numbers before words
  if (typeof bv === 'number') return 1;
  return String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' }) * dir;
};
const Badge = ({ label, text }) => (
  <span className={`r-badge ${BADGE[label] || 'r-badge-warn'}`}><span className="r-dot" />{text || label}</span>
);
/* Shorter status words for the small table on the page (2026-12-04), so the
   badge fits its column. The pop-up and the exports keep the full words. */
const SHORT_BADGE = { 'No Stock Records': 'No records' };

/* Shared empty/loading row. */
const EmptyRow = ({ cols, text }) => (
  <tr><td colSpan={cols} style={{ textAlign: 'center', padding: '18px', color: 'var(--text-muted, #888)' }}>{text}</td></tr>
);

const sumBy = (rows, key) => rows.reduce((total, row) => total + (Number(row[key]) || 0), 0);

/* Hover data for one week / month of the Stock In vs Stock Out chart. */
const weekTip = (r, grouping) => `${grouping === 'month' ? r.period : `Week of ${r.period}`}\nStock In: +${Number(r.in).toLocaleString()}\nStock Out: −${Number(r.out).toLocaleString()}\nNet change: ${r.in - r.out >= 0 ? '+' : '−'}${Math.abs(r.in - r.out).toLocaleString()}`;

/* A card or chart that opens its report when clicked (or Enter / Space). */
const clickableProps = (onOpen, label) => (onOpen ? {
  role: 'button',
  tabIndex: 0,
  'aria-label': `Open ${label}`,
  onClick: onOpen,
  onKeyDown: (event) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(); }
  },
} : {});

/* Buttons inside a clickable card (Area / Bar, Fast / Slow, tabs) change
   the card only; they don't open the report. */
const stopOpen = (handler) => (event) => { event.stopPropagation(); handler?.(event); };

/* ===== SCREEN PERIOD (2026-12-04) =====
   The screen always shows the last 8 weeks (no period chip: the team moved
   the dates into the export window). Exports from this page open their
   time period window with "Last 8 weeks" first, so the file can match the
   screen, and every other choice is still there. */
const SCREEN_CHOICE = 'last-8-weeks';
const EXPORT_PERIOD_PROPS = { periodChoices: SCREEN_PERIOD_CHOICES, periodFallback: SCREEN_CHOICE };

/* Short words for card subtitles: "last 8 weeks", "this month", "all records",
   or the dates for a custom period. */
function periodWords(choice, range) {
  const quick = SCREEN_PERIOD_CHOICES.find((item) => item.key === choice && item.key !== 'custom');
  if (quick) return quick.label.charAt(0).toLowerCase() + quick.label.slice(1);
  return periodLabel(range);
}

/* Short dates: "Oct 12 – Dec 4, 2026" (year once when both days are in the
   same year), "From Mar 3, 2025" for all records. */
function shortDates({ from, to }, allRecords = false) {
  if (!from || !to) return '';
  if (allRecords) return `From ${formatPeriodDate(from)}`;
  if (from === to) return formatPeriodDate(to);
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  return sameYear
    ? `${formatPeriodDate(from).replace(/, \d{4}$/, '')} – ${formatPeriodDate(to)}`
    : `${formatPeriodDate(from)} – ${formatPeriodDate(to)}`;
}

/* "2026-10-20" → "2026-10-19". */
function dayBefore(key) {
  const [year, month, day] = String(key).split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day - 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

/* "Oct 13, 2026" → "Oct 13" (chart labels; the hover box keeps the year). */
const shortLabel = (text) => String(text || '').replace(/, \d{4}$/, '');

/* 1200 → "1.2k" for the chart's side numbers. */
function shortNumber(n) {
  const abs = Math.abs(n);
  if (abs >= 1e6) return `${+(n / 1e6).toFixed(1)}M`;
  if (abs >= 1e4) return `${Math.round(n / 1e3)}k`;
  if (abs >= 1e3) return `${+(n / 1e3).toFixed(1)}k`;
  return String(Math.round(n));
}

/* Round chart top: 4–5 lines with whole-number steps (1, 2, 2.5, 5 × 10ⁿ). */
function niceScale(max) {
  if (!(max > 0)) return { top: 4, step: 1 };
  const raw = max / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw));
  return { top: step * Math.ceil(max / step), step };
}

/* Smooth line through the points that never swings past them (so it never
   dips below zero between two weeks). Monotone cubic, Fritsch–Carlson. */
function smoothPath(points) {
  const n = points.length;
  if (n === 0) return '';
  if (n === 1) return `M${points[0].x},${points[0].y}`;
  const dx = [];
  const slope = [];
  for (let i = 0; i < n - 1; i += 1) {
    dx[i] = points[i + 1].x - points[i].x || 1;
    slope[i] = (points[i + 1].y - points[i].y) / dx[i];
  }
  const tangent = [slope[0]];
  for (let i = 1; i < n - 1; i += 1) tangent[i] = slope[i - 1] * slope[i] <= 0 ? 0 : (slope[i - 1] + slope[i]) / 2;
  tangent[n - 1] = slope[n - 2];
  for (let i = 0; i < n - 1; i += 1) {
    if (slope[i] === 0) { tangent[i] = 0; tangent[i + 1] = 0; continue; }
    const a = tangent[i] / slope[i];
    const b = tangent[i + 1] / slope[i];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      tangent[i] = t * a * slope[i];
      tangent[i + 1] = t * b * slope[i];
    }
  }
  let d = `M${points[0].x.toFixed(1)},${points[0].y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i += 1) {
    const third = dx[i] / 3;
    d += ` C${(points[i].x + third).toFixed(1)},${(points[i].y + tangent[i] * third).toFixed(1)} ${(points[i + 1].x - third).toFixed(1)},${(points[i + 1].y - tangent[i + 1] * third).toFixed(1)} ${points[i + 1].x.toFixed(1)},${points[i + 1].y.toFixed(1)}`;
  }
  return d;
}

/* ===== SIZE OF A BOX =====
   Charts are drawn at their real size (no stretching), so lines, dots and
   text stay crisp at every screen size. clientWidth/Height are page pixels
   (Settings → font size zoom already taken out). */
function useBoxSize() {
  const [node, setNode] = useState(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    if (!node) return undefined;
    const measure = () => setSize((old) => (
      old.width === node.clientWidth && old.height === node.clientHeight
        ? old
        : { width: node.clientWidth, height: node.clientHeight }
    ));
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  return [setNode, size];
}

/* Wide laptop layout (the page fills the screen): lists show as many rows as
   fit their card. Narrower screens: the page scrolls and lists show a fixed
   number of rows. Same width as the CSS (reports.css: REPORTS REWORK). */
const FILL_MEDIA = '(min-width: 1181px)';
function useWideLayout() {
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && Boolean(window.matchMedia?.(FILL_MEDIA).matches));
  useEffect(() => {
    const query = window.matchMedia?.(FILL_MEDIA);
    if (!query) return undefined;
    const update = () => setWide(query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []);
  return wide;
}
function useFitCount(rowHeight, { min = 1, max = 20, fallback = 6, reserve = 0 } = {}) {
  const [ref, size] = useBoxSize();
  const wide = useWideLayout();
  const count = wide && size.height > 0
    ? Math.max(min, Math.min(max, Math.floor((size.height - reserve) / rowHeight)))
    : fallback;
  return [ref, count];
}

/* Card title row: title, small note, extra controls, "View ›". */
function CardHead({ title, note, children, onOpen, openLabel = 'View' }) {
  return (
    <div className="rr-card-head">
      <h3>{title}</h3>
      {note ? <small className="rr-card-note">{note}</small> : null}
      <span className="rr-sp" />
      {children}
      {onOpen && <span className="rr-open" aria-hidden="true">{openLabel} <ChevronRight size={12} /></span>}
    </div>
  );
}

/* Two-option switch inside a card (Area / Bar, Fast / Slow). */
function MiniToggle({ value, options, onChange, label }) {
  return (
    <div className="rr-toggle" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={value === option.value ? 'is-on' : undefined}
          aria-pressed={value === option.value}
          onClick={stopOpen(() => onChange(option.value))}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/* ===== KPI CARDS ===== */
function KpiCard({ card, loading, onOpen, span, reportTitle }) {
  return (
    <div
      className={`rr-card rr-kpi rr-tone-${card.tone}${onOpen ? ' rr-clickable' : ''}`}
      style={{ '--span': span }}
      title={onOpen ? `Click to open the ${reportTitle || 'report'}` : undefined}
      {...clickableProps(onOpen, reportTitle || card.label)}
    >
      <div className="rr-kpi-top">
        <span className="rr-ico" aria-hidden="true"><card.Icon size={14} strokeWidth={2} /></span>
        <span className="rr-kpi-label">{card.label}</span>
      </div>
      <div className="rr-kpi-value"><MarqueeText>{loading ? '…' : <CountUpText text={card.value} />}</MarqueeText></div>
      <div className="rr-kpi-sub" title={card.sub}>{card.sub}</div>
    </div>
  );
}

/* Inventory Value: the value at the end of each week (or month) of the
   period, worked out from the Stock Summary of the period:
     value at the start = stock at the start × unit cost (priced products)
     then every stock entry (Stock In, Stock Out, corrections) × unit cost.
   The last point equals the card's value. Unit cost = the latest Stock In
   price up to the period's last day, so the change shows stock going up or
   down, not price changes. */
function buildValueTrend(report) {
  const summary = report?.stockSummary;
  const period = report?.period;
  if (!summary || !period || !Array.isArray(summary.entries)) return { points: [], changes: 0, change: null };
  const keyOf = (row) => row.productId ?? row.product;
  const cost = new Map();
  let value = 0;
  (summary.rows || []).forEach((row) => {
    if (row.unitCost == null) return;
    const unitCost = Number(row.unitCost) || 0;
    cost.set(keyOf(row), unitCost);
    value += (Number(row.openingStock) || 0) * unitCost;
  });
  const startValue = value;
  const buckets = report.stockMovement?.rows || [];
  const grouping = report.stockMovement?.grouping;
  const ends = buckets.length
    ? buckets.map((bucket, index) => (buckets[index + 1] ? dayBefore(buckets[index + 1].weekStart) : period.to))
    : [period.to];
  const entries = [...summary.entries].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const points = [{ label: `Start of the period · ${formatPeriodDate(period.from)}`, value: startValue }];
  let next = 0;
  ends.forEach((end, index) => {
    while (next < entries.length && entries[next].date <= end) {
      const unitCost = cost.get(keyOf(entries[next]));
      if (unitCost != null) value += unitCost * (Number(entries[next].change) || 0);
      next += 1;
    }
    const bucket = buckets[index];
    points.push({
      label: bucket ? (grouping === 'month' ? `End of ${bucket.period}` : `End of the week of ${bucket.period}`) : formatPeriodDate(end),
      value,
    });
  });
  const endValue = Number(summary.kpis?.inventoryValue ?? value);
  const changes = points.reduce((count, point, index) => (index > 0 && Math.abs(point.value - points[index - 1].value) >= 0.005 ? count + 1 : count), 0);
  return { points, changes, change: startValue > 0 ? ((endValue - startValue) / startValue) * 100 : null, startValue };
}

function ValueSparkline({ points, formatCurrency }) {
  const gradientId = `rr-spark-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [boxRef, { width, height }] = useBoxSize();
  const n = points.length;
  const values = points.map((p) => p.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const up = n < 2 || values[n - 1] >= values[0];
  const x = (i) => 2 + (n > 1 ? (i / (n - 1)) * (width - 4) : (width - 4) / 2);
  const y = (v) => (span ? 5 + (1 - (v - min) / span) * (height - 10) : height / 2);
  const coords = points.map((p, i) => ({ x: x(i), y: y(p.value) }));
  const line = smoothPath(coords);
  const step = n > 1 ? (width - 4) / (n - 1) : width;
  return (
    <div className={`rr-spark ${up ? 'is-up' : 'is-down'}`} ref={boxRef} aria-hidden={n < 2 ? 'true' : undefined}>
      {n >= 2 && width > 0 && height > 0 && (
        <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Inventory value through the period">
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" className="rr-spark-stop" stopOpacity="0.32" />
              <stop offset="1" className="rr-spark-stop" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={`${line} L${coords[n - 1].x.toFixed(1)},${height} L${coords[0].x.toFixed(1)},${height} Z`} fill={`url(#${gradientId})`} />
          <path d={line} className="rr-spark-line" />
          {points.map((p, i) => (
            <g key={p.label} className="rr-spark-point">
              <rect x={coords[i].x - step / 2} y="0" width={step} height={height} className="rr-hit" data-tip={`${p.label}\nInventory value: ${formatCurrency(p.value)}`} />
              <circle cx={coords[i].x} cy={coords[i].y} r="3" />
            </g>
          ))}
        </svg>
      )}
    </div>
  );
}

function InventoryValueCard({ kpis, trend, loading, onOpen, span, formatCurrency, period }) {
  const change = trend.change;
  const changeText = change == null ? '' : `${change >= 0 ? '+' : '−'}${Math.abs(change).toFixed(1)}%`;
  return (
    <div
      className={`rr-card rr-kpi rr-hero rr-tone-good${onOpen ? ' rr-clickable' : ''}`}
      style={{ '--span': span }}
      title={onOpen ? 'Click to open the Stock Summary' : undefined}
      {...clickableProps(onOpen, 'Stock Summary')}
    >
      <div className="rr-hero-main">
        <div className="rr-kpi-top">
          <span className="rr-ico" aria-hidden="true"><Wallet size={14} strokeWidth={2} /></span>
          <span className="rr-kpi-label">Inventory Value</span>
        </div>
        {/* The change badge sits right after the number (inside the same
            sliding box, so a very long value still never pushes it out). */}
        <div className="rr-kpi-value rr-hero-value">
          <MarqueeText>
            {loading ? '…' : <CountUpText text={formatCurrency(kpis.inventoryValue)} />}
            {!loading && change != null && (
              <span
                className={`rr-badge ${change >= 0 ? 'is-up' : 'is-down'}`}
                data-tip={`${changeText} since ${formatPeriodDate(period?.from)}\nValue at the start: ${formatCurrency(trend.startValue)}\nSame prices at the start and the end, so this shows stock going up or down.`}
              >
                {changeText}
              </span>
            )}
          </MarqueeText>
        </div>
        <div className="rr-kpi-sub">
          each price batch at its own price{kpis.unpricedProducts ? ` · ${kpis.unpricedProducts} without a price` : ''}
        </div>
      </div>
      {/* A line that changed only once looks flat-then-jump (2026-12-04, polish): show it from 2 changes up. */}
      <ValueSparkline points={loading || trend.changes < 2 ? [] : trend.points} formatCurrency={formatCurrency} />
    </div>
  );
}

/* ===== CHART: Stock In vs Stock Out (Area / Bar), drawn in plain SVG ===== */
function StockMovementChart({ rows, type: chosenType, grouping }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  // A period with one week (or month) only is drawn as bars: an area needs
  // at least two points.
  const type = rows.length < 2 ? 'bar' : chosenType;
  const [boxRef, { width, height }] = useBoxSize();
  const n = rows.length;
  const pad = { top: 10, right: 8, bottom: 22, left: 36 };
  const innerW = Math.max(1, width - pad.left - pad.right);
  const innerH = Math.max(1, height - pad.top - pad.bottom);
  const base = pad.top + innerH;
  const { top, step } = niceScale(Math.max(0, ...rows.map((r) => Math.max(Number(r.in) || 0, Number(r.out) || 0))));
  const ticks = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticks.push(v);
  const y = (v) => base - ((Number(v) || 0) / top) * innerH;
  const band = innerW / Math.max(1, n);
  const x = type === 'bar'
    ? (i) => pad.left + band * (i + 0.5)
    : (i) => pad.left + (n > 1 ? (i / (n - 1)) * innerW : innerW / 2);
  const hitWidth = type === 'bar' || n < 2 ? band : innerW / (n - 1);
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(innerW / 64))));
  const anchor = (i) => {
    if (type === 'bar' || n < 2) return 'middle';
    if (i === 0) return 'start';
    if (i === n - 1) return 'end';
    return 'middle';
  };
  const inPoints = rows.map((r, i) => ({ x: x(i), y: y(r.in) }));
  const outPoints = rows.map((r, i) => ({ x: x(i), y: y(r.out) }));
  const inLine = smoothPath(inPoints);
  const outLine = smoothPath(outPoints);
  const close = n > 1 ? ` L${x(n - 1).toFixed(1)},${base} L${x(0).toFixed(1)},${base} Z` : '';
  const barWidth = Math.max(3, Math.min(18, band * 0.3));
  const barGap = Math.min(4, band * 0.06);

  return (
    <div className="rr-plot" ref={boxRef}>
      {width > 0 && height > 0 && (
        <svg className={`rr-chart is-${type}${n === 1 ? ' is-single' : ''}`} width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Stock In and Stock Out chart">
          <defs>
            <linearGradient id={`${id}-in`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" className="rr-stop-in" stopOpacity="0.38" />
              <stop offset="1" className="rr-stop-in" stopOpacity="0.02" />
            </linearGradient>
            <linearGradient id={`${id}-out`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" className="rr-stop-out" stopOpacity="0.32" />
              <stop offset="1" className="rr-stop-out" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          {ticks.map((v) => (
            <g key={v} className="rr-grid-line">
              <line x1={pad.left} x2={width - pad.right} y1={y(v)} y2={y(v)} />
              <text x={pad.left - 8} y={y(v)} dy="0.32em" textAnchor="end">{shortNumber(v)}</text>
            </g>
          ))}
          {type === 'area' && n > 1 && (
            <>
              <path d={`${inLine}${close}`} fill={`url(#${id}-in)`} className="rr-area" />
              <path d={`${outLine}${close}`} fill={`url(#${id}-out)`} className="rr-area" />
              <path d={inLine} className="rr-line is-in" />
              <path d={outLine} className="rr-line is-out" />
            </>
          )}
          {rows.map((r, i) => {
            const inH = base - y(r.in);
            const outH = base - y(r.out);
            return (
              <g key={r.weekStart || i} className="rr-week">
                <rect className="rr-hit" x={x(i) - hitWidth / 2} y={pad.top} width={hitWidth} height={innerH} data-tip={weekTip(r, grouping)} />
                {type === 'bar' ? (
                  <>
                    <rect className="rr-bar is-in" x={x(i) - barGap / 2 - barWidth} y={base - (r.in > 0 ? Math.max(2, inH) : 0)} width={barWidth} height={r.in > 0 ? Math.max(2, inH) : 0} rx={Math.min(3, barWidth / 2)} />
                    <rect className="rr-bar is-out" x={x(i) + barGap / 2} y={base - (r.out > 0 ? Math.max(2, outH) : 0)} width={barWidth} height={r.out > 0 ? Math.max(2, outH) : 0} rx={Math.min(3, barWidth / 2)} />
                  </>
                ) : (
                  <>
                    <line className="rr-guide" x1={x(i)} x2={x(i)} y1={pad.top} y2={base} />
                    <circle className="rr-dot is-in" cx={x(i)} cy={y(r.in)} r={n > 1 ? 3 : 4} />
                    <circle className="rr-dot is-out" cx={x(i)} cy={y(r.out)} r={n > 1 ? 3 : 4} />
                  </>
                )}
                {i % every === 0 && (
                  <text className="rr-x-label" x={x(i)} y={height - 6} textAnchor={anchor(i)}>{shortLabel(r.period)}</text>
                )}
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

function MovementCard({ rows, grouping, loading, onOpen, periodText, dates, span }) {
  const [type, setType] = useState('area');
  const totalIn = sumBy(rows, 'in');
  const totalOut = sumBy(rows, 'out');
  const net = totalIn - totalOut;
  return (
    <div className={`rr-card rr-cell rr-movement${onOpen ? ' rr-clickable' : ''}`} style={{ '--span': span }} {...clickableProps(onOpen, 'Stock Movement report')}>
      <CardHead title="Stock In vs Stock Out" note={`${periodText}${dates ? ` · ${dates}` : ''}`} onOpen={onOpen} openLabel="View report">
        <MiniToggle value={type} onChange={setType} label="Chart type" options={[{ value: 'area', label: 'Area' }, { value: 'bar', label: 'Bar' }]} />
      </CardHead>
      {rows.length === 0 ? (
        <div className={`rr-empty rr-plot${loading ? ' ui-loading' : ''}`}>{loading ? 'Loading…' : 'No stock movement in this period.'}</div>
      ) : (
        <StockMovementChart key={type} rows={rows} type={type} grouping={grouping} />
      )}
      <div className="rr-legend">
        <span><b className="is-in" />Stock In · {totalIn.toLocaleString()}</span>
        <span><b className="is-out" />Stock Out · {totalOut.toLocaleString()}</span>
        <span>Net change <strong className={net >= 0 ? 'is-up' : 'is-down'}>{net >= 0 ? '+' : '−'}{Math.abs(net).toLocaleString()}</strong></span>
      </div>
    </div>
  );
}

/* ===== CARD: Stock Health (donut + counts) ===== */
const HEALTH_PARTS = [
  { key: 'good', status: 'In Stock', label: 'In stock' },
  // Overstock = in stock but above the maximum level (2026-12-04). It still
  // counts in the "in stock" %, so the % matches the Dashboard.
  { key: 'over', status: 'Overstock', label: 'Overstock', optional: true },
  { key: 'warn', status: 'Low Stock', label: 'Low' },
  { key: 'crit', status: 'Critical', label: 'Critical' },
  { key: 'bad', status: 'Out of Stock', label: 'Out' },
  { key: 'none', status: 'No Stock Records', label: 'No records', optional: true },
];
const RING = 15.9155;   // circle with a length of 100, so a share in % is its length

/* ===== STOCK CHANGES (2026-12-04, team) =====
   Every stock entry of the period, oldest first, with its marks:
     Price ↑/↓ old → new — differs from the previous entry of the same type
                          (Stock In with Stock In, Stock Out with Stock Out)
     Edited             — changed after it was recorded (old → new, who)
     Correction         — a count correction
   Same rules as the product's Movement History in Stock Control. */
function entryChanges(report, formatCurrency) {
  const entries = report?.stockSummary?.entries || [];
  const editsById = new Map();
  (report?.stockSummary?.edits || []).forEach((edit) => {
    if (!edit.movementId) return;
    if (!editsById.has(edit.movementId)) editsById.set(edit.movementId, []);
    editsById.get(edit.movementId).push(edit);
  });
  const show = (field, value) => {
    if (value === null || value === undefined || value === '') return '—';
    return field === 'Unit price' ? formatCurrency(Number(value)) : String(value);
  };
  const ordered = [...entries].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.id || 0) - (b.id || 0)));
  // 2026-12-04 (polish): the server sends each product's last price before
  // the period, so the first entry of the period can show a price change too.
  const before = report?.stockSummary?.lastPrices || {};
  const lastPrice = new Map();
  const marks = new Map();
  const priceRows = [];   // the Price Changes report
  let priceChanges = 0;
  let edited = 0;
  ordered.forEach((entry) => {
    const list = [];
    if ((entry.type === 'Stock In' || entry.type === 'Stock Out') && entry.unitPrice != null && Number(entry.unitPrice) > 0) {
      const key = `${entry.productId || entry.product}|${entry.type}`;
      const previous = lastPrice.has(key)
        ? lastPrice.get(key)
        : (before[entry.productId]?.[entry.type === 'Stock In' ? 'in' : 'out'] ?? null);
      if (previous != null && Math.abs(previous - entry.unitPrice) >= 0.005) {
        const up = entry.unitPrice > previous;
        list.push({ kind: up ? 'price-up' : 'price-down', text: `Price ${up ? '↑' : '↓'} ${formatCurrency(previous)} → ${formatCurrency(entry.unitPrice)}` });
        priceChanges += 1;
        priceRows.push({ date: entry.date, id: entry.id, productId: entry.productId, product: entry.product, type: entry.type, from: previous, to: Number(entry.unitPrice), how: 'New price', by: entry.recordedBy || '' });
      }
      lastPrice.set(key, Number(entry.unitPrice));
    }
    if (entry.type === 'Correction') list.push({ kind: 'correction', text: 'Correction' });
    const edits = editsById.get(entry.id);
    if (edits) {
      edited += 1;
      list.push({
        kind: 'edited',
        text: edits.length > 1 ? `Edited ×${edits.length}` : 'Edited',
        tip: edits.map((edit) => `${(edit.changes || []).map((c) => `${c.field} ${show(c.field, c.from)} → ${show(c.field, c.to)}`).join(', ') || 'Updated'}${edit.by ? `, by ${edit.by}` : ''}`).join('\n'),
      });
    }
    marks.set(entry.id, list);
  });
  // Unit prices edited after they were recorded (stock.edit activity log).
  const typeById = new Map(entries.map((entry) => [entry.id, entry.type]));
  (report?.stockSummary?.edits || []).forEach((edit) => {
    (edit.changes || []).filter((change) => change.field === 'Unit price').forEach((change) => {
      const from = change.from === null || change.from === '' || change.from === undefined ? null : Number(change.from);
      const to = change.to === null || change.to === '' || change.to === undefined ? null : Number(change.to);
      if (from === to) return;
      priceRows.push({
        date: shopDateOf(edit.at),
        id: edit.movementId,
        productId: edit.productId,
        product: edit.product || '—',
        type: typeById.get(edit.movementId) || '',
        from,
        to,
        how: 'Edited',
        by: edit.by || '',
      });
    });
  });
  priceRows.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (b.id || 0) - (a.id || 0)));   // newest first
  return { ordered, marks, priceChanges, edited, priceRows };
}

/* "2026-12-04T07:40:00Z" → the shop's date "2026-12-04" (Asia/Manila). */
function shopDateOf(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso).slice(0, 10);
  return date.toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
}

/* Price Changes report cells (2026-12-04, polish). */
const PRICE_TYPE = { 'Stock In': 'Stock In (buying)', 'Stock Out': 'Stock Out (selling)' };
function priceChangeText(from, to) {
  if (from == null || to == null || !(from > 0)) return '—';
  const pct = ((to - from) / from) * 100;
  return `${pct >= 0 ? '↑' : '↓'} ${Math.abs(pct).toFixed(1)}%`;
}

/* ===== KPI: Stock Health (small interactive donut; click = full report) ===== */
function StockHealthKpi({ rows, onOpen, span }) {
  const total = rows.length;
  const parts = HEALTH_PARTS.map((part) => ({ ...part, value: rows.filter((r) => r.status === part.status).length }));
  const healthy = total ? Math.round(((parts[0].value + parts[1].value) / total) * 100) : 0;
  const shown = parts.filter((p) => p.value > 0);
  const gap = shown.length > 1 ? 1.2 : 0;
  let start = 0;
  const segments = shown.map((part) => {
    const share = (part.value / total) * 100;
    const segment = { ...part, start: start + gap / 2, length: Math.max(0.6, share - gap) };
    start += share;
    return segment;
  });
  const tip = (p) => `${p.label}\n${p.value.toLocaleString()} of ${total.toLocaleString()} products (${total ? Math.round((p.value / total) * 100) : 0}%)`;
  return (
    <div
      className={`rr-card rr-kpi rr-health-kpi${onOpen ? ' rr-clickable' : ''}`}
      style={{ '--span': span }}
      title={onOpen ? 'Click to open the Stock Health report' : undefined}
      {...clickableProps(onOpen, 'Stock Health report')}
    >
      <div className="rr-health-kpi-body">
        <svg className="rr-donut rr-donut-sm" viewBox="0 0 42 42" role="img" aria-label={`${healthy}% of products in stock`}>
          <circle className="rr-donut-track" cx="21" cy="21" r={RING} />
          {segments.map((seg) => (
            <circle
              key={seg.key}
              className={`rr-donut-seg is-${seg.key}`}
              cx="21"
              cy="21"
              r={RING}
              strokeDasharray={`${seg.length} ${100 - seg.length}`}
              strokeDashoffset={-seg.start}
              transform="rotate(-90 21 21)"
              data-tip={tip(seg)}
            />
          ))}
          <text className="rr-donut-value" x="21" y="23.6" textAnchor="middle">{healthy}%</text>
        </svg>
        <div className="rr-health-kpi-text">
          <div className="rr-kpi-top"><span className="rr-kpi-label">Stock Health</span></div>
          <div className="rr-health-kpi-legend">
            {parts.filter((p) => !p.optional || p.value > 0).map((p) => (
              <span key={p.key} data-tip={tip(p)}><i className={`is-${p.key}`} />{p.value.toLocaleString()}</span>
            ))}
          </div>
          <div className="rr-kpi-sub" title={`${healthy}% of ${total.toLocaleString()} products are in stock`}>{total.toLocaleString()} product{total === 1 ? '' : 's'}</div>
        </div>
      </div>
    </div>
  );
}

/* ===== CARD: Stock Changes (every movement with its changes) ===== */
function StockChangesCard({ report, formatCurrency, onOpen, onOpenPrices, periodText, span }) {
  const [show, setShow] = useState('all');
  const [listRef, fit] = useFitCount(43, { min: 3, max: 14, fallback: 6 });
  const { ordered, marks, priceChanges, edited } = useMemo(() => entryChanges(report, formatCurrency), [report, formatCurrency]);
  const newestFirst = [...ordered].reverse();
  const list = show === 'all' ? newestFirst : newestFirst.filter((entry) => (marks.get(entry.id) || []).length > 0);
  const rows = list.slice(0, fit);
  return (
    <div className={`rr-card rr-cell rr-changes${onOpen ? ' rr-clickable' : ''}`} style={{ '--span': span }} {...clickableProps(onOpen, 'Stock Entries in the Period')}>
      <CardHead title="Stock Changes" note={periodText} onOpen={onOpen}>
        <MiniToggle value={show} onChange={setShow} label="Show all entries or only changes" options={[{ value: 'all', label: 'All' }, { value: 'marked', label: 'Changes' }]} />
      </CardHead>
      <div className="rr-changes-sum">
        <span><b>{ordered.length.toLocaleString()}</b> entries</span>
        {onOpenPrices ? (
          <button type="button" className="rr-sum-link is-price" onClick={stopOpen(onOpenPrices)} title="Open the Price Changes report">
            <b>{priceChanges.toLocaleString()}</b> price change{priceChanges === 1 ? '' : 's'}
          </button>
        ) : (
          <span className="is-price"><b>{priceChanges.toLocaleString()}</b> price change{priceChanges === 1 ? '' : 's'}</span>
        )}
        <span className="is-edit"><b>{edited.toLocaleString()}</b> edited</span>
      </div>
      <div className="rr-rows" ref={listRef}>
        {rows.length === 0 ? (
          <p className="rr-empty-line">{show === 'all' ? 'No stock entries in the last 8 weeks.' : 'No price changes or edits in the last 8 weeks.'}</p>
        ) : rows.map((entry, index) => {
          const entryMarks = marks.get(entry.id) || [];
          const [firstMark, ...moreMarks] = entryMarks;
          const sign = entry.change >= 0 ? '+' : '−';
          return (
            <div
              key={entry.id || `${entry.product}-${entry.date}-${entry.change}`}
              className={`rr-change-row${entryMarks.length ? ' is-marked' : ''}`}
              style={{ '--i': index }}
              data-tip={`${entry.product}\n${entry.type} ${sign}${Math.abs(entry.change)} on ${formatPeriodDate(entry.date)}${entry.unitPrice != null ? ` at ${formatCurrency(entry.unitPrice)} each` : ''}\nStock after: ${entry.stockAfter}${entry.recordedBy ? `\nRecorded by ${entry.recordedBy}` : ''}${entryMarks.length ? `\n${entryMarks.map((m) => m.tip || m.text).join('\n')}` : ''}`}
            >
              <span className={`rr-change-qty ${entry.change >= 0 ? 'is-in' : 'is-out'}`}>{sign}{Math.abs(entry.change).toLocaleString()}</span>
              <span className="rr-change-main">
                <span className="rr-change-name">{entry.product}</span>
                {/* One line: type · date · price, then at most one mark (+N; hover shows all). */}
                <span className="rr-change-sub">
                  <span className="rr-change-sub-text">
                    {entry.type} · {shortLabel(formatPeriodDate(entry.date))}{entry.unitPrice != null && entry.type !== 'Correction' ? ` · ${formatCurrency(entry.unitPrice)}` : ''}
                  </span>
                  {firstMark && <span className={`rr-chg rr-chg--${firstMark.kind}`}>{firstMark.text}</span>}
                  {moreMarks.length > 0 && <span className="rr-chg rr-chg--more">+{moreMarks.length}</span>}
                </span>
              </span>
            </div>
          );
        })}
      </div>
      <div className="rr-foot">
        <span>{list.length ? `Showing ${rows.length.toLocaleString()} of ${list.length.toLocaleString()} · newest first` : 'Nothing to show'}</span>
        {/* 2026-12-05 (team): "View all" removed — the card itself and "View ›" open the report. */}
      </div>
    </div>
  );
}

/* ===== CARD: Fast & Slow Moving (bars, switch Fast / Slow) ===== */
function MoversCard({ fastSlow, loading, onOpen, periodText, span }) {
  const [side, setSide] = useState('fast');
  const [listRef, fit] = useFitCount(30, { min: 3, max: 10, fallback: 5 });
  const items = (side === 'fast' ? fastSlow.fast : fastSlow.slow) || [];
  const shown = items.slice(0, fit);
  const max = Math.max(1, ...shown.map((item) => Number(item.unitsSold) || 0));
  return (
    <div className={`rr-card rr-cell rr-movers${onOpen ? ' rr-clickable' : ''}`} style={{ '--span': span }} {...clickableProps(onOpen, 'Fast & Slow Moving Products report')}>
      <CardHead title="Fast & Slow Moving" note={periodText}>
        <MiniToggle value={side} onChange={setSide} label="Fast or slow moving" options={[{ value: 'fast', label: 'Fast' }, { value: 'slow', label: 'Slow' }]} />
      </CardHead>
      <div className="rr-rows" ref={listRef}>
        {shown.length === 0 ? (
          <p className="rr-empty-line">{loading ? 'Loading…' : side === 'fast' ? 'No sales in this period.' : 'No slow-moving products in stock.'}</p>
        ) : shown.map((item, index) => (
          <div
            key={item.productId || item.product}
            style={{ '--i': index }}
            className="rr-bar-row rr-mover-row"
            data-tip={`${item.product}\n${Number(item.unitsSold).toLocaleString()} units sold${item.category && item.category !== '—' ? `\n${item.category}` : ''}${item.stock != null ? `\n${Number(item.stock).toLocaleString()} in stock` : ''}`}
          >
            <span className="rr-bar-name">{item.product}</span>
            <span className="rr-track"><b className={side === 'fast' ? 'is-accent' : 'is-bad'} style={{ width: `${Math.max(3, ((Number(item.unitsSold) || 0) / max) * 100)}%` }} /></span>
            <strong className="rr-bar-value">{Number(item.unitsSold).toLocaleString()}</strong>
          </div>
        ))}
      </div>
      <div className="rr-foot">
        <span>Units sold · Stock Out + Past Sales</span>
        {/* 2026-12-05 (team): "View report" removed — click the card to open the report. */}
      </div>
    </div>
  );
}

/* ===== CARD: tabbed table (first rows of four reports) =====
   Stock Summary · Inventory Aging · By Category · Order Quantity
   Calculations. "Open the full report" opens the pop-up with every row. */
function buildTableTabs(report, sectionByKey, formatCurrency, isToday) {
  const tabs = [];
  const summaryRows = report?.stockSummary?.rows || [];
  if (report?.stockSummary) {
    const rows = [...summaryRows].sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || String(a.product).localeCompare(String(b.product)));
    tabs.push({
      key: 'stockSummary',
      label: 'Stock Summary',
      reportKey: 'stockSummary',
      note: 'highest value first',
      headers: ['Product', 'Category', isToday ? 'Stock' : 'Stock at End', 'Value', 'Status'],
      rows: rows.map((r) => [r.product, r.category, Number(r.stock).toLocaleString(), r.value != null ? formatCurrency(r.value) : '—', r.status]),
    });
  }
  if (report?.inventoryAging) {
    const categoryOf = new Map(summaryRows.map((r) => [r.productId ?? r.product, r.category]));
    tabs.push({
      key: 'inventoryAging',
      label: 'Inventory Aging',
      reportKey: 'inventoryAging',
      note: 'oldest first',
      headers: ['Product', 'Category', 'Days in Stock', 'Stock', 'Status'],
      rows: (report.inventoryAging.rows || []).map((r) => [
        r.product,
        categoryOf.get(r.productId ?? r.product) || '—',
        r.daysInStock == null ? '—' : `${r.daysInStock}${r.ageEstimated ? ' (est.)' : ''}`,
        Number(r.stock).toLocaleString(),
        r.status,
      ]),
    });
  }
  const reorder = sectionByKey.get('reorderPoint');
  if (reorder) {
    tabs.push({ key: 'reorderPoint', label: 'Needs Reorder', reportKey: 'reorderPoint', note: 'lowest stock first', headers: reorder.headers, rows: reorder.rows });
  }
  const overstock = sectionByKey.get('overstock');
  if (overstock) {
    tabs.push({ key: 'overstock', label: 'Overstock', reportKey: 'overstock', note: 'most over first', headers: overstock.headers, rows: overstock.rows });
  }
  // Phase 12 (2026-12-05): at-risk stock from the PDF's last slide.
  const atRisk = sectionByKey.get('inventoryKpis');
  if (atRisk) {
    tabs.push({
      key: 'inventoryKpis',
      label: 'At-Risk Stock',
      reportKey: 'inventoryKpis',
      note: 'aging and slow first',
      headers: ['Product', 'Days', 'Sold', 'Sell-Through', 'Status'],
      rows: atRisk.rows.map((r) => [r[0], r[3], r[4], r[5], r[7]]),
    });
  }
  const prices = sectionByKey.get('priceChanges');
  if (prices) {
    tabs.push({
      key: 'priceChanges',
      label: 'Price Changes',
      reportKey: 'priceChanges',
      note: 'newest first',
      headers: ['Product', 'Date', 'Price', 'Change', 'How'],
      rows: (prices.priceRows || []).map((r) => [
        r.product,
        shortLabel(formatPeriodDate(r.date)),
        `${r.from != null ? formatCurrency(r.from) : '—'} → ${r.to != null ? formatCurrency(r.to) : '—'}`,
        priceChangeText(r.from, r.to),
        r.how === 'Edited' ? 'Edited' : (r.type === 'Stock In' ? 'Buying' : 'Selling'),
      ]),
    });
  }
  const category = sectionByKey.get('categoryBreakdown');
  if (category) {
    tabs.push({ key: 'categoryBreakdown', label: 'By Category', reportKey: 'categoryBreakdown', note: 'most products first', headers: category.headers, rows: category.rows });
  }
  const calculations = sectionByKey.get('autoCalculator');
  if (calculations) {
    const pick = [0, 7, 4, 5, 6];   // Product, Date Computed, Annual Demand, Result, Computed By
    tabs.push({
      key: 'autoCalculator',
      label: 'Order Quantity Calculations',
      reportKey: 'autoCalculator',
      note: 'newest first',
      headers: pick.map((i) => calculations.headers[i]),
      rows: calculations.rows.map((row) => pick.map((i) => row[i])),
    });
  }
  return tabs.filter((tab) => !REMOVED_TABLE_TABS.has(tab.key));
}

/* 2026-12-05 (team: "remove what is already in the KPI cards"): these tabs
   repeated a card — Inventory Aging (Aging Stock card), Needs Reorder and
   Overstock (Stock Health donut), Price Changes (Stock Changes card →
   "N price changes"). Their reports stay: open them from those cards or
   the Export report file. */
const REMOVED_TABLE_TABS = new Set(['inventoryAging', 'reorderPoint', 'overstock', 'priceChanges']);

/* Short column titles for the small table (2026-12-04, polish): long ones
   were cut ("ANNUAL DEMA…"). Hover shows the full title; the pop-up and
   the exports keep the full titles. */
const SHORT_HEADER = {
  'Annual Demand': 'Per Year',
  'Date Computed': 'Date',
  'Computed By': 'By',
  'Reorder Point (Low at)': 'Low at',
  'Critical at': 'Critical',
  'Days in Stock': 'Days',
  'Inventory Value': 'Value',
  'Units in Stock': 'Units',
  'Low / Critical / Out': 'Need Action',
  'Days of Stock': 'Days Left',
  'Current Stock': 'Stock',
  'Stock at End': 'Stock',
};
const shortHeader = (header) => {
  if (SHORT_HEADER[header]) return SHORT_HEADER[header];
  return /^Stock on /.test(header) ? 'Stock' : header;
};

function TableCard({ tabs, activeKey, onPick, sectionByKey, onOpenReport, canExport, loading, span }) {
  const [bodyRef, fit] = useFitCount(37, { min: 3, max: 14, fallback: 6, reserve: 36 });
  const tab = tabs.find((item) => item.key === activeKey) || tabs[0];
  const section = sectionByKey.get(tab.reportKey);
  const shown = tab.rows.slice(0, fit);
  return (
    <div className="rr-card rr-cell rr-table-card" style={{ '--span': span }}>
      <div className="rr-tabs" role="tablist" aria-label="Report tables">
        {tabs.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={item.key === tab.key}
            className={item.key === tab.key ? 'is-on' : undefined}
            onClick={() => onPick(item.key)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="rr-table-body" ref={bodyRef} role="tabpanel">
        <table className={`rr-table is-${tab.key}`}>
          <thead>
            <tr>{tab.headers.map((header) => <th key={header} title={header}>{shortHeader(header)}</th>)}</tr>
          </thead>
          <tbody>
            {shown.length === 0 ? (
              <tr><td colSpan={tab.headers.length} className="rr-table-empty">{loading ? 'Loading…' : (section?.emptyText || 'No rows in this period.')}</td></tr>
            ) : shown.map((row, rowIndex) => (
              <tr key={`${row[0]}-${rowIndex}`} style={{ '--i': rowIndex }}>
                {row.map((cell, cellIndex) => (
                  <td key={cellIndex} data-label={shortHeader(tab.headers[cellIndex])} title={typeof cell === 'string' && !BADGE[cell] ? cell : undefined}>
                    {BADGE[cell] ? <Badge label={cell} text={SHORT_BADGE[cell]} /> : <span className="rr-cell-text">{cell}</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="rr-foot">
        <span>
          {tab.rows.length ? `Showing ${shown.length.toLocaleString()} of ${tab.rows.length.toLocaleString()} · ${tab.note}` : 'No rows'}
        </span>
        <span className="rr-foot-actions">
          {section && (
            <button type="button" className="rr-link" onClick={() => onOpenReport(tab.reportKey)}>
              Open the full report <ChevronRight size={12} />
            </button>
          )}
          {canExport && section && <SectionExport section={section} className="rr-mini-export" />}
        </span>
      </div>
    </div>
  );
}

/* KPI widths on the 12-column grid. All five cards: 4 / 2 / 2 / 2 / 2 (the
   approved mockup). When Role Access hides some, the rest share the row. */
function kpiSpans(hasHero, count) {
  if (hasHero) return ({ 4: [4, 2, 2, 2, 2], 3: [6, 2, 2, 2], 2: [4, 4, 4], 1: [6, 6], 0: [12] })[count] || [4, ...Array(count).fill(2)];
  return Array(count).fill(({ 4: 3, 3: 4, 2: 6, 1: 12 })[count] || 3);
}

/* ===== PRICE BATCHES (2026-12-04, team) =====
   "5 at $12.00 · 8 at $15.00": the units left in each Stock In price batch
   (oldest sold first). Sales: "10 at $12.00 · 4 at $15.00". */
const batchText = (lots, formatCurrency) => (lots || [])
  .filter((lot) => Number(lot.qty) > 0)
  .map((lot) => `${Number(lot.qty).toLocaleString()} at ${lot.price != null ? formatCurrency(lot.price) : 'no price'}`)
  .join(' · ') || '—';
const soldText = (list, formatCurrency) => (list || [])
  .filter((item) => Number(item.units) > 0)
  .map((item) => `${Number(item.units).toLocaleString()} at ${item.price != null ? formatCurrency(item.price) : 'no price'}`)
  .join(' · ') || '—';

/* ===== SECTIONS (the same rows go on screen and into the export) ===== */
/* "Being replaced by 12th Gen Board · Sales trending down" (2026-12-04). */
function overstockNote(r) {
  return [
    // 2026-12-08: the forecast behind the maximum (Sir Lester's case), so the number can be explained.
    r.forecastMonthly != null ? `Forecast ${Number(r.forecastMonthly).toLocaleString()} a month` : null,
    r.replacedBy ? `Being replaced by ${r.replacedBy}` : null,
    r.trendingDown ? 'Sales trending down' : null,
  ].filter(Boolean).join(' · ') || '—';
}

/* One line with the PDF's KPIs (2026-12-05, Phase 12). */
function kpiSummaryText(k, formatCurrency) {
  return [
    `Inventory turnover ${k.turnover != null ? `${k.turnover}×` : '—'}`,
    `Sell-through ${k.sellThrough != null ? `${k.sellThrough}%` : '—'}`,
    `Cost per unit ${k.costPerUnit != null ? formatCurrency(k.costPerUnit) : '—'}`,
    `Aging over 90 days ${k.agingOver90Pct != null ? `${k.agingOver90Pct}%` : '—'}`,
    `${Number(k.atRisk || 0)} at risk`,
  ].join(' · ');
}

function buildSections(report, formatCurrency) {
  const sections = [];
  const add = (key, title, note, headers, rows, emptyText) => sections.push({ key, title, note, headers, rows, emptyText });
  /* Export with a time period (2026-12-03, panel): the server sends
     report.period and the reports for that period; headings and notes say so. */
  const period = report?.period || null;
  const span = period ? periodLabel({ from: period.from, to: period.to }) : '';
  const endDay = period ? formatPeriodDate(period.to) : '';
  const signedNumber = (n) => `${Number(n) > 0 ? '+' : ''}${Number(n) || 0}`;

  if (report?.stockSummary && period) {
    add('stockSummary', 'Stock Summary', `Stock of every product from ${span}: stock at the start, Stock In, Stock Out, corrections and stock at the end. Each Stock In price is its own batch (oldest units sold first); Value = the batches left on ${endDay} × their own prices. Status is on ${endDay} (today's safety stock settings).`,
      ['Product', 'Category', 'Stock at Start', 'Stock In', 'Stock Out', 'Corrections', 'Stock at End', 'Price Batches', 'Value', 'Status'],
      (report.stockSummary.rows || []).map((r) => [
        r.product, r.category, r.openingStock, r.stockIn, r.stockOut, signedNumber(r.corrections), r.stock,
        batchText(r.lots, formatCurrency),
        r.value != null ? formatCurrency(r.value) : '—',
        r.status,
      ]), 'No products found.');
    /* 2026-12-05 (team: "remove a less important column, the pop-up is too wide"):
       the pop-up hides Category (the Excel / PDF files keep it). */
    sections[sections.length - 1].screenHide = ['Category'];
    /* Second table (2026-12-03, team request): one row per stock entry in the
       period, so a product shows once for each date it moved. */
    const changeInfo = entryChanges(report, formatCurrency);
    const { marks } = changeInfo;
    add('stockEntries', 'Stock Entries in the Period', `Every stock entry from ${span}, products A–Z then date, with its own unit price. Change = price changed from the previous entry of the same type, edited after it was recorded, or a count correction. Stock After starts from the stock at the start of the period.`,
      ['Product', 'Date', 'Type', 'Qty', 'Unit Price', 'Stock After', 'Change'],
      (report.stockSummary.entries || []).map((e) => [
        e.product, formatPeriodDate(e.date), e.type, signedNumber(e.change),
        e.unitPrice != null ? formatCurrency(e.unitPrice) : '—',
        e.stockAfter,
        (marks.get(e.id) || []).map((m) => m.text).join(' · ') || '—',
      ]),
      'No stock entries in this period.');
    /* Price Changes (2026-12-04, polish — team request): every price change
       of the period, new prices and edited prices. */
    const { priceRows } = changeInfo;
    add('priceChanges', 'Price Changes', `Every price change from ${span}: a Stock In (buying) or Stock Out (selling) price that differs from the product's previous entry of the same type (the first entry of the period is compared with the last price before it), and unit prices edited after they were recorded.`,
      ['Product', 'Date', 'Type', 'Old Price', 'New Price', 'Change', 'How', 'Recorded By'],
      priceRows.map((r) => [
        r.product,
        formatPeriodDate(r.date),
        PRICE_TYPE[r.type] || r.type || '—',
        r.from != null ? formatCurrency(r.from) : '—',
        r.to != null ? formatCurrency(r.to) : '—',
        priceChangeText(r.from, r.to),
        r.how,
        r.by || '—',
      ]),
      'No price changes in this period.');
    sections[sections.length - 1].priceRows = priceRows;
  } else if (report?.stockSummary) {
    add('stockSummary', 'Stock Summary', 'Current stock, value and status of every product. Each Stock In price is its own batch (oldest units sold first); Value = each batch × its own price.',
      ['Product', 'Category', 'Stock', 'Price Batches', 'Value', 'Status'],
      (report.stockSummary.rows || []).map((r) => [
        r.product, r.category, r.stock,
        batchText(r.lots, formatCurrency),
        r.value != null ? formatCurrency(r.value) : '—',
        r.status,
      ]), 'No products found.');
  }
  if (report?.stockMovement) {
    const byMonth = report.stockMovement.grouping === 'month';
    add('stockMovement', 'Stock Movement', period
      ? `Units in and out per ${byMonth ? 'month' : 'week (Monday start)'} from ${span}. Corrections are not included.`
      : 'Units in and out per week (last 8 weeks, Monday start). Corrections are not included.',
      [byMonth ? 'Month' : 'Week of', 'Stock In', 'Stock Out', 'Net Change'],
      (report.stockMovement.rows || []).map((r) => [r.period, r.in, r.out, `${r.net >= 0 ? '+' : ''}${r.net}`]),
      period ? 'No movements in this period.' : 'No movements recorded yet.');
  }
  if (report?.topMoving) {
    /* 2026-11-17: last 12 months, Stock Out + Past Sales (like the Dashboard).
       Sales with no saved price are valued at the product's latest price and
       "Price Used" says which, so a product with a price never shows $0. */
    const priceUsed = (r) => {
      if (r.value == null) return 'No price yet';
      if (!r.estimateFrom) return 'Saved on each sale';
      const label = r.estimateFrom === 'selling' ? 'Last selling price' : 'Stock In price';
      return r.recordedValue > 0
        ? `Saved price + ${label.toLowerCase()} ${formatCurrency(r.estimatePrice)} for ${Number(r.estimatedUnits).toLocaleString()} units`
        : `${label} ${formatCurrency(r.estimatePrice)}`;
    };
    add('topMoving', 'Top Moving Products',
      `${period ? `Units sold from ${span}` : 'Units sold in the last 12 months'} (Stock Out + Past Sales). Sales Value = units × the price saved on each sale; units with no saved price (and Past Sales) use the product's latest selling price, or its Stock In price if it was never sold with a price. "Price Used" shows which.`,
      ['Rank', 'Product', 'Units Sold', 'Sold at Each Price', 'Sales Value', 'Price Used'],
      (report.topMoving.rows || []).map((r) => [
        r.rank, `${r.product}${r.deleted ? ' (deleted)' : ''}`, r.unitsSold,
        soldText(r.soldAtPrices, formatCurrency),
        r.value != null ? formatCurrency(r.value) : '—',
        priceUsed(r),
      ]),
      period ? 'No sales in this period.' : 'No sales recorded in the last 12 months.');
  }
  if (report?.fastSlowMoving) {
    const days = report.fastSlowMoving.windowDays || 90;
    add('fastSlowMoving', 'Fast & Slow Moving Products', period
      ? `Units sold (Stock Out + Past Sales) from ${span} (${days} days). Stock at End = stock on ${endDay}.`
      : `Units sold (Stock Out + Past Sales) in the last ${days} days.`,
      ['Movement', 'Rank', 'Product', 'Category', `Units Sold (${days} days)`, period ? 'Stock at End' : 'Current Stock'],
      (report.fastSlowMoving.rows || []).map((r) => [r.movement, r.rank, r.product, r.category, r.unitsSold, r.stock]),
      'No products to rank yet.');
  }
  /* Formula = the forecast formula chosen for each product in Forecasting
     (Phase 9; Weighted Moving Average unless another was picked). */
  // 2026-12-05 (client's PDF): + the demand profile and whether the profile or a person chose it.
  const PROFILE_NAMES = { steady: 'Steady', jumpy: 'Jumpy', trending_up: 'Trending up', trending_down: 'Trending down', seasonal: 'Seasonal', new: 'New' };
  const formulaText = (r) => {
    const base = `${r.formula || 'Weighted Moving Average'}${r.fallback ? ' (same months last year)' : ''}`;
    const profile = PROFILE_NAMES[r.profile];
    const who = r.formulaSource === 'auto' ? 'automatic' : r.formulaSource === 'manual' ? 'chosen by hand' : '';
    return [base, [profile, who].filter(Boolean).join(', ')].filter(Boolean).join(' · ');
  };
  if (report?.demandForecast && period) {
    add('demandForecast', 'Demand Forecast Summary', `This month's forecast (it always looks ahead): each product's formula (picked automatically from its demand profile — Steady / Jumpy → average of all past months, Trending → trend line, Seasonal → seasonality index, New → similar product — unless one was chosen by hand in Forecasting) plus any active seasonal event. Units Sold in Period = Stock Out + Past Sales from ${span}. Units Needed = safety stock + sales during the lead time + this month's forecast − current stock.`,
      ['Product', 'Current Stock', 'Units Sold in Period', 'Forecasted Demand', 'Formula', 'Units Needed', 'Confidence'],
      (report.demandForecast.rows || []).map((r) => [
        r.product, r.currentStock, r.unitsSoldInPeriod ?? 0,
        `${r.forecastedDemand}${r.adjustmentPct ? ` (${r.adjustmentPct > 0 ? '+' : ''}${r.adjustmentPct}%)` : ''}`,
        formulaText(r),
        r.suggestedReorder, r.confidence,
      ]), 'No completed month of sales yet — record Stock Out in Stock Control or add Past Sales in Forecasting.');
  } else if (report?.demandForecast) {
    add('demandForecast', 'Demand Forecast Summary', "This month's forecast: each product's formula (picked automatically from its demand profile — Steady / Jumpy → average of all past months, Trending → trend line, Seasonal → seasonality index, New → similar product — unless one was chosen by hand in Forecasting) plus any active seasonal event. Units Needed = safety stock + sales during the lead time + this month's forecast − current stock (a guide; the Economic Order Quantity is in the calculator).",
      ['Product', 'Current Stock', 'Forecasted Demand', 'Formula', 'Units Needed', 'Confidence'],
      (report.demandForecast.rows || []).map((r) => [
        r.product, r.currentStock,
        `${r.forecastedDemand}${r.adjustmentPct ? ` (${r.adjustmentPct > 0 ? '+' : ''}${r.adjustmentPct}%)` : ''}`,
        formulaText(r),
        r.suggestedReorder, r.confidence,
      ]), 'No completed month of sales yet — record Stock Out in Stock Control or add Past Sales in Forecasting.');
  }
  if (report?.autoCalculator) {
    const calcTotal = Number(report.autoCalculator.total ?? (report.autoCalculator.rows || []).length);
    const calcShown = (report.autoCalculator.rows || []).length;
    add('autoCalculator', 'Economic Order Quantity Calculator Summary',
      period ? `Every Economic Order Quantity calculation made from ${span}.`
      : calcTotal > calcShown
        ? `The newest ${calcShown} of ${calcTotal.toLocaleString()} Economic Order Quantity calculations.`
        : 'Every Economic Order Quantity calculation logged to date.',
      ['Product', 'Product ID', 'Formula', 'Demand Source', 'Annual Demand', 'Result', 'Computed By', 'Date Computed'],
      (report.autoCalculator.rows || []).map((r) => [
        r.product || '—', r.productId || '—',
        r.formula === 'EOQ' ? 'Economic Order Quantity' : r.formula,
        r.demandSource === 'forecast' ? 'Forecast' : 'Historical',
        r.annualDemand != null ? `${Number(r.annualDemand).toLocaleString('en-PH')} units/year` : '—',
        r.result != null
          ? `${r.formula === 'EOQ'
            ? (r.recommendedOrderQuantity ?? Math.round(Number(r.result))).toLocaleString('en-PH')
            : r.result} ${r.unit || ''}`.trim()
          : '—',
        r.by || '—', r.date,
      ]), period ? 'No calculations in this period.' : 'No calculations logged yet — use the Economic Order Quantity Calculator.');
  }
  if (report?.inventoryAging) {
    add('inventoryAging', 'Inventory Aging Report', `${period ? `On ${endDay}: days since the latest Stock In up to that day` : 'Days since the latest Stock In'} (estimated from the creation date if there is none). Over 60 days = Aging, over 120 = Slow Mover.`,
      ['Product', 'Days in Stock', 'Stock Level', 'Status'],
      (report.inventoryAging.rows || []).map((r) => [
        r.product,
        r.daysInStock == null ? '—' : `${r.daysInStock}${r.ageEstimated ? ' (est.)' : ''}`,
        r.stock, r.status,
      ]), period ? `No stock on hand on ${endDay}.` : 'No stock on hand to age.');
  }
  if (report?.reorderPoint) {
    add('reorderPoint', 'Reorder Point Report', period
      ? `Products at or below their reorder point on ${endDay} (safety stock + daily sales × lead time, today's settings).`
      : 'Products at or below their reorder point (safety stock + daily sales × lead time).',
      ['Product', period ? `Stock on ${endDay}` : 'Current Stock', 'Reorder Point (Low at)', 'Critical at', 'Urgency'],
      (report.reorderPoint.rows || []).map((r) => [
        r.product, r.currentStock, `${r.reorderPoint}${r.mode === 'manual' ? ' (manual)' : r.mode === 'default' ? ' (default)' : ''}`, r.criticalPoint ?? '—', r.urgency,
      ]), period ? `All products were above their reorder point on ${endDay}.` : 'All products are above their reorder point.');
  }
  /* ===== OVERSTOCK (2026-12-04, panel revision 3.1 — Sir Lester) =====
     Products above their maximum level, made from the Stock Summary rows
     (the server works out the maximum, days of stock and the notes). */
  if (report?.stockSummary) {
    const over = (report.stockSummary.rows || [])
      .filter((r) => r.status === 'Overstock')
      .sort((a, b) => (b.overBy || 0) - (a.overBy || 0) || String(a.product).localeCompare(String(b.product)));
    add('overstock', 'Overstock Report', `Products above their maximum level${period ? ` on ${endDay}` : ''}. Maximum = safety stock + daily sales × (lead time + days between purchases), never below the reorder point, or the maximum typed in the Safety Stock Policy. Daily sales = next month's forecast ÷ days in the month (the 12-month average when there is no forecast). Days of Stock = stock ÷ daily sales.`,
      ['Product', period ? `Stock on ${endDay}` : 'Stock', 'Maximum', 'Over by', 'Days of Stock', 'Note'],
      over.map((r) => [
        r.product,
        Number(r.stock).toLocaleString(),
        `${Number(r.maximum).toLocaleString()}${r.maximumMode === 'manual' ? ' (typed)' : ''}`,
        `+${Number(r.overBy || 0).toLocaleString()}`,
        r.daysOfStock != null ? `about ${Math.round(r.daysOfStock).toLocaleString()} days` : '—',
        overstockNote(r),
      ]),
      period ? `No product was above its maximum level on ${endDay}.` : 'No product is above its maximum level.');
  }
  /* ===== INVENTORY KPIs (2026-12-05, Phase 12 — last slide of the PDF) =====
     The server works out every number (price batches, First In, First Out):
     turnover, sell-through, cost per unit, aging over 90 days, at-risk table. */
  if (report?.inventoryKpis) {
    const k = report.inventoryKpis.kpis || {};
    const b = report.inventoryKpis.agingBuckets || {};
    const when = period ? ` (${span})` : '';
    add('inventoryKpis', 'Inventory KPIs and At-Risk Stock',
      `${kpiSummaryText(k, formatCurrency)}${when}. Inventory turnover = cost of goods sold ÷ average stock value (cost of goods sold = stock value at the start + cost of Stock In − stock value at the end). Sell-through = units sold ÷ (units at the start + units received). Cost per unit = cost of Stock In ÷ units received. Aging = value of the batches older than 90 days ÷ total value (0–30 days ${formatCurrency(b['0-30'] || 0)} · 31–60 ${formatCurrency(b['31-60'] || 0)} · 61–90 ${formatCurrency(b['61-90'] || 0)} · over 90 ${formatCurrency(b['90+'] || 0)}). Status: Aging stock = oldest batch over 90 days; Slow moving = sell-through below 20%.`,
      ['Product', 'Category', period ? `Stock on ${endDay}` : 'Stock', 'Oldest Batch (days)', 'Units Sold', 'Sell-Through', 'Value', 'Status'],
      (report.inventoryKpis.rows || []).map((r) => [
        r.product, r.category,
        Number(r.stock).toLocaleString(),
        r.ageDays,
        Number(r.sold).toLocaleString(),
        r.sellThrough != null ? `${r.sellThrough}%` : '—',
        r.value != null ? formatCurrency(r.value) : '—',
        r.status,
      ]),
      period ? `No stock on hand on ${endDay}.` : 'No stock on hand.');
    add('sellThroughByCategory', 'Sell-Through by Category',
      `Units sold ÷ (units at the start + units received) for each category${when}.`,
      ['Category', 'Units Sold', 'Units Available', 'Sell-Through'],
      (report.inventoryKpis.byCategory || []).map((c) => [
        c.category, Number(c.sold).toLocaleString(), Number(c.available).toLocaleString(),
        c.sellThrough != null ? `${c.sellThrough}%` : '—',
      ]),
      'No products found.');
  }
  /* Two extra views made from the Stock Summary rows, so every card on the
     page opens a different report. */
  if (report?.stockSummary) {
    const rows = report.stockSummary.rows || [];

    // Products by Category: one row per category.
    const byCategory = new Map();
    rows.forEach((r) => {
      const key = r.category && r.category !== '—' ? r.category : 'No category';
      const entry = byCategory.get(key) || { products: 0, units: 0, value: 0, unpriced: 0, attention: 0 };
      entry.products += 1;
      entry.units += Number(r.stock) || 0;
      if (r.value != null) entry.value += Number(r.value) || 0; else if (Number(r.stock) > 0) entry.unpriced += 1;
      if (['Low Stock', 'Critical', 'Out of Stock'].includes(r.status)) entry.attention += 1;
      byCategory.set(key, entry);
    });
    add('categoryBreakdown', 'Products by Category', `How many products, units and how much stock value each category holds${period ? ` on ${endDay}` : ''}.`,
      ['Category', 'Products', 'Units in Stock', 'Inventory Value', 'Low / Critical / Out'],
      [...byCategory.entries()]
        .sort((a, b) => b[1].products - a[1].products || a[0].localeCompare(b[0]))
        .map(([category, e]) => [
          category, e.products, e.units.toLocaleString(),
          `${formatCurrency(e.value)}${e.unpriced ? ` (${e.unpriced} without a price)` : ''}`,
          e.attention,
        ]),
      'No products found.');

    // Stock Health: products grouped by stock status.
    const order = ['Out of Stock', 'Critical', 'Low Stock', 'In Stock', 'Overstock', 'No Stock Records'];
    const total = rows.length || 1;
    add('stockHealth', 'Stock Health', `Products grouped by stock status${period ? ` on ${endDay}` : ''}: how many are in stock, above their maximum (Overstock), low, critical or out of stock.`,
      ['Status', 'Products', 'Share of Products', 'Units in Stock', 'Products in this Status'],
      order
        .map((status) => [status, rows.filter((r) => r.status === status)])
        .filter(([, list]) => list.length > 0)
        .map(([status, list]) => [
          status, list.length, `${Math.round((list.length / total) * 100)}%`,
          sumBy(list, 'stock').toLocaleString(),
          list.map((r) => r.product),   // shown as chips in the pop-up
        ]),
      'No products found.');
  }
  return sections;
}

/* ===== SUMMARY CARDS (each opens a report) =====
   2026-12-04: the screen shows Products, Units Sold, Forecast This Month and
   Aging Stock beside the big Inventory Value card; the export summary still
   uses the first five. periodText = the screen's period ("last 8 weeks"). */
function buildCards(report, formatCurrency, periodText = '') {
  const cards = [];
  const kpis = report?.stockSummary?.kpis;
  if (kpis) {
    const rows = report.stockSummary.rows || [];
    const categories = new Set(rows.map((r) => (r.category && r.category !== '—' ? r.category : 'No category'))).size;
    cards.push({ key: 'products', report: 'categoryBreakdown', Icon: Package, tone: 'gold', label: 'Products', value: Number(kpis.productCount || 0).toLocaleString(), sub: `${categories} categor${categories === 1 ? 'y' : 'ies'} · ${Number(kpis.totalStock || 0).toLocaleString()} units` });
    cards.push({
      key: 'value',
      report: 'stockSummary',
      Icon: Wallet,
      tone: 'good',
      label: 'Inventory Value',
      value: formatCurrency(kpis.inventoryValue),
      sub: `each price batch at its own price${kpis.unpricedProducts ? ` · ${kpis.unpricedProducts} without a price` : ''}`,
    });
  }
  if (report?.topMoving) {
    const rows = report.topMoving.rows || [];
    cards.push({ key: 'sold', report: 'topMoving', Icon: ShoppingBag, tone: 'violet', label: 'Units Sold', value: sumBy(rows, 'unitsSold').toLocaleString(), sub: `${periodText || 'last 12 months'} · ${rows.length.toLocaleString()} product${rows.length === 1 ? '' : 's'}` });
  }
  if (report?.demandForecast) {
    const rows = report.demandForecast.rows || [];
    cards.push({ key: 'forecast', report: 'demandForecast', Icon: TrendingUp, tone: 'blue', label: 'Forecast This Month', value: Math.round(sumBy(rows, 'forecastedDemand')).toLocaleString(), sub: `units · ${rows.length.toLocaleString()} product${rows.length === 1 ? '' : 's'}` });
  }
  if (report?.autoCalculator) {
    const rows = report.autoCalculator.rows || [];
    // All calculations, not only the 50 newest shown in the table (2026-11-17).
    const total = Number(report.autoCalculator.total ?? rows.length);
    cards.push({ key: 'eoq', report: 'autoCalculator', Icon: Calculator, tone: 'violet', label: 'Order Quantity Calculations', value: total.toLocaleString(), sub: 'Economic Order Quantity results logged' });
  }
  if (report?.inventoryAging) {
    const rows = report.inventoryAging.rows || [];
    const aging = rows.filter((r) => r.status === 'Aging' || r.status === 'Slow Mover').length;
    // 2026-12-04 (team): when nothing is over 60 days, say how old the oldest is.
    const oldest = Math.max(-1, ...rows.map((r) => (r.daysInStock == null ? -1 : Number(r.daysInStock))));
    const sub = aging === 0 && oldest >= 0
      ? `oldest item: ${oldest.toLocaleString()} day${oldest === 1 ? '' : 's'}`
      : `over 60 days · of ${rows.length.toLocaleString()} in stock`;
    cards.push({ key: 'aging', report: 'inventoryAging', Icon: Hourglass, tone: 'warn', label: 'Aging Stock', value: aging.toLocaleString(), sub });
  }
  return cards;
}

/* ===== EXPORT HELPERS (one report, or all of them) ===== */
const toExportSection = (section) => ({
  title: section.title,
  headers: section.headers,
  rows: section.rows.map((row) => row.map((cell) => (
    cell == null ? '' : Array.isArray(cell) ? cell.join(', ') : cell
  ))),
});

async function exportExcel({ title, subtitle, fileName, sections, summary, scope, period = '' }) {
  const exportSections = sections.map(toExportSection);
  await exportReportWorkbook({
    title,
    subtitle,
    fileName,
    sections: exportSections,
    summary,
    scope,
    period,
    note: exportSections.every((s) => s.rows.length === 0) ? 'No report rows were available at the time of export.' : '',
    columnWidths: Array.from({ length: Math.max(1, ...exportSections.map((s) => s.headers.length)) }, () => 24),
  });
}

function exportPdf({ title, subtitle, sections, summary, scope, period = '', targetWindow = null }) {
  const exportSections = sections.map(toExportSection);
  const opened = printReportPdf({
    title,
    subtitle,
    summary,
    sections: exportSections,
    scope,
    period,
    targetWindow,
    note: exportSections.every((s) => s.rows.length === 0) ? 'No report rows were available at the time of export.' : '',
  });
  if (!opened) throw new Error('Allow pop-ups for this site to export the PDF.');
}

const fileNameOf = (title) => title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/* ===== EXPORT WITH A TIME PERIOD (2026-12-03, panel revisions 1.3 / 1.4) =====
   The server builds the reports for the chosen period, so the totals in the
   file match the period (nothing is only filtered on screen).
   Products by Category and Stock Health are made from the Stock Summary. */
const SOURCE_SECTION = { categoryBreakdown: 'stockSummary', stockHealth: 'stockSummary', stockEntries: 'stockSummary', overstock: 'stockSummary', priceChanges: 'stockSummary', sellThroughByCategory: 'inventoryKpis' };
const PERIOD_NOTE = {
  priceChanges: 'Every new or edited price in the period (buying and selling), with the old and the new price.',
  stockEntries: 'One row per stock entry in the period, with its unit price and what changed (price, edit, correction).',
  stockSummary: 'Table 1: one row per product (stock at the start, Stock In, Stock Out, stock on the last day). Table 2: one row per stock entry in the period, so a product repeats for each date it moved.',
  categoryBreakdown: 'Uses each product\'s stock on the last day of the period.',
  stockHealth: 'Uses each product\'s stock on the last day of the period.',
  overstock: 'Lists the products that were above their maximum level on the last day of the period (today\'s settings).',
  reorderPoint: 'Lists the products that were at or below their reorder point on the last day of the period.',
  inventoryAging: 'Ages the stock each product had on the last day of the period.',
  inventoryKpis: 'Turnover, sell-through and cost per unit use the whole period; aging and the at-risk table use the stock on the last day.',
  sellThroughByCategory: 'Units sold in the period ÷ (units at the start + units received in the period).',
  demandForecast: 'The forecast always looks ahead (this month). The file adds the units sold in the period.',
};
const DEFAULT_PERIOD_NOTE = 'Only the records inside the period go into the file.';

async function fetchReportsForPeriod(period, sectionKeys = null) {
  const query = `${periodQuery(period)}${sectionKeys ? `&sections=${sectionKeys.join(',')}` : ''}`;
  const response = await fetch(`/api/reports?${query}`, { headers: { Accept: 'application/json' }, cache: 'no-store' });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const firstError = body?.errors ? Object.values(body.errors).flat()[0] : null;
    throw new Error(firstError || body?.message || `Could not load the report (${response.status}).`);
  }
  return body;
}

async function saveReportFile(format, options, printTab) {
  if (format === 'pdf') exportPdf({ ...options, targetWindow: printTab });
  else await exportExcel(options);
}

/* ===== EXPORT ONE REPORT =====
   Export ▾ → Excel or PDF → choose the time period → the server builds
   this report for that period (2026-12-03, panel). Used by the report
   pop-up and by the tabbed table on the page (2026-12-04). */
function SectionExport({ section, className = 'r-export-btn' }) {
  const { formatCurrency } = useCurrency();
  const exportForPeriod = async (format, chosen, printTab) => {
    const data = await fetchReportsForPeriod(chosen, [SOURCE_SECTION[section.key] || section.key]);
    const all = buildSections(data, formatCurrency);
    const built = all.find((item) => item.key === section.key);
    if (!built) throw new Error('This report is not available for your role.');
    // Stock Summary carries its second table: one row per entry date.
    const fileSections = section.key === 'stockSummary'
      ? [built, ...all.filter((item) => item.key === 'stockEntries')]
      : [built];
    const label = periodLabel(data.period || chosen);
    await saveReportFile(format, {
      title: section.title,
      subtitle: built.note,
      fileName: `${fileNameOf(section.title)}-${periodFileTag(chosen)}`,
      sections: fileSections,
      summary: [{ label: 'Period', value: label }, { label: 'Records', value: built.rows.length }],
      scope: `Period: ${label}.`,
      period: label,
    }, printTab);
  };
  return (
    <ExportMenu
      className={className}
      periodKey={`report-${section.key}`}
      reportName={section.title}
      periodNote={PERIOD_NOTE[section.key] || DEFAULT_PERIOD_NOTE}
      pdfInNewTab
      onExport={exportForPeriod}
      {...EXPORT_PERIOD_PROPS}
    />
  );
}

/* ===== POP-UP: one report with all of its rows and its own export ===== */
/* ===== LONG NAME LISTS (2026-11-10) =====
   Stock Health can hold thousands of product names. The row shows a chevron
   and "View details"; the list opens under the row: a search box, then the
   names A–Z, one per line, in a bordered box that scrolls when long. */
const byName = (a, b) => String(a).localeCompare(String(b), undefined, { sensitivity: 'base', numeric: true });

function ListPanel({ items, label }) {
  const [query, setQuery] = useState('');
  const sorted = useMemo(() => [...items].sort(byName), [items]);
  const needle = query.trim().toLowerCase();
  const shown = needle ? sorted.filter((name) => String(name).toLowerCase().includes(needle)) : sorted;
  return (
    <div className="r-list-panel">
      <div className="r-list-panel-head">
        <span className="r-list-search-wrap">
        <Search size={15} className="r-list-search-icon" aria-hidden="true" />
        <input
          type="search"
          className="r-list-search"
          placeholder={`Search ${label ? `${label.toLowerCase()} ` : ''}products…`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label={`Search ${label || ''} products`}
          autoFocus
        />
        </span>
        <span className="r-list-count">
          {needle ? `${shown.length.toLocaleString()} of ${sorted.length.toLocaleString()}` : `${sorted.length.toLocaleString()} products`} · A–Z
        </span>
      </div>
      {shown.length === 0 ? (
        <p className="r-list-empty">No product matches “{query.trim()}”.</p>
      ) : (
        <ul className="r-list-items">
          {shown.map((name, index) => <li key={`${name}-${index}`} title={name}>{name}</li>)}
        </ul>
      )}
    </div>
  );
}

function ReportModal({ section: fullSection, canExport, onClose }) {
  /* Columns hidden on screen only (section.screenHide, 2026-12-05); exports use the full section. */
  const section = useMemo(() => {
    const hide = new Set(fullSection.screenHide || []);
    if (!hide.size) return fullSection;
    const keep = fullSection.headers.map((header, index) => (hide.has(header) ? -1 : index)).filter((index) => index >= 0);
    return {
      ...fullSection,
      headers: keep.map((index) => fullSection.headers[index]),
      rows: (fullSection.rows || []).map((row) => keep.map((index) => row[index])),
    };
  }, [fullSection]);
  const [openListRow, setOpenListRow] = useState(null);   // which row's full list is open (its first cell)
  // The column holding a name list (Stock Health products), or -1.
  const listColumn = (section.rows || []).reduce((found, row) => (found >= 0 ? found : row.findIndex((cell) => Array.isArray(cell))), -1);
  const [exportError, setExportError] = useState('');

  /* ===== SEARCH + SORT + ROWS (2026-11-18) =====
     Search looks in every column. Sort: pick a column in the Sort control
     above the table; the button beside it flips high→low / low→high.
     (2026-12-03: the clickable column headings were removed — panel.)
     Exports still contain every row in the report's own order. */
  const [query, setQuery] = useState('');
  const [sortColumn, setSortColumn] = useState('');      // '' = report's own order, else column index
  const [sortDir, setSortDir] = useState('desc');
  const needle = query.trim().toLowerCase();
  const shownRows = useMemo(() => {
    const matched = needle
      ? section.rows.filter((row) => row.some((cell) => cellText(cell).toLowerCase().includes(needle)))
      : section.rows;
    if (sortColumn === '') return matched;
    const index = Number(sortColumn);
    return [...matched].sort((a, b) => compareCells(a[index], b[index], sortDir === 'desc' ? -1 : 1));
  }, [section.rows, needle, sortColumn, sortDir]);
  const pager = usePagedRows(`report-${section.key}`, shownRows, { resetKey: `${needle}|${sortColumn}|${sortDir}` });
  const sortableHeaders = section.headers
    .map((header, index) => ({ header, index }))
    .filter(({ index }) => index !== listColumn);
  const sortOptions = [
    { value: '', label: 'Report order' },
    ...sortableHeaders.map(({ header, index }) => ({ value: String(index), label: header })),
  ];

  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div className="r-modal-overlay" onClick={onClose}>
      <div
        className="r-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="r-modal-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="r-modal-header">
          <div className="r-panel-title">
            <h2 id="r-modal-title">{section.title}</h2>
            {/* 2026-12-08 (team): follows Settings → Show field descriptions (long on phones). */}
            <p className="hint-text r-modal-note">{section.note}</p>
            <PageToast message={exportError} type="error" onShown={() => setExportError('')} />
          </div>
          <div className="r-modal-actions">
            {canExport && <SectionExport section={fullSection} />}
            <button type="button" className="r-modal-close" onClick={onClose} aria-label="Close" autoFocus>
              <X size={16} />
            </button>
          </div>
        </div>
        {/* ===== SEARCH + SORT BAR ===== */}
        {section.rows.length > 0 && (
          <div className="r-modal-tools">
            <span className="r-list-search-wrap r-modal-search">
              <Search size={15} className="r-list-search-icon" aria-hidden="true" />
              <input
                type="search"
                className="r-list-search"
                placeholder={`Search ${section.title.toLowerCase()}…`}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                aria-label={`Search ${section.title}`}
              />
            </span>
            <div className="r-modal-sort">
              <span className="r-modal-sort-label">Sort</span>
              <CustomSelect
                value={sortColumn}
                options={sortOptions}
                onChange={(value) => { setSortColumn(String(value)); setSortDir('desc'); }}
                ariaLabel="Sort by column"
                className="r-sort-select"
                floating
              />
              <button
                type="button"
                className="r-sort-dir"
                onClick={() => setSortDir((dir) => (dir === 'desc' ? 'asc' : 'desc'))}
                disabled={sortColumn === ''}
                title={sortDir === 'desc' ? 'High to low (Z–A). Click for low to high.' : 'Low to high (A–Z). Click for high to low.'}
                aria-label={sortDir === 'desc' ? 'Sorted high to low. Switch to low to high' : 'Sorted low to high. Switch to high to low'}
              >
                <ArrowUpDown size={14} aria-hidden="true" />
                <span>{sortColumn === '' ? '—' : (sortDir === 'desc' ? 'High–Low' : 'Low–High')}</span>
              </button>
            </div>
          </div>
        )}
        <div className="r-modal-body">
          <table className="r-table">
            <thead>
              {/* Sections with a name list (Stock Health): a chevron column on
                  the left and "Actions" instead of the list column (2026-11-10). */}
              <tr>
                {listColumn >= 0 && <th className="r-expand-th" aria-label="Expand" />}
                {section.headers.map((header, index) => (
                  index === listColumn
                    ? <th key={header} className="r-col-center">Actions</th>
                    : (
                      /* 2026-12-03 (panel): headings are plain text. Sorting is
                         only done with the Sort control above the table, so
                         there are no longer two ways to sort. */
                      <th key={header} className={isCentredColumn(header, index) ? 'r-col-center' : undefined} aria-sort={String(index) === sortColumn ? (sortDir === 'desc' ? 'descending' : 'ascending') : undefined}>
                        {header}
                      </th>
                    )
                ))}
              </tr>
            </thead>
            <tbody>
              {section.rows.length === 0 ? <EmptyRow cols={section.headers.length + (listColumn >= 0 ? 1 : 0)} text={section.emptyText} />
                : shownRows.length === 0 ? <EmptyRow cols={section.headers.length + (listColumn >= 0 ? 1 : 0)} text={`No row matches “${query.trim()}”.`} />
                : pager.visible.map((row, pageIndex) => {
                  const rowIndex = pager.offset + pageIndex;
                  // A name list (e.g. Stock Health products) opens under its row
                  // with a search box — fits shops with 2,000 products (2026-11-10).
                  const listCell = listColumn >= 0 ? row[listColumn] : null;
                  const hasList = Array.isArray(listCell) && listCell.length > 0;
                  const statusLabel = typeof row[0] === 'string' ? row[0] : '';
                  const rowKey = statusLabel || rowIndex;   // stays the same when sorted
                  const isOpen = hasList && openListRow === rowKey;
                  const toggle = () => setOpenListRow(isOpen ? null : rowKey);
                  return (
                    <Fragment key={`${rowKey}-${rowIndex}`}>
                      <tr className={isOpen ? 'r-row-open' : undefined}>
                        {listColumn >= 0 && (
                          <td className="r-expand-td">
                            {hasList && (
                              <button
                                type="button"
                                className={`r-expand-btn${isOpen ? ' is-open' : ''}`}
                                onClick={toggle}
                                aria-expanded={isOpen}
                                aria-label={`${isOpen ? 'Hide' : 'Show'} ${statusLabel} products`}
                              >
                                <ChevronDown size={15} />
                              </button>
                            )}
                          </td>
                        )}
                        {row.map((cell, cellIndex) => (
                          <td
                            key={cellIndex}
                            className={[
                              cellClass(section.headers[cellIndex], cell, cellIndex, section.key),
                              (cellIndex === listColumn || isCentredColumn(section.headers[cellIndex], cellIndex)) ? 'r-col-center' : '',
                            ].filter(Boolean).join(' ') || undefined}
                            data-label={cellIndex === listColumn ? 'Actions' : (SHORT_LABEL[section.headers[cellIndex]] || section.headers[cellIndex])}
                            title={typeof cell === 'string' && cellIndex !== listColumn && !BADGE[cell] ? cell : undefined}
                          >
                            {cellIndex === listColumn ? (
                              hasList ? (
                                <button type="button" className="r-details-link" onClick={toggle} aria-expanded={isOpen}>
                                  {isOpen ? 'Hide details' : 'View details'}
                                </button>
                              ) : '—'
                            ) : Array.isArray(cell) ? <span className="ui-ellipsis">{cell.join(', ')}</span>
                              : BADGE[cell] ? <Badge label={cell} /> : <span className="ui-ellipsis">{cell}</span>}
                          </td>
                        ))}
                      </tr>
                      {isOpen && (
                        <tr className="r-list-row">
                          <td colSpan={section.headers.length + 1}>
                            <ListPanel items={listCell} label={statusLabel} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
            </tbody>
          </table>
        </div>
        <div className="r-modal-footer">
          {pager.total > 0 ? (
            <RowsFooter pager={pager} noun={needle ? `of ${section.rows.length.toLocaleString()} rows` : (pager.total === 1 ? 'row' : 'rows')} label="Report rows per page" />
          ) : <>{section.rows.length.toLocaleString()} {section.rows.length === 1 ? 'row' : 'rows'}</>}
        </div>
      </div>
    </div>,
    document.body
  );
}

/* refreshKey changes whenever stock or products change elsewhere; isActive is
   true while the Reports page is on screen. The page stays mounted in the
   background, so it reloads on either (the main page checks for changes every
   few seconds). canTab(key) = Role Access for each report; canExport = may
   export. */
export default function ReportsAnalyticsDesign({ safetyStock, refreshKey = 0, isActive = true, canTab = () => true, canExport = true, handoff = null }) {
  const { formatCurrency } = useCurrency();
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [exportError, setExportError] = useState('');
  const [openKey, setOpenKey] = useState(null);   // which report's pop-up is open
  const [tableTab, setTableTab] = useState('stockSummary');
  // The grid reaches the bottom of the page on wide laptops, so the rows end
  // on one line with no empty space under them.
  const fillGridToBottom = useFillToBottom();

  /* ===== SCREEN PERIOD: the last 8 weeks =====
     Worked out from today each time, so it moves on by itself. */
  const today = shopTodayKey();
  const range = rangeForChoice(SCREEN_CHOICE, today);
  const rangeKey = `${range.from}|${range.to}`;
  const periodText = periodWords(SCREEN_CHOICE, range);

  /* The Export report button sits in the page's top bar,
     beside the title, on wide laptops — like the approved mockup. The top
     bar has an empty spot for them (landingPage.jsx: #page-header-actions).
     Narrower screens: a row above the cards. */
  const wide = useWideLayout();
  const [headerSlot, setHeaderSlot] = useState(null);
  useEffect(() => { setHeaderSlot(document.getElementById('page-header-actions')); }, []);

  const anySectionAllowed = ['stock_summary', 'stock_movement', 'top_moving', 'fast_slow', 'demand_forecast', 'order_quantity', 'inventory_aging', 'reorder_point']
    .some((key) => canTab(key));

  useEffect(() => {
    if (!isActive) return undefined;
    let active = true;
    setLoading(true);
    setError('');
    fetchReportsForPeriod(range)
      .then((data) => { if (active) setReport(data); })
      .catch((e) => { if (active) setError(e.message || 'Could not load reports.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
    // range is rebuilt on every render; rangeKey is its value.
  }, [safetyStock, refreshKey, isActive, rangeKey]);

  const sections = useMemo(() => buildSections(report, formatCurrency), [report, formatCurrency]);
  const sectionByKey = useMemo(() => new Map(sections.map((section) => [section.key, section])), [sections]);
  const openSection = openKey ? sectionByKey.get(openKey) : null;
  const shownPeriod = report?.period || null;
  const cards = useMemo(
    () => buildCards(report, formatCurrency, periodText).filter((card) => ['sold', 'forecast', 'aging'].includes(card.key)),
    [report, formatCurrency, periodText],
  );
  const valueTrend = useMemo(() => buildValueTrend(report), [report]);
  const tableTabs = useMemo(
    () => buildTableTabs(report, sectionByKey, formatCurrency, !shownPeriod || shownPeriod.to === today),
    [report, sectionByKey, formatCurrency, shownPeriod, today],
  );

  /* Opened from another page with one report in mind (Dashboard → Top
     Products Sold arrow, 2026-11-17): open that report's pop-up once the
     data is in. Each click is a new handoff, so it opens every time. */
  const [handledHandoff, setHandledHandoff] = useState(null);
  useEffect(() => {
    if (handoff?.type !== 'open-report' || handoff === handledHandoff) return;
    if (!sectionByKey.has(handoff.report)) return;   // still loading, or hidden by Role Access
    setOpenKey(handoff.report);
    setHandledHandoff(handoff);
  }, [handoff, handledHandoff, sectionByKey]);
  const opener = (key) => (sectionByKey.has(key) ? () => setOpenKey(key) : null);

  const firstLoad = loading && !report;   // keep old numbers on screen while refreshing

  /* ===== FIRST-LOAD ANIMATION (2026-12-04, polish) =====
     Bars grow, the donut draws in, chart lines draw left → right and rows
     fade in — only for a moment after the cards first appear, so the
     5-second refresh never replays them (reports.css "FIRST-LOAD MOTION"). */
  const [intro, setIntro] = useState(false);
  const introShown = useRef(false);
  useEffect(() => {
    if (!report || introShown.current || !isActive) return undefined;
    introShown.current = true;
    setIntro(true);
    const timer = window.setTimeout(() => setIntro(false), 1400);
    return () => window.clearTimeout(timer);
  }, [report, isActive]);

  /* Export report: every report for the chosen time period, one file
     (2026-12-03, panel: one Export button → Excel or PDF → time period). */
  const exportFullForPeriod = async (format, chosen, printTab) => {
    const data = await fetchReportsForPeriod(chosen);
    const label = periodLabel(data.period || chosen);
    await saveReportFile(format, {
      title: 'Overall Inventory Report',
      subtitle: `Every report for ${label}: stock, movements, sales, forecasts, order quantities, aging and reorder needs`,
      fileName: `overall-inventory-report-${periodFileTag(chosen)}`,
      sections: buildSections(data, formatCurrency),
      summary: [{ label: 'Period', value: label }, ...buildCards(data, formatCurrency).slice(0, 5).map(({ label: cardLabel, value }) => ({ label: cardLabel, value }))],
      scope: `Every report you have access to, for ${label}. Stock reports use the stock on the last day of the period.`,
      period: label,
    }, printTab);
  };

  if (!anySectionAllowed) {
    return (
      <div className="r-root r-overall">
        <p className="r-supplier-note" role="status">No reports are turned on for your role. Ask the Super Admin to turn them on in Settings → Role Access.</p>
      </div>
    );
  }

  const headerActions = canExport ? (
    <ExportMenu
      className="rr-export-btn"
      label="Export report"
      periodKey="report-full"
      reportName="Overall Inventory Report"
      periodNote="Each report uses the period: records inside it, and the stock on its last day."
      pdfInNewTab
      disabled={firstLoad}
      title="Export report: every report in one Excel or PDF file (you choose the dates next)"
      onExport={exportFullForPeriod}
      {...EXPORT_PERIOD_PROPS}
    />
  ) : null;
  const inTopBar = Boolean(wide && headerSlot && isActive && headerActions);

  /* Which parts this role can see decides the widths (12-column grid). */
  const kpis = report?.stockSummary?.kpis;
  const hasHero = Boolean(kpis);
  // 2026-12-04 (team): the Products card is gone; a small Stock Health
  // donut takes its spot. Stock Health + Needs Reorder made room for the
  // Stock Changes card; Needs Reorder is now a tab of the table.
  const hasHealth = Boolean(report?.stockSummary);
  const spans = kpiSpans(hasHero, cards.length + (hasHealth ? 1 : 0));
  const hasKpis = hasHero || hasHealth || cards.length > 0;
  const hasChart = Boolean(report?.stockMovement);
  const hasSide = hasHealth;   // the Stock Changes card
  const hasMid = hasChart || hasSide;
  const hasTable = tableTabs.length > 0;
  const hasMovers = Boolean(report?.fastSlowMoving);
  const hasBottom = hasTable || hasMovers;
  const rowCount = [hasKpis, hasMid, hasBottom].filter(Boolean).length;
  const gridStyle = {
    // Row heights: KPIs as tall as they need; the chart row and the table
    // row share what is left (each never below its minimum, reports.css).
    '--rr-rows': [hasKpis && 'auto', hasMid && 'minmax(var(--rr-mid-min), 1.15fr)', hasBottom && 'minmax(var(--rr-bottom-min), 1fr)'].filter(Boolean).join(' ') || 'auto',
    // Smallest height of the whole grid, so filling the page never squeezes
    // the rows below their minimum.
    '--rr-min': `calc(${[hasKpis && 'var(--rr-kpi-min)', hasMid && 'var(--rr-mid-min)', hasBottom && 'var(--rr-bottom-min)'].filter(Boolean).join(' + ') || '0px'} + ${Math.max(0, rowCount - 1)} * var(--rr-gap))`,
  };

  return (
    <div className="r-root r-overall rr-page">
      {/* ===== HEADER: Export report =====
           (The Back button and the title are in the page's top bar.) */}
      {inTopBar ? createPortal(headerActions, headerSlot) : (
        <div className="rr-toolbar">
          <p className="rr-dates" aria-live="polite">
            <span>Last 8 weeks · {periodLabel(shownPeriod || range)}</span>
          </p>
          {headerActions}
        </div>
      )}

      {error && <p className="r-supplier-note" role="alert">{error}</p>}

      {firstLoad ? (
        <div className="rr-loading ui-loading">Loading reports…</div>
      ) : report && (
        <div className={`rr-grid${loading ? ' is-refreshing' : ''}${intro ? ' is-intro' : ''}`} ref={fillGridToBottom} style={gridStyle} aria-busy={loading || undefined}>
          {hasHero && (
            <InventoryValueCard
              kpis={kpis}
              trend={valueTrend}
              loading={firstLoad}
              onOpen={opener('stockSummary')}
              span={spans[0]}
              formatCurrency={formatCurrency}
              period={shownPeriod}
            />
          )}
          {hasHealth && (
            <StockHealthKpi rows={report.stockSummary.rows || []} onOpen={opener('stockHealth')} span={spans[hasHero ? 1 : 0]} />
          )}
          {cards.map((card, index) => (
            <KpiCard
              key={card.key}
              card={card}
              loading={firstLoad}
              onOpen={opener(card.report)}
              reportTitle={sectionByKey.get(card.report)?.title}
              span={spans[index + (hasHero ? 1 : 0) + (hasHealth ? 1 : 0)]}
            />
          ))}

          {hasChart && (
            <MovementCard
              rows={report.stockMovement.rows || []}
              grouping={report.stockMovement.grouping}
              loading={firstLoad}
              onOpen={opener('stockMovement')}
              periodText={periodText}
              dates={shortDates(shownPeriod || range)}
              span={hasSide ? 8 : 12}
            />
          )}
          {hasSide && (
            <StockChangesCard
              report={report}
              formatCurrency={formatCurrency}
              onOpen={opener('stockEntries')}
              onOpenPrices={opener('priceChanges')}
              periodText={periodText}
              span={hasChart ? 4 : 12}
            />
          )}

          {hasTable && (
            <TableCard
              tabs={tableTabs}
              activeKey={tableTab}
              onPick={setTableTab}
              sectionByKey={sectionByKey}
              onOpenReport={setOpenKey}
              canExport={canExport}
              loading={firstLoad}
              span={hasMovers ? 7 : 12}
            />
          )}
          {hasMovers && (
            <MoversCard
              fastSlow={report.fastSlowMoving}
              loading={firstLoad}
              onOpen={opener('fastSlowMoving')}
              periodText={periodText}
              span={hasTable ? 5 : 12}
            />
          )}
        </div>
      )}
      <PageToast message={exportError} type="error" onShown={() => setExportError('')} />

      {openSection && (
        <ReportModal section={openSection} canExport={canExport} onClose={() => setOpenKey(null)} />
      )}
    </div>
  );
}
