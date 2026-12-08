import React, { useState, useEffect, useLayoutEffect, useMemo, useRef, useDeferredValue } from 'react';
import { CommaNumberInput } from '../AutoCalculator/autoCal';
import MarqueeText from '../../utils/marqueeText';
import useFillToBottom from '../../utils/fillToBottom';
import useRowsThatFit from '../../utils/fitRows';
import RowsPicker, { useRowsChoice, rowsFor } from '../RowsPicker/RowsPicker';
import { createPortal } from 'react-dom';
import {
  Plus,
  Search,
  X,
  Edit,
  Trash2,
  Eraser,
  AlertTriangle,
  Calculator,
  History,
  ArrowUpRight,
  ArrowDownRight,
  Download,
  Activity,
  PlusCircle,
  Pencil,
  Clock,
  ClipboardList,
  ArrowUpDown,
  Check,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  Package,
  CalendarDays,
  ArrowDownToLine,
  ArrowUpFromLine } from 'lucide-react';

import './stockControl.css';
import SearchSuggestions from '../SearchSuggestions/SearchSuggestions';
import MobileSelectBar from '../MobileSelectBar/MobileSelectBar';
import apiFetch from '../../apiFetch';
import { useCurrency } from '../../CurrencyContext';
import { buildForecastHandoff } from '../../utils/forecastHandoff';
import { PageToast } from '../../utils/toast';
import CustomSelect from '../Forecasting/CustomSelect';
import EventRangeCalendar, { formatEventDate } from '../Forecasting/EventRangeCalendar';
import ExportMenu from '../ExportMenu/ExportMenu';
import { buildTablePdf, downloadBlob } from '../../utils/simplePdf';
import { periodFileTag, periodLabel } from '../../utils/exportPeriod';
import {
  SAFETY_STOCK_DEFAULTS,
  reorderPointFor,
  stockStatusFor,
  annualDemandFor,
  safetyCrossingFor,
  safetyReachedFor,
  STATUS_LABEL,
  shownStatusFor,
  overstockTip,
} from '../../data/safetyStock'; /* ===== SAFETY STOCK ===== */
import { useVariantPolicies, variantPolicyFor } from '../../data/variantPolicies'; /* per-variant reorder points (2026-12-08) */

/* ===== QUANTITY LIMITS =====
   A quantity can have at most 4 digits (9,999). A quantity of UNUSUAL_QTY or
   more is allowed, but the user must confirm it first (catches typing mistakes
   such as an extra zero). Change these two numbers to adjust the rules. */
const MAX_QTY = 9999;
const UNUSUAL_QTY = 1000;
const UNUSUAL_QTY_MESSAGE = 'An unusual value has been detected. Are you sure you want to enter this quantity?';
/* Keeps only digits, at most 4 of them (so 5+ digit numbers can't be typed). */
const limitQtyDigits = (value) => String(value ?? '').replace(/\D/g, '').slice(0, 4);

/* History "User" filter value for entries with no recorder (2026-12-05). */
const NO_USER = '__no_user__';

/* ===== PAGE BUTTONS under the Stock / History tables =====
   Same look as the Products page: ‹ Page 1 of 3 ›, centred. */
/* ===== NOTE WITH HOVER POP-UP (2026-11-11) =====
   The Notes column shows a short note ("…" when long). Hover it (or Tab to
   it) to read the whole note in a pop-up on top of the page, so the row
   never gets taller. */
function NoteText({ text }) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState(null);
  const textRef = useRef(null);
  const tipRef = useRef(null);

  useLayoutEffect(() => {
    if (!open) return undefined;
    const update = () => {
      const anchor = textRef.current;
      const tip = tipRef.current;
      if (!anchor || !tip) return;
      const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
      const rect = anchor.getBoundingClientRect();
      const width = tip.offsetWidth * zoom;
      const height = tip.offsetHeight * zoom;
      const gap = 6 * zoom;
      let top = rect.top - gap - height;               // above the note
      if (top < 8) top = rect.bottom + gap;             // no room: below it
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
      setPlace({ top: top / zoom, left: left / zoom });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open]);

  if (!text) return <span className="sc-notes-text">—</span>;
  return (
    <>
      <span
        ref={textRef}
        className="sc-notes-text is-hoverable"
        tabIndex={0}
        aria-label={`Note: ${text}`}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
      >
        {text}
      </span>
      {open && createPortal(
        <div
          ref={tipRef}
          className="sc-note-tip"
          role="tooltip"
          style={place ? { top: place.top, left: place.left } : { visibility: 'hidden' }}
        >
          {text}
        </div>,
        document.body,
      )}
    </>
  );
}

function TablePager({ label, page, pageCount, onPage }) {
  return (
    <nav className="sc-pager" aria-label={label}>
      <button type="button" className="sc-pager-arrow" onClick={() => onPage(page - 1)} disabled={page <= 1} aria-label="Previous page" title="Previous page">
        <ChevronLeft size={15} aria-hidden="true" />
      </button>
      <span className="sc-pager-label" aria-live="polite">Page {page} of {pageCount}</span>
      <button type="button" className="sc-pager-arrow" onClick={() => onPage(page + 1)} disabled={page >= pageCount} aria-label="Next page" title="Next page">
        <ChevronRight size={15} aria-hidden="true" />
      </button>
    </nav>
  );
}

/* ===== EMPTY FORM ===== */
const emptyForm = {
  date: '',
  productId: '',
  productName: '',
  variantName: '',
  category: '',
  type: 'Stock In',
  qty: '',
  unitPrice: '',
  notes: '',
  recordedBy: '',
};

/* ===== DISPLAY LABEL ===== */
/* Backend stores in / out / adjustment; staff see plain language.
   Stock In -> "Added", Stock Out -> "Sold", Adjustment -> "Correction". */
const movementLabel = (type) => {
  if (type === 'Adjustment') return 'Correction';
  if (type === 'Stock Out') return 'Sold';
  if (type === 'Stock In') return 'Added';
  return type;
};

/* ===== TODAY (local date, not UTC) ===== */
const todayLocal = () => {
  const now = new Date();
  const offsetMs = now.getTimezoneOffset() * 60 * 1000;
  return new Date(now.getTime() - offsetMs).toISOString().slice(0, 10);
};

/* History "Date & time": the entry date, plus when it was recorded.
   2026-12-04 (panel 3.4): a Stock In says when it ARRIVED (the entry date)
   separately from when it was RECORDED (typed in). */
const entryWhen = (row) => {
  const created = row.createdAt ? new Date(row.createdAt) : null;
  const arrived = row.type === 'Stock In' ? 'Arrived ' : '';
  if (!created || Number.isNaN(created.getTime())) return `${arrived}${row.date || '—'}`;
  const time = created.toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' });
  const createdDay = `${created.getFullYear()}-${String(created.getMonth() + 1).padStart(2, '0')}-${String(created.getDate()).padStart(2, '0')}`;
  if (arrived) return createdDay === row.date ? `Arrived ${row.date} · recorded ${time}` : `Arrived ${row.date} · recorded ${createdDay} ${time}`;
  return createdDay === row.date ? `${row.date} · ${time}` : `${row.date} (recorded ${createdDay} · ${time})`;
};

/* ===== CHANGE MARKS IN A PRODUCT'S HISTORY (2026-12-04, panel 3.2 / 3.3) =====
   Every row that changed something gets a small label (and a soft tint):
     Edited          — changed after it was recorded (hover: old → new, who, when)
     Price changed   — its unit price differs from the previous entry of the same
                       type (Stock In with Stock In, Stock Out with Stock Out)
     Correction      — a count correction
     Received        — recorded with "Received" (Reorder List delivery)
     Restored        — brought back from the Trash Bin
   The edit details come from the product's activity log (meta.changes). */
const EDIT_TIME = { dateStyle: 'medium', timeStyle: 'short' };
function historyMarksFor(movements, activities, formatCurrency) {
  const editsById = new Map();
  const received = new Set();
  const restored = new Set();
  (activities || []).forEach((item) => {
    const id = Number(item.meta?.movementId);
    if (!id) return;
    if (item.action === 'stock.edit') {
      if (!editsById.has(id)) editsById.set(id, []);
      editsById.get(id).push(item);   // newest first (the log comes newest first)
    } else if (item.action === 'stock.received') received.add(id);
    else if (item.action === 'stock.restore') restored.add(id);
  });
  const show = (field, value) => {
    if (value === null || value === undefined || value === '') return '—';
    return field === 'Unit price' ? formatCurrency(Number(value)) : String(value);
  };
  const lastPrice = {};
  const marks = new Map();
  movements.forEach((move) => {
    const list = [];
    const edits = editsById.get(Number(move.id)) || [];
    if (edits.length) {
      const lines = edits.slice(0, 3).map((edit) => {
        const changes = Array.isArray(edit.meta?.changes) ? edit.meta.changes : [];
        const what = changes.length
          ? changes.map((c) => `${c.field} ${show(c.field, c.from)} → ${show(c.field, c.to)}`).join(', ')
          : (edit.description || 'Updated');
        const when = edit.createdAt ? new Date(edit.createdAt).toLocaleString('en-PH', EDIT_TIME) : '';
        return `${what}${edit.userName ? `, by ${edit.userName}` : ''}${when ? `, ${when}` : ''}`;
      });
      list.push({
        key: 'edited',
        label: edits.length > 1 ? `Edited ×${edits.length}` : 'Edited',
        tip: `${lines.join('\n')}${edits.length > 3 ? `\n…and ${edits.length - 3} earlier edit${edits.length - 3 === 1 ? '' : 's'}` : ''}`,
      });
    }
    if (move.type === 'Stock In' || move.type === 'Stock Out') {
      const price = move.unitPrice == null ? null : Number(move.unitPrice);
      const before = lastPrice[move.type];
      if (price != null && before != null && Math.abs(price - before) >= 0.005) {
        const up = price > before;
        list.push({
          key: up ? 'price-up' : 'price-down',
          label: `Price ${up ? '↑' : '↓'} ${formatCurrency(before)} → ${formatCurrency(price)}`,
          tip: `Unit price changed from ${formatCurrency(before)} (the previous ${move.type}) to ${formatCurrency(price)}. Each entry keeps its own price.`,
        });
      }
      if (price != null) lastPrice[move.type] = price;
    }
    if (move.type === 'Adjustment') list.push({ key: 'correction', label: 'Correction', tip: 'A count correction: the stock was set to the counted amount.' });
    if (received.has(Number(move.id))) list.push({ key: 'received', label: 'Received', tip: 'Recorded with "Received" from the Reorder List (a delivery).' });
    if (restored.has(Number(move.id))) list.push({ key: 'restored', label: 'Restored from Trash', tip: 'This entry was deleted and then restored from the Trash Bin.' });
    if (list.length) marks.set(move.id, list);
  });
  return marks;
}

/* ===== SIGNED QTY ===== */
/* Variants a transaction can use for this product (see Product & Supplier). */
const variantChoicesFor = (product) => {
  if (!product) return [];
  const defined = product.definedVariants || [];
  return defined.length ? defined : (product.recordedVariants || product.variants || []);
};

const signedQty = (row) => {
  if (row.type === 'Adjustment') return Number(row.variance) || 0;
  const qty = Number(row.qty) || 0;
  return row.type === 'Stock Out' ? -qty : qty;
};

const activityPresentation = (item) => {
  if (item.action === 'stock.safety') return { Icon: AlertTriangle, cls: 'sc-act-delete', label: item.meta?.outOfStock ? 'Out of stock' : 'Below safety stock' };
  if (item.action === 'stock.clear') return { Icon: Trash2, cls: 'sc-act-delete', label: 'Cleared' };
  if (item.action === 'stock.edit') return { Icon: Pencil, cls: 'sc-act-edit', label: 'Updated' };
  if (item.action === 'stock.delete') return { Icon: Trash2, cls: 'sc-act-delete', label: 'Moved to Trash Bin' };
  if (item.action === 'stock.restore') return { Icon: History, cls: 'sc-act-add', label: 'Restored' };
  if (item.meta?.type === 'Adjustment') return { Icon: Activity, cls: 'sc-act-edit', label: 'Corrected' };
  if (item.action === 'stock.out') return { Icon: ArrowDownRight, cls: 'sc-act-delete', label: 'Stock Out' };
  return { Icon: PlusCircle, cls: 'sc-act-add', label: 'Stock In' };
};

function StockControl({
  onNavigate,
  safetyStock = SAFETY_STOCK_DEFAULTS,
  handoff = null,
  catalogRevision = 0,
  onInventoryChanged,
  currentUserName = '',
  canComputeEoq = false,
  // Role Access (Settings) decides these; the server checks the same boxes.
  canClearStock = false,
  canAddStock = true,
  canEditStock = true,
  canDeleteStock = true,
  canExportStock = true,
  canViewActivity = true,
}) {
  // 2026-12-08: each variant's own Low / Critical (server, /api/variant-policies).
  const [variantPolicies] = useVariantPolicies(safetyStock);
  const { currency, currencySymbol, formatCurrency } = useCurrency();
  const [stockFromDatabase, setStockFromDatabase] = useState([]);
  const [stockLoading, setStockLoading] = useState(true);
  const [stockError, setStockError] = useState('');
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editId, setEditId] = useState(null);
  const [formData, setFormData] = useState(emptyForm);
  const [historyProduct, setHistoryProduct] = useState(null);
  const [historyChangedOnly, setHistoryChangedOnly] = useState(false);   // Movement History filter (2026-12-04)
  /* History tab (2026-12-05, team): tick several entries (delete them together)
     and show only one user's entries. '' = all users. */
  const [historySelected, setHistorySelected] = useState(new Set());
  const [historyUser, setHistoryUser] = useState('');
  /* "New" entries (2026-12-05, team): highlighted until this user reads them —
     click the row, or "Mark all as read". Saved per user on the server. */
  const [readState, setReadState] = useState(null);   // { readAt, readIds: Set }
  const [query, setQuery] = useState('');
  const [showActivity, setShowActivity] = useState(false);
  const [activityLog, setActivityLog] = useState([]);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState('');
  const [productActivityLog, setProductActivityLog] = useState([]);
  // 2026-12-08 (team: the list got long): show the newest 5, "Show all" for the rest.
  const [showAllActivity, setShowAllActivity] = useState(false);
  useEffect(() => { setShowAllActivity(false); }, [productActivityLog]);
  const [productActivityLoading, setProductActivityLoading] = useState(false);
  const [productActivityError, setProductActivityError] = useState('');
  const [productOptions, setProductOptions] = useState([]);
  const [openingStock, setOpeningStock] = useState('');
  const [openingSaving, setOpeningSaving] = useState(false);
  const [sortBy, setSortBy] = useState('date'); /* ===== SORT KEY ===== */
  const [sortDir, setSortDir] = useState('desc'); /* ===== SORT DIRECTION ===== */
  /* ===== PAGES =====
     Show 50 rows at a time so a long history stays quick to scroll. Search,
     sort and Excel export still use every matching row. */
  const [page, setPage] = useState(1);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [highlightId, setHighlightId] = useState(null); /* row to flash from a Dashboard handoff */
  /* ===== TABS =====
     "stock":   the main Stock Control table (manage inventory here).
     "history": read-only log of every stock change — who, what, when. */
  const [view, setView] = useState('stock');
  /* Dashboard links can open a tab directly (e.g. Stock Movements → History). */
  useEffect(() => {
    if (handoff?.view === 'history' || handoff?.view === 'stock') setView(handoff.view);
  }, [handoff]);
  const [historyPage, setHistoryPage] = useState(1);

  const loadStockActivities = async (productId = null) => {
    if (!canViewActivity) return; // "Activity history" is switched off for this role
    const isProductReport = productId !== null;
    if (isProductReport) {
      setProductActivityLoading(true);
      setProductActivityError('');
    } else {
      setActivityLoading(true);
      setActivityError('');
    }

    try {
      const params = new URLSearchParams();
      if (productId) params.set('productId', productId);
      const response = await fetch(`/api/stock-activities${params.size ? `?${params}` : ''}`, {
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error(`Could not load stock activity (${response.status}).`);
      const logs = await response.json();
      if (!Array.isArray(logs)) throw new Error('The stock activity response was invalid.');
      if (isProductReport) setProductActivityLog(logs);
      else setActivityLog(logs);
    } catch (error) {
      if (isProductReport) setProductActivityError(error.message || 'Could not load product activity.');
      else setActivityError(error.message || 'Could not load stock activity.');
    } finally {
      if (isProductReport) setProductActivityLoading(false);
      else setActivityLoading(false);
    }
  };

  const refreshStockData = async () => {
    setStockError('');
    const [movementResponse, productResponse] = await Promise.all([
      fetch('/api/stock-movements', { headers: { Accept: 'application/json' } }),
      fetch('/api/products', { cache: 'no-store', headers: { Accept: 'application/json' } }),
    ]);
    if (!movementResponse.ok) throw new Error(`Could not load stock movements (${movementResponse.status}).`);
    if (!productResponse.ok) throw new Error(`Could not load products (${productResponse.status}).`);
    const [movements, products] = await Promise.all([movementResponse.json(), productResponse.json()]);
    setStockFromDatabase(movements);
    setProductOptions(products);
    if (formData.productId && !products.some((product) => product.id === formData.productId)) {
      setFormData(emptyForm);
      setOpeningStock('');
      setIsModalOpen(false);
      setEditId(null);
    }
  };

  useEffect(() => {
    refreshStockData()
      .catch((error) => setStockError(error.message || 'Could not load Stock Control data.'))
      .finally(() => setStockLoading(false));
  }, [catalogRevision]);

  /* Close the sort dropdown on any outside click. */
  useEffect(() => {
    if (!sortMenuOpen) return;
    const onDown = (e) => { if (!e.target.closest('.sc-sort-wrap')) setSortMenuOpen(false); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [sortMenuOpen]);

  /* ===== HANDOFF HIGHLIGHT =====
     A Dashboard "Stock Alerts" click passes { highlightProductId }. We search
     for that product and flash its rows. If the product has no movement rows
     yet (nothing to show), we surface a short notice instead of highlighting
     nothing — "don't include it there" if it isn't listed. */
  useEffect(() => {
    const targetId = handoff?.highlightProductId;
    if (!targetId || stockLoading) return;

    const hasRows = stockFromDatabase.some((row) => row.productId === targetId);
    if (!hasRows) {
      const product = productOptions.find((p) => p.id === targetId);
      setStockError(
        `${product?.name || targetId} has no stock movements yet, so it isn't listed below. Use "Update Stock" to add an entry.`
      );
      return;
    }

    // Search for the product so its rows are together on page 1 (rows are
    // shown 50 at a time), then flash them.
    const targetName = stockFromDatabase.find((row) => row.productId === targetId)?.productName || '';
    setQuery(targetName);
    setHighlightId(targetId);
    const t = setTimeout(() => setHighlightId(null), 2600);
    return () => clearTimeout(t);
  }, [handoff, stockLoading, stockFromDatabase, productOptions]);

  /* ===== PICK PRODUCT ===== */
  const handleProductSelect = (e) => {
    const productId = e.target.value;
    const picked = productOptions.find((p) => p.id === productId);
    setFormData((prev) => ({
      ...prev,
      productId,
      productName: picked?.name || '',
      category: picked ? (picked.category || '') : prev.category,
      // Variants belong to a product, so clear one that the new product lacks.
      variantName: variantChoicesFor(picked).includes(prev.variantName) ? prev.variantName : '',
      unitPrice: suggestedPrice(productId, prev.type, prev.unitPrice),
    }));
    // Seed the opening-stock editor with the product's current balance.
    setOpeningStock(picked ? String(picked.stock ?? 0) : '');
  };

  const productById = useMemo(() => new Map(productOptions.map((product) => [product.id, product])), [productOptions]);

  /* ===== UNIT PRICE FILLED IN (2026-11-16) =====
     Products have no saved price, so a new Stock In / Stock Out starts with
     the last price used for that product and type (last cost price for
     Stock In, last selling price for Stock Out) — the same price the quick
     − / + buttons use. It can still be changed. Once the person types a
     price, picking another product or type no longer replaces it. */
  const priceTypedRef = useRef(false);
  const suggestedPrice = (productId, type, current) => {
    if (priceTypedRef.current) return current;
    // 2026-12-05: a sale uses the product's Selling price (Products & Suppliers) first.
    const selling = type === 'Stock Out' ? sellingPriceOf(productId) : null;
    if (selling != null) return String(selling);
    const last = productId ? lastPriceFor(productId, type) : null;
    return last == null ? '' : String(last);
  };
  const chooseType = (type) => {
    setFormData((prev) => ({ ...prev, type, unitPrice: suggestedPrice(prev.productId, type, prev.unitPrice) }));
  };

  /* ===== VARIANT CHOICES =====
     Picked from the product's own list (set in Product & Supplier). Products
     without a list yet fall back to names used on earlier transactions. The
     row's current value is always kept so editing an older row loses nothing. */
  const selectedVariantChoices = (() => {
    const choices = [...variantChoicesFor(productById.get(formData.productId))];
    if (formData.variantName && !choices.includes(formData.variantName)) choices.push(formData.variantName);
    return choices;
  })();

  /* ===== MOVEMENT COUNT PER PRODUCT =====
     Opening stock may only be set before the first movement exists — the same
     rule the backend enforces — so the cached balance can't drift from the ledger. */
  const movementCountByProduct = useMemo(() => {
    const counts = new Map();
    stockFromDatabase.forEach((row) => {
      const key = row.productId || row.productName || '—';
      counts.set(key, (counts.get(key) ?? 0) + 1);
    });
    return counts;
  }, [stockFromDatabase]);

  const selectedHasMovements = (movementCountByProduct.get(formData.productId) ?? 0) > 0;
  // New entries default to Opening Stock (a plain starting quantity). It only
  // reverts to the add/reduce Change stepper once the chosen product already
  // has movements, so its balance stays governed by the ledger.
  const canSetOpeningStock = editId === null && !selectedHasMovements;

  /* ===== PRODUCT LEDGERS ===== */
  const ledgers = useMemo(() => {
    const grouped = new Map();
    stockFromDatabase.forEach((row) => {
      const key = row.productId || row.productName || '—';
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(row);
    });

    const result = new Map();
    grouped.forEach((rows, key) => {
      // Dates are "YYYY-MM-DD", so comparing the text is the same as
      // comparing the dates, and much faster for thousands of entries.
      const ordered = [...rows].sort((a, b) => (
        String(a.date).localeCompare(String(b.date)) || Number(a.id) - Number(b.id)
      ));
      let balance = 0;
      let totalIn = 0;
      let totalOut = 0;

      const movements = ordered.map((row) => {
        const delta = signedQty(row);
        balance += delta;
        if (delta >= 0) totalIn += delta;
        else totalOut += -delta;
        return { ...row, delta, balance: Number(row.remainingStock ?? balance) };
      });

      const product = productById.get(key);
      result.set(key, {
        movements,
        totalIn,
        totalOut,
        net: totalIn - totalOut,
        closing: Number(product?.stock ?? balance),
        productName: product?.name || rows[0]?.productName || '—',
      });
    });

    return result;
  }, [stockFromDatabase, productById]);

  const openHistory = (productId) => {
    const id = productId || '—';
    setHistoryChangedOnly(false);
    setHistoryProduct(id);
    if (id !== '—') loadStockActivities(id);
  };
  const activeLedger = historyProduct ? ledgers.get(historyProduct) : null;

  /* ===== PRICE BATCHES (2026-12-04, polish) =====
     "5 left at ₱12.00 · 8 at ₱15.00": the units on hand from each Stock In
     price (oldest sold first), worked out by the server the same way as the
     Reports' Inventory Value. Reloaded when the product's stock changes. */
  const [priceBatches, setPriceBatches] = useState(null);
  const historyClosing = activeLedger?.closing;
  useEffect(() => {
    if (!historyProduct || historyProduct === '—') { setPriceBatches(null); return undefined; }
    let active = true;
    fetch(`/api/price-batches?product=${encodeURIComponent(historyProduct)}`, { headers: { Accept: 'application/json' }, cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => { if (active) setPriceBatches(data && data.productId === historyProduct ? data : null); })
      .catch(() => { if (active) setPriceBatches(null); });
    return () => { active = false; };
  }, [historyProduct, historyClosing, stockFromDatabase]);
  const historyMarks = useMemo(
    () => historyMarksFor(activeLedger?.movements || [], productActivityLog, formatCurrency),
    [activeLedger, productActivityLog, formatCurrency],
  );
  const shownHistoryMoves = (activeLedger?.movements || []).filter((move) => !historyChangedOnly || historyMarks.has(move.id));

  /* ===== PRODUCT PHOTO LOOKUP (read-only, from the product master) ===== */
  const productImageByName = useMemo(() => {
    return new Map(productOptions.map((product) => [product.id, product.image]));
  }, [productOptions]);

  /* ===== CURRENT ON HAND ===== */
  const currentOnHand = useMemo(() => {
    const product = productById.get(formData.productId);
    if (!product) return null;

    const productStock = Number(product.stock);
    if (!Number.isInteger(productStock) || productStock < 0) return null;

    return productStock;
  }, [productById, formData.productId]);

  /* ===== ENTRY PREVIEW =====
     The quantity is always a positive number; the Type (Stock In / Stock Out)
     decides whether it adds or removes stock. Edit mode has no quantity at all:
     stock is changed with the − / + buttons in the QTY column instead. */
  const parsedQty = formData.qty === '' ? null : Number(formData.qty);
  const enteredQty = editId === null && Number.isInteger(parsedQty) && parsedQty >= 1 ? parsedQty : null;
  const projectedChange = enteredQty === null
    ? null
    : (formData.type === 'Stock Out' ? -enteredQty : enteredQty);
  const isOut = formData.type === 'Stock Out';
  const validMovementQuantity = editId !== null || (
    enteredQty !== null
    && currentOnHand !== null
    && (!isOut || enteredQty <= currentOnHand)
  );

  const projectedRemaining = !formData.productName || currentOnHand === null || projectedChange === null
    ? null
    : currentOnHand + projectedChange;

  // Plain-language label for the preview: removing stock reads as "Sold".
  const projectedType = isOut ? 'Sold / Removed' : 'Added stock';

  /* ===== SAFETY-STOCK HANDLER (warn, never block) =====
     True when this entry takes the product from above its safety stock to at
     or below it (Critical), or to zero. Shown as a warning above Save; after
     saving, a banner offers Order Now. The sale itself is never stopped. */
  const safetyCrossing = !canSetOpeningStock && projectedRemaining !== null
    ? safetyCrossingFor({
      productId: formData.productId,
      productName: formData.productName,
      safetyStock: productById.get(formData.productId)?.safetyStock,
    }, currentOnHand, projectedRemaining, safetyStock)
    : null;
  // Sale that leaves stock at/below safety stock → ask before saving.
  const safetyReached = !canSetOpeningStock && projectedRemaining !== null
    ? safetyReachedFor({
      productId: formData.productId,
      productName: formData.productName,
      safetyStock: productById.get(formData.productId)?.safetyStock,
    }, currentOnHand, projectedRemaining, safetyStock)
    : null;
  const [confirmSale, setConfirmSale] = useState(null);
  // Stock and History tables stretch to the bottom of the page (no empty space under them).
  const fillTableToBottom = useFillToBottom(4, { shrink: true, pinFooter: true });   /* ===== PAGE BAR AT THE BOTTOM (2026-11-19) ===== box ends where its rows end; the page bar stays at the bottom of the page */
  // The table box (Stock or History, whichever is open). Its rows-per-page is
  // worked out from its height, so a full page fills the box exactly.
  const [tableBox, setTableBox] = useState(null);
  const tableBoxRef = React.useCallback((element) => {
    fillTableToBottom(element);
    setTableBox(element);
  }, [fillTableToBottom]);
  // "Unusual value" confirmation: { qty, retry } while the question is open.
  const [confirmUnusual, setConfirmUnusual] = useState(null);
  // Quantities the user already confirmed, e.g. "form:1500" or "row-12:2000",
  // so the same number is not asked about twice in a row.
  const approvedUnusualRef = useRef(new Set());
  /* True (and opens the question) when qty is unusual and not yet confirmed. */
  const askIfUnusual = (where, qty, retry) => {
    if (qty < UNUSUAL_QTY || approvedUnusualRef.current.has(`${where}:${qty}`)) return false;
    setConfirmUnusual({ where, qty, retry });
    return true;
  };
  const approveUnusual = () => {
    if (!confirmUnusual) return;
    approvedUnusualRef.current.add(`${confirmUnusual.where}:${confirmUnusual.qty}`);
    const { retry } = confirmUnusual;
    setConfirmUnusual(null);
    retry();
  };
  // In-app confirmation for deletes (replaces the browser's window.confirm).
  // { kind: 'entry', stock, changeText } or { kind: 'clear', productId, productName }
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  // Shown after a new entry was added to an existing same-day entry.
  const [mergeNotice, setMergeNotice] = useState('');
  const [safetyAlert, setSafetyAlert] = useState(null);
  // Movement rows whose − / + adjustment is saving right now.
  const [quickBusy, setQuickBusy] = useState(new Set());
  const [safetyOrdering, setSafetyOrdering] = useState(false);
  // The alert now shows as a pop-up, so the button passes its own product.
  const orderFromSafetyAlert = async (alert = safetyAlert) => {
    if (!alert || !onNavigate) return;
    setSafetyOrdering(true);
    const { handoff, reason } = await buildForecastHandoff(alert.productId, alert.productName);
    setSafetyOrdering(false);
    onNavigate('Auto-Calculator', handoff || {
      product: alert.productName,
      productId: alert.productId,
      annualDemand: productById.get(alert.productId)?.annualDemand,
      forecastUnavailable: reason,
    });
    setSafetyAlert(null);
  };

  /* ===== OPENING STOCK PREVIEW =====
     When the selected product has no movements, the Change stepper is replaced
     by an Opening Stock field and Total Qty equals the entered opening balance. */
  const parsedOpening = openingStock === '' ? null : Number(openingStock);
  const openingValid = Number.isInteger(parsedOpening) && parsedOpening >= 1;

  /* ===== PROJECTED STATUS ===== */
  const projectedStatus = projectedRemaining === null
    ? null
    : stockStatusFor({
        ...formData,
        safetyStock: productById.get(formData.productId)?.safetyStock,
      annualDemand: productById.get(formData.productId)?.annualDemand
        || productById.get(formData.productId)?.demandFromHistory,
      leadTimeDays: productById.get(formData.productId)?.leadTimeDays,
      remainingStock: projectedRemaining,
    }, safetyStock);

  /* ===== SEND TO CALCULATOR ===== */
  // Navigation only — sends the product's forecast demand to the EOQ
  // Calculator (falls back to the previous demand figure if no forecast yet).
  const computeEoqFor = async (row) => {
    if (!onNavigate || !canComputeEoq) return;
    const { handoff, reason } = await buildForecastHandoff(row.productId, row.productName);
    onNavigate('Auto-Calculator', handoff || {
      product: row.productName,
      productId: row.productId,
    annualDemand: productById.get(row.productId)?.annualDemand
      || annualDemandFor(row.productId, safetyStock, row.productName),
      forecastUnavailable: reason,
    });
  };

  /* ===== VARIANT COUNTS (display) =====
     The server keeps ONE stock total per product (used by reorder points,
     forecasts, the Dashboard and Reports — unchanged). Each variant's own
     count is worked out here from its own entries: Stock In adds, Stock Out
     removes, a Correction adds its difference. Entries with no variant form
     their own group. */
  const variantKeyOf = (row) => `${row.productId || row.productName || '—'}||${String(row.variantName || '').trim().toLowerCase()}`;
  const variantData = useMemo(() => {
    const stockByKey = new Map();   // product+variant → current count
    const afterById = new Map();    // entry id → that variant's count right after it
    const latestByKey = new Map();  // product+variant → its newest entry
    ledgers.forEach((ledger) => {
      ledger.movements.forEach((movement) => {
        const key = variantKeyOf(movement);
        const next = (stockByKey.get(key) || 0) + movement.delta;
        stockByKey.set(key, next);
        afterById.set(movement.id, next);
        latestByKey.set(key, movement);   // movements are in date, then id order
      });
    });
    return { stockByKey, afterById, latestIds: new Set([...latestByKey.values()].map((movement) => movement.id)) };
  }, [ledgers]);

  /* ===== BALANCES WORKED OUT ONCE (2026-11-19) =====
     Balance after each entry and each product's latest balance. Before,
     this ran again on every key press in the search box. */
  const ledgerBalances = useMemo(() => {
    const balanceAfterById = new Map();
    const latestTotals = new Map();
    ledgers.forEach((ledger, key) => {
      ledger.movements.forEach((movement) => balanceAfterById.set(movement.id, movement.balance));
      const last = ledger.movements[ledger.movements.length - 1];
      if (last) latestTotals.set(key, last.balance);
    });
    return { balanceAfterById, latestTotals };
  }, [ledgers]);

  /* ===== SEARCH WITHOUT LAG (2026-11-19) ===== typing stays instant; the table re-filters a moment later */
  const deferredQuery = useDeferredValue(query);

  const visibleRows = useMemo(() => {
  const q = deferredQuery.trim().toLowerCase();
  const filtered = stockFromDatabase.filter((row) =>
    !q || [row.productName, row.category, row.type, row.notes, row.recordedBy, row.date, row.variantName]
      .some((field) => String(field || '').toLowerCase().includes(q))
  );

  // DISPLAY ONLY — nothing here changes stock. Each row shows its OWN signed
  // change and the balance right after it. That balance comes from the
  // product ledger (date, then id order), which uses the server's
  // remaining_stock — recalculated by the backend after every add/edit/delete.
  const { balanceAfterById, latestTotals } = ledgerBalances;

  const mapped = filtered.map((row) => {
    const key = row.productId || row.productName || '—';
    const product = productById.get(row.productId)
      || productOptions.find((item) => item.name === row.productName);
    // Current on-hand for the product (unchanged source); used only for the
    // reorder-status badge, which describes the product today.
    const productStock = row.totalQty ?? product?.stock;
    const latestTotal = latestTotals.get(key);
    const total = productStock !== null && productStock !== '' && Number.isFinite(Number(productStock))
      ? Number(productStock)
      : latestTotal !== null && latestTotal !== undefined && Number.isFinite(Number(latestTotal))
        ? Number(latestTotal)
        : 0;
    const after = balanceAfterById.get(row.id);
    return {
      row,
      id: row.id,
      totalQty: total,
      change: signedQty(row),
      balanceAfter: Number.isFinite(Number(after)) ? Number(after) : Number(row.remainingStock) || 0,
    };
  });

  // Apply the chosen sort (dropdown). Default: newest date first.
  const dir = sortDir === 'asc' ? 1 : -1;
  mapped.sort((a, b) => {
    let cmp;
    switch (sortBy) {
      case 'product':
        cmp = String(a.row.productName || '').localeCompare(String(b.row.productName || ''), undefined, { sensitivity: 'base' });
        break;
      case 'total':
        cmp = a.balanceAfter - b.balanceAfter;
        break;
      case 'date':
      default:
        cmp = String(a.row.date).localeCompare(String(b.row.date)) || (Number(a.id) - Number(b.id));
        break;
    }
    return cmp * dir;
  });

  return mapped;
}, [stockFromDatabase, ledgerBalances, deferredQuery, productById, productOptions, sortBy, sortDir]);

  /* ===== MAIN TABLE: one row per product + variant =====
     Each product + variant shows once, as its newest entry (the same row,
     columns and actions as before). The same product name can show more
     than once when the variants differ; the same product + variant never
     twice. Every entry is still kept and shown in the History tab, and the
     Excel export still lists every matching entry. */
  const tableRows = useMemo(() => visibleRows
    .filter(({ id }) => variantData.latestIds.has(id))
    .map((item) => ({ ...item, variantStock: variantData.stockByKey.get(variantKeyOf(item.row)) ?? 0 })),
  [visibleRows, variantData]);

  /* ===== HISTORY: every entry, newest first (matches the search) ===== */
  const historyRows = useMemo(() => [...visibleRows]
    .filter(({ row }) => !historyUser
      || (historyUser === NO_USER ? !row.recordedBy : row.recordedBy === historyUser))
    .sort((a, b) => (
      String(b.row.date).localeCompare(String(a.row.date)) || Number(b.id) - Number(a.id)
    )), [visibleRows, historyUser]);
  /* "User" filter choices: everyone who recorded an entry, A–Z (+ "No user" for old entries). */
  const historyUserOptions = useMemo(() => {
    const names = new Set();
    let unnamed = false;
    stockFromDatabase.forEach((row) => { if (row.recordedBy) names.add(row.recordedBy); else unnamed = true; });
    return [
      { value: '', label: 'All users' },
      ...[...names].sort((a, b) => a.localeCompare(b)).map((name) => ({ value: name, label: name })),
      ...(unnamed ? [{ value: NO_USER, label: 'No user recorded' }] : []),
    ];
  }, [stockFromDatabase]);

  /* Rows per page (2026-11-07): "Fit screen" (as many as fit, the old way),
     10, 25, 50 or All — chosen under the table, remembered in this browser.
     Stock and History share the choice. */
  /* ===== NO "ALL" OPTION (2026-11-19) ===== drawing thousands of rows froze the table; a saved "All" falls back to Fit screen */
  const [rowsChoice, setRowsChoice] = useRowsChoice('stock-control', 'fit', ['fit', '10', '25', '50']);
  // Show at least 11 rows per page (phones: 11 cards); the table box can scroll.
  const fitSize = useRowsThatFit(rowsChoice === 'fit' ? tableBox : null, {
    min: 11,
    fallback: 11,
    deps: [view, stockLoading, tableRows.length > 0, historyRows.length > 0],
  });
  // Not "Fit screen": rows keep their normal height (no stretching to the box).
  useEffect(() => {
    if (!tableBox || rowsChoice === 'fit') return;
    tableBox.style.removeProperty('--fit-row-height');
    delete tableBox.dataset.fitRows;
  }, [tableBox, rowsChoice]);
  const PAGE_SIZE = rowsFor(rowsChoice) ?? fitSize;
  const showAll = PAGE_SIZE === Infinity;
  const pageSlice = (rows, pageNumber) => (showAll ? rows : rows.slice((pageNumber - 1) * PAGE_SIZE, pageNumber * PAGE_SIZE));
  const pageCount = showAll ? 1 : Math.max(1, Math.ceil(tableRows.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageRows = pageSlice(tableRows, currentPage);
  const historyPageCount = showAll ? 1 : Math.max(1, Math.ceil(historyRows.length / PAGE_SIZE));
  const currentHistoryPage = Math.min(historyPage, historyPageCount);
  const historyPageRows = pageSlice(historyRows, currentHistoryPage);
  const chooseRows = (next) => { setRowsChoice(next); setPage(1); setHistoryPage(1); };
  // A new search or sort starts again at page 1.
  useEffect(() => { setPage(1); setHistoryPage(1); }, [query, sortBy, sortDir, historyUser]);
  // "New" entries: this user's read state, loaded once (2026-12-05).
  useEffect(() => {
    let active = true;
    fetch('/api/stock-read', { headers: { Accept: 'application/json' }, cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => { if (active && data) setReadState({ readAt: data.readAt, readIds: new Set(data.readIds || []) }); })
      .catch(() => {});
    return () => { active = false; };
  }, []);
  // History ticks only count for entries that still show (search / user filter).
  useEffect(() => {
    const shown = new Set(historyRows.map(({ id }) => id));
    setHistorySelected((prev) => {
      const next = new Set([...prev].filter((id) => shown.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [historyRows]);
  // Ticks only count for entries that still match the search: an entry hidden
  // by a search (or removed) is unticked, so "Clear stock (N)" never counts
  // something you can't see.
  useEffect(() => {
    const shown = new Set(tableRows.map(({ id }) => id));
    setSelectedIds((prev) => {
      const next = new Set([...prev].filter((id) => shown.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [tableRows]);

  /* ===== EXPORT: EXCEL OR PDF, FOR A TIME PERIOD (2026-12-03, panel) =====
     Export ▾ → Excel file / PDF file → "Choose the time period". The file has
     the entries of the current view (search included) dated inside the
     period. Both files have the same columns. */
  const STOCK_EXPORT_HEADERS = ['Date', 'Product', 'Variant', 'Type', 'Change', 'QTY', 'Stock Status', 'Notes', 'Recorded By', `Unit Price (${currency})`];
  const STOCK_EXPORT_NOTE = 'Change is the signed quantity of each transaction; QTY is the product stock right after that transaction. Stock Status reflects current stock.';
  const stockRowsInPeriod = (period) => visibleRows.filter(({ row }) => {
    const day = String(row.date || '').slice(0, 10);
    return (!period?.from || day >= period.from) && (!period?.to || day <= period.to);
  });
  const exportStockFile = async (format, period) => {
    const rowsToExport = stockRowsInPeriod(period);
    if (rowsToExport.length === 0) {
      throw new Error(`No stock entries in ${periodLabel(period)}${query.trim() ? ' that match the search' : ''}.`);
    }
    if (format === 'pdf') exportStockPdf(rowsToExport, period);
    else await exportStockReport(rowsToExport, period);
  };
  /* The values of each exported row (shared by the Excel file and the PDF). */
  const stockExportBody = (rowsToExport) => rowsToExport.map(({ row, totalQty, change, balanceAfter }) => {
      const product = productById.get(row.productId);
      const status = stockStatusFor({
        ...row,
        safetyStock: product?.safetyStock,
        annualDemand: product?.annualDemand || product?.demandFromHistory,
        leadTimeDays: product?.leadTimeDays,
        remainingStock: totalQty,
      }, safetyStock);
      const parsedDate = new Date(`${row.date}T00:00:00`);
      const date = Number.isNaN(parsedDate.getTime())
        ? String(row.date || '')
        : parsedDate.toLocaleDateString('en-PH', { day: '2-digit', month: 'short', year: 'numeric' });

      return {
        values: [
          date,
          row.productName,
          row.variantName || '—',
          movementLabel(row.type),
          change,
          balanceAfter,
          STATUS_LABEL[shownStatusFor(status, product)] || status,
          row.notes || '—',
          row.recordedBy || '—',
          row.unitPrice != null ? Number(row.unitPrice) : '—',
        ],
        status,
      };
    });

  /* PDF of the same rows and columns (a real .pdf file, src/utils/simplePdf.js). */
  const exportStockPdf = (rowsToExport, period) => {
    const label = periodLabel(period);
    const body = stockExportBody(rowsToExport);
    const blob = buildTablePdf({
      title: 'Stock Movement Report',
      subtitle: query.trim() ? `Filtered by: ${query.trim()}` : 'Every stock entry in the period',
      period: label,
      summary: [
        { label: 'Records', value: rowsToExport.length.toLocaleString() },
        { label: 'Products', value: new Set(rowsToExport.map(({ row }) => row.productId)).size.toLocaleString() },
        { label: 'Stock In', value: rowsToExport.filter(({ row }) => row.type === 'Stock In').length.toLocaleString() },
        { label: 'Stock Out', value: rowsToExport.filter(({ row }) => row.type === 'Stock Out').length.toLocaleString() },
      ],
      headers: STOCK_EXPORT_HEADERS,
      widths: [1.1, 2.1, 1.2, 1, 0.8, 0.8, 1.1, 2.2, 1.3, 1.1],
      align: ['left', 'left', 'center', 'center', 'center', 'center', 'center', 'center', 'center', 'center'],
      rows: body.map(({ values }) => values.map((value, column) => {
        if (column === 4) return `${Number(value) > 0 ? '+' : ''}${value}`;
        if (column === 9 && typeof value === 'number') return formatCurrency(value);
        return String(value ?? '—');
      })),
      notes: [STOCK_EXPORT_NOTE],
    });
    downloadBlob(blob, `stock-movement-report-${periodFileTag(period)}.pdf`);
  };

  /* ===== FORMATTED EXCEL REPORT ===== */
  const exportStockReport = async (rowsToExport, period) => {
    let XLSX;
    try {
      ({ default: XLSX } = await import('xlsx-js-style'));
    } catch (error) {
      console.error('Could not load spreadsheet export support:', error);
      throw new Error('The Excel export could not be loaded. Please refresh the page and try again.');
    }
    const headers = STOCK_EXPORT_HEADERS;
    const exportedAt = new Date().toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' });
    const uniqueProducts = new Set(rowsToExport.map(({ row }) => row.productId)).size;
    const stockInCount = rowsToExport.filter(({ row }) => row.type === 'Stock In').length;
    const stockOutCount = rowsToExport.filter(({ row }) => row.type === 'Stock Out').length;
    const bodyRows = stockExportBody(rowsToExport);
    const label = periodLabel(period);

    const rows = [
      ['GGG INVENTORY MANAGEMENT SYSTEM'],
      ['STOCK MOVEMENT REPORT'],
      [`Period: ${label}  ·  Generated: ${exportedAt}`, '', '', '', '', '', '', '', '', `Records: ${rowsToExport.length}`],
      ['MOVEMENT SUMMARY', '', '', '', '', '', '', '', ''],
      [],
      [],
      ['MOVEMENT RECORDS', '', '', '', '', '', '', '', ''],
      headers,
      ...bodyRows.map(({ values }) => values),
      [],
      ['Report scope', `${label}${query.trim() ? ` · Filtered by: ${query.trim()}` : ' · All records in the current view'}`],
      ['Note', STOCK_EXPORT_NOTE],
    ];
    const worksheet = XLSX.utils.aoa_to_sheet(rows);
    const lastDataRow = 7 + bodyRows.length;

    worksheet['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 9 } },
      { s: { r: 1, c: 0 }, e: { r: 1, c: 9 } },
      { s: { r: 3, c: 0 }, e: { r: 3, c: 9 } },
      { s: { r: 6, c: 0 }, e: { r: 6, c: 9 } },
      { s: { r: 9 + bodyRows.length, c: 1 }, e: { r: 9 + bodyRows.length, c: 9 } },
      { s: { r: 10 + bodyRows.length, c: 1 }, e: { r: 10 + bodyRows.length, c: 9 } },
    ];
    worksheet['!cols'] = [
      { wch: 17 }, { wch: 25 }, { wch: 17 }, { wch: 16 }, { wch: 13 },
      { wch: 14 }, { wch: 17 }, { wch: 34 }, { wch: 20 }, { wch: 14 },
    ];
    worksheet['!rows'] = [
      { hpt: 30 }, { hpt: 25 }, { hpt: 22 }, { hpt: 21 }, { hpt: 22 }, { hpt: 30 },
      { hpt: 22 }, { hpt: 25 },
      ...bodyRows.map(() => ({ hpt: 22 })),
    ];
    worksheet['!autofilter'] = { ref: `A8:J${lastDataRow + 1}` };
    worksheet['!freeze'] = {
      xSplit: 0,
      ySplit: 8,
      topLeftCell: 'A9',
      activePane: 'bottomLeft',
      state: 'frozen',
    };
    worksheet['!views'] = [{ showGridLines: false }];

    const setCellStyle = (cell, style) => {
      if (worksheet[cell]) worksheet[cell].s = style;
    };
    const border = { bottom: { style: 'thin', color: { rgb: 'D9E2EC' } } };
    const summaryLabel = {
      font: { name: 'Aptos', sz: 10, bold: true, color: { rgb: 'FFFFFF' } },
      fill: { fgColor: { rgb: '176B57' } },
      alignment: { horizontal: 'center', vertical: 'center' },
    };
    const summaryValue = {
      font: { name: 'Aptos', sz: 15, bold: true, color: { rgb: '163A32' } },
      fill: { fgColor: { rgb: 'EAF4F0' } },
      alignment: { horizontal: 'center', vertical: 'center' },
      border,
    };
    setCellStyle('A1', {
      font: { name: 'Aptos Display', sz: 18, bold: true, color: { rgb: 'FFFFFF' } },
      fill: { fgColor: { rgb: '123B32' } },
      alignment: { vertical: 'center' },
    });
    setCellStyle('A2', {
      font: { name: 'Aptos Display', sz: 15, bold: true, color: { rgb: '176B57' } },
      alignment: { vertical: 'center' },
    });
    setCellStyle('A3', {
      font: { name: 'Aptos', sz: 10, color: { rgb: '5B6877' } },
      alignment: { vertical: 'center' },
    });
    setCellStyle('J3', {
      font: { name: 'Aptos', sz: 10, bold: true, color: { rgb: '176B57' } },
      alignment: { horizontal: 'right', vertical: 'center' },
    });
    setCellStyle('A4', {
      font: { name: 'Aptos', sz: 11, bold: true, color: { rgb: '176B57' } },
      fill: { fgColor: { rgb: 'EAF4F0' } },
      alignment: { vertical: 'center' },
    });
    setCellStyle('A7', {
      font: { name: 'Aptos', sz: 11, bold: true, color: { rgb: '176B57' } },
      fill: { fgColor: { rgb: 'EAF4F0' } },
      alignment: { vertical: 'center' },
    });
    const summaryRanges = [
      ['A', 'B', 'Records', rowsToExport.length],
      ['C', 'D', 'Products', uniqueProducts],
      ['E', 'F', 'Stock In', stockInCount],
      ['G', 'J', 'Stock Out', stockOutCount],
    ];
    summaryRanges.forEach(([start, end, label, value]) => {
      setCellStyle(`${start}5`, summaryLabel);
      setCellStyle(`${start}6`, summaryValue);
      worksheet[`${start}6`] = { t: 'n', v: value, s: summaryValue };
      worksheet['!merges'].push(
        { s: { r: 4, c: XLSX.utils.decode_col(start) }, e: { r: 4, c: XLSX.utils.decode_col(end) } },
        { s: { r: 5, c: XLSX.utils.decode_col(start) }, e: { r: 5, c: XLSX.utils.decode_col(end) } },
      );
      worksheet[`${start}5`] = { t: 's', v: label, s: summaryLabel };
    });
    headers.forEach((_, column) => {
      const address = XLSX.utils.encode_cell({ r: 7, c: column });
      if (worksheet[address]) {
        worksheet[address].s = {
          font: { name: 'Aptos', sz: 10, bold: true, color: { rgb: 'FFFFFF' } },
          fill: { fgColor: { rgb: '244B43' } },
          alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
          border: { bottom: { style: 'medium', color: { rgb: '176B57' } } },
        };
      }
    });
    bodyRows.forEach(({ status }, index) => {
      const rowIndex = index + 8;
      for (let column = 0; column < headers.length; column += 1) {
        const address = XLSX.utils.encode_cell({ r: rowIndex, c: column });
        if (worksheet[address]) {
          worksheet[address].s = {
            font: { name: 'Aptos', sz: 10, color: { rgb: '253247' } },
            fill: { fgColor: { rgb: index % 2 === 0 ? 'FFFFFF' : 'F5F8FA' } },
            alignment: { vertical: 'center', wrapText: column === 7 },
            border,
          };
        }
      }
      const changeCell = worksheet[XLSX.utils.encode_cell({ r: rowIndex, c: 4 })];
      if (changeCell) {
        changeCell.z = '+0;-0;0';
        changeCell.s = {
          ...changeCell.s,
          font: { name: 'Aptos', sz: 10, bold: true, color: { rgb: changeCell.v < 0 ? 'B42318' : '16804A' } },
          alignment: { horizontal: 'center', vertical: 'center' },
        };
      }
      const statusCell = worksheet[XLSX.utils.encode_cell({ r: rowIndex, c: 6 })];
      if (statusCell) {
        const statusColor = status === 'critical' || status === 'outofstock'
          ? ['FCE8E6', 'B42318']
          : status === 'warning'
            ? ['FFF4D6', '8A5A00']
            : ['E8F5EE', '16804A'];
        statusCell.s = {
          ...statusCell.s,
          font: { name: 'Aptos', sz: 10, bold: true, color: { rgb: statusColor[1] } },
          fill: { fgColor: { rgb: statusColor[0] } },
          alignment: { horizontal: 'center', vertical: 'center' },
        };
      }
    });

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Stock Movement Report');
    workbook.Props = {
      Title: 'Stock Movement Report',
      Subject: 'Inventory stock movement and current quantity',
      Author: 'GGG Inventory Management System',
      CreatedDate: new Date(),
    };
    XLSX.writeFile(workbook, `stock-movement-report-${periodFileTag(period)}.xlsx`);
  };

  const selectedProductIds = [...new Set(
    stockFromDatabase
      // Deleted products can't be cleared (they're kept only as history).
      .filter((row) => selectedIds.has(row.id) && !row.productDeleted)
      .map((row) => row.productId)
  )];

  /* ===== HISTORY: TICK SEVERAL ENTRIES (2026-12-05) =====
     "Select all" = the entries on this page that can be deleted (entries of a
     deleted product are kept as history only). */
  const readAtTime = readState?.readAt ? new Date(readState.readAt).getTime() : null;
  const isNewEntry = (row) => readAtTime !== null && row.createdAt
    && new Date(row.createdAt).getTime() > readAtTime && !readState.readIds.has(row.id);
  const newEntryCount = readAtTime === null ? 0 : stockFromDatabase.filter((row) => isNewEntry(row)).length;
  const saveRead = async (body) => {
    try {
      const response = await apiFetch('/api/stock-read', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
      });
      if (response.ok) {
        const data = await response.json();
        setReadState({ readAt: data.readAt, readIds: new Set(data.readIds || []) });
      }
    } catch { /* stays highlighted; the next click tries again */ }
  };
  const markEntryRead = (row) => {
    if (!isNewEntry(row)) return;
    setReadState((prev) => (prev ? { ...prev, readIds: new Set(prev.readIds).add(row.id) } : prev));
    saveRead({ id: row.id });
  };
  const markAllRead = () => {
    setReadState((prev) => (prev ? { readAt: new Date().toISOString(), readIds: new Set() } : prev));
    saveRead({ all: true });
  };

  const historyTickableRows = historyPageRows.filter(({ row }) => !row.productDeleted);
  const historyAllSelected = historyTickableRows.length > 0
    && historyTickableRows.every(({ id }) => historySelected.has(id));
  const toggleHistoryAll = () => {
    setHistorySelected((prev) => {
      const next = new Set(prev);
      historyTickableRows.forEach(({ id }) => (historyAllSelected ? next.delete(id) : next.add(id)));
      return next;
    });
  };
  const toggleHistoryRow = (id) => {
    setHistorySelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  // "Select all" = the rows on this page (the ones you can see).
  const allSelected =
    pageRows.length > 0 &&
    pageRows.every(({ id }) => selectedIds.has(id));

  const toggleSelectAll = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        pageRows.forEach(({ id }) => next.delete(id));
      } else {
        pageRows.forEach(({ id }) => next.add(id));
      }
      return next;
    });
  };

  const toggleSelectRow = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const openAddModal = () => {
    setFormData({ ...emptyForm, date: todayLocal(), qty: '1', recordedBy: currentUserName });
    priceTypedRef.current = false;
    setEditId(null);
    setOpeningStock('');
    approvedUnusualRef.current.clear();
    setIsModalOpen(true);
  };

  /* ===== SAVE OPENING STOCK =====
     Records the product's starting quantity as the first Stock In movement, so
     it shows as a row and the ledger stays the single source of truth. Allowed
     only before any other movement exists. */
  /* Unit Price is required on every Stock In / Stock Out (0 is allowed). */
  const PRICE_REQUIRED_MESSAGE = 'Enter the unit price: cost per unit for Stock In, selling price per unit for Stock Out.';
  // Older count corrections have no price, so their notes can be edited without one.
  const editingCorrection = editId !== null && stockFromDatabase.find((row) => row.id === editId)?.type === 'Adjustment';
  const priceMissing = () => !editingCorrection && (formData.unitPrice === '' || !(Number(formData.unitPrice) >= 0));

  const handleSaveOpeningStock = async () => {
    if (priceMissing()) {
      setStockError(PRICE_REQUIRED_MESSAGE);
      return;
    }
    const value = Number(openingStock);
    if (!Number.isInteger(value) || value < 1) {
      setStockError('Enter an opening stock of 1 or more.');
      return;
    }
    if (value > MAX_QTY) {
      setStockError(`The quantity can have at most 4 digits (up to ${MAX_QTY.toLocaleString()}).`);
      return;
    }
    if (askIfUnusual('opening', value, () => handleSaveOpeningStock())) return;
    setOpeningSaving(true);
    try {
      const response = await apiFetch('/api/stock-movements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          productId: formData.productId,
          productName: formData.productName,
          variantName: formData.variantName || null,
          type: 'Stock In',
          qty: value,
          unitPrice: formData.unitPrice === '' ? null : Number(formData.unitPrice),
          notes: formData.notes || 'Opening stock',
          recordedBy: formData.recordedBy || null,
          date: formData.date || null,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const validationError = result.errors ? Object.values(result.errors).flat()[0] : result.message;
        throw new Error(validationError || `Could not set opening stock (${response.status}).`);
      }
      setStockError('');
      closeModal();
      await refreshStockData();
      await loadStockActivities();
      onInventoryChanged?.();
    } catch (error) {
      setStockError(error.message || 'Could not set opening stock.');
    } finally {
      setOpeningSaving(false);
    }
  };

  const openEditModal = (id) => {
    const movement = stockFromDatabase.find((row) => row.id === id);
    if (!movement) return;
    const change = signedQty(movement);
    setFormData({
      ...emptyForm,
      date: movement.date || '',
      productId: movement.productId || '',
      productName: movement.productName || '',
      variantName: movement.variantName || '',
      category: movement.category || '',
      type: change < 0 ? 'Stock Out' : 'Stock In',
      qty: '0',
      unitPrice: movement.unitPrice != null ? String(movement.unitPrice) : '',
      notes: movement.notes || '',
      // The server keeps the original recorder on edits; it only fills
      // this in when an older row has none.
      recordedBy: movement.recordedBy || currentUserName,
    });
    setEditId(id);
    setIsModalOpen(true);
  };

  const clearProductStock = async (productId, refresh = true, reportError = true) => {
    try {
      const response = await apiFetch(`/api/stock-movements/products/${encodeURIComponent(productId)}`, {
        method: 'DELETE',
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.message || `Delete failed (${response.status}).`);
      }
      setSelectedIds((prev) => {
        const next = new Set(prev);
        stockFromDatabase
          .filter((row) => row.productId === productId)
          .forEach((row) => next.delete(row.id));
        return next;
      });
      if (refresh) {
        await refreshStockData();
        await loadStockActivities();
        onInventoryChanged?.();
      }
      return true;
    } catch (error) {
      if (reportError) setStockError(error.message || 'Could not clear stock for this product.');
      return error.message || 'Could not clear stock for this product.';
    }
  };

  const requestClearProductStock = async (productId) => {
    const product = productById.get(productId);
    if (!product) {
      setStockError('Could not find this product. Refresh the stock list and try again.');
      return;
    }
    setConfirmDelete({ kind: 'clear', productId, productName: product.name });
  };

  // Delete ONE stock entry. The server removes it and puts the product's
  // stock back to what it was before that entry (same as it never happened).
  /* ===== DELETE FROM HISTORY (2026-11-22) =====
     The History tab can delete ANY entry (e.g. a sale saved by mistake),
     not only the newest one. If a Correction was saved after it for the
     same product + variant, the popup says so: that Correction would
     otherwise keep its difference and leave the stock off. */
  const requestDeleteSingleEntry = (stock, { fromHistory = false } = {}) => {
    const change = signedQty(stock);
    const key = variantKeyOf(stock);
    const laterCorrection = fromHistory && stockFromDatabase.some((row) => (
      row.id !== stock.id
      && row.type === 'Adjustment'
      && variantKeyOf(row) === key
      && (String(row.date) > String(stock.date)
        || (String(row.date) === String(stock.date) && Number(row.id) > Number(stock.id)))
    ));
    setConfirmDelete({
      kind: 'entry',
      stock,
      fromHistory,
      laterCorrection,
      changeText: `${change >= 0 ? '+' : '−'}${Math.abs(change)}`,
    });
  };

  const deleteSingleEntry = async (stock) => {
    try {
      const response = await apiFetch(`/api/stock-movements/${encodeURIComponent(stock.id)}`, {
        method: 'DELETE',
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        const firstError = result.errors ? Object.values(result.errors).flat()[0] : null;
        throw new Error(firstError || result.message || `Delete failed (${response.status}).`);
      }
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(stock.id);
        return next;
      });
      setStockError('');
      setMergeNotice('');
      await refreshStockData();
      await loadStockActivities();
      onInventoryChanged?.();
    } catch (error) {
      setStockError(error.message || 'Could not delete this entry.');
    }
  };

  /* Delete the ticked History entries (2026-12-05): newest first, one by one
     with the same server check as a single delete (stock can't go below 0).
     Entries that can't be deleted stay ticked and their reasons are shown. */
  const requestDeleteSelectedEntries = () => {
    const entries = stockFromDatabase
      .filter((row) => historySelected.has(row.id) && !row.productDeleted)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)) || Number(b.id) - Number(a.id));
    if (entries.length === 0) return;
    const chosen = new Set(entries.map((row) => row.id));
    // A Correction saved after a ticked entry (same product + variant) that is NOT ticked.
    const laterCorrections = stockFromDatabase.filter((row) => (
      row.type === 'Adjustment' && !chosen.has(row.id)
      && entries.some((entry) => variantKeyOf(entry) === variantKeyOf(row)
        && (String(row.date) > String(entry.date) || (String(row.date) === String(entry.date) && Number(row.id) > Number(entry.id))))
    )).length;
    setConfirmDelete({ kind: 'entries', entries, laterCorrections });
  };

  const deleteSelectedEntries = async (entries) => {
    const failed = [];
    for (const entry of entries) {
      try {
        const response = await apiFetch(`/api/stock-movements/${encodeURIComponent(entry.id)}`, {
          method: 'DELETE',
          headers: { Accept: 'application/json' },
        });
        if (!response.ok) {
          const result = await response.json().catch(() => ({}));
          const firstError = result.errors ? Object.values(result.errors).flat()[0] : null;
          throw new Error(firstError || result.message || `Delete failed (${response.status}).`);
        }
      } catch (error) {
        failed.push({ entry, error: error.message || 'Could not delete this entry.' });
      }
    }
    setHistorySelected(new Set(failed.map(({ entry }) => entry.id)));
    setMergeNotice(failed.length === 0
      ? `${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} moved to the Trash Bin.`
      : '');
    setStockError(failed.length
      ? `${entries.length - failed.length} of ${entries.length} deleted. Not deleted: ${failed.map(({ entry, error }) => `${entry.productName} (${entry.date}): ${error}`).join(' ')}`
      : '');
    try {
      await refreshStockData();
      await loadStockActivities();
      if (failed.length < entries.length) onInventoryChanged?.();
    } catch (error) {
      setStockError(error.message || 'The stock list could not be refreshed.');
    }
  };

  // "Clear stock (N)": clear every selected product (after the popup).
  const requestClearSelectedProducts = () => {
    const products = selectedProductIds
      .map((productId) => productById.get(productId))
      .filter(Boolean);
    if (products.length === 0) return;
    setConfirmDelete({ kind: 'bulk', products });
  };

  const clearSelectedProducts = async (selectedProducts) => {
    const failedProducts = [];
    for (const product of selectedProducts) {
      const result = await clearProductStock(product.id, false, false);
      if (result !== true) failedProducts.push({ product, error: result });
    }
    try {
      await refreshStockData();
      await loadStockActivities();
      if (selectedProducts.length > failedProducts.length) onInventoryChanged?.();
      setStockError(failedProducts.length
        ? failedProducts.map(({ product, error }) => `${product.name}: ${error}`).join(' ')
        : '');
    } catch (error) {
      setStockError(error.message || 'The stock list could not be refreshed.');
    }
    setSelectedIds(new Set(
      stockFromDatabase
        .filter((row) => failedProducts.some(({ product }) => product.id === row.productId))
        .map((row) => row.id)
    ));
  };

  // Runs when the user presses the red button in the delete popup.
  const confirmDeleteAction = async () => {
    if (!confirmDelete || deleteBusy) return;
    setDeleteBusy(true);
    try {
      if (confirmDelete.kind === 'entry') {
        await deleteSingleEntry(confirmDelete.stock);
      } else if (confirmDelete.kind === 'entries') {
        await deleteSelectedEntries(confirmDelete.entries);
      } else if (confirmDelete.kind === 'bulk') {
        await clearSelectedProducts(confirmDelete.products);
      } else {
        await clearProductStock(confirmDelete.productId);
      }
    } finally {
      setDeleteBusy(false);
      setConfirmDelete(null);
    }
  };

  const closeModal = () => {
    setIsModalOpen(false);
    setEditId(null);
  };

  /* Date box calendar (2026-11-11): our own calendar instead of the
     browser's, same look as Seasonal Adjustments; future days blocked. */
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const dateTriggerRef = useRef(null);
  useEffect(() => { if (!isModalOpen) setDatePickerOpen(false); }, [isModalOpen]);

  const handleFormChange = (e) => {
    const { name } = e.target;
    const value = name === 'qty' ? limitQtyDigits(e.target.value) : e.target.value;
    if (name === 'unitPrice') priceTypedRef.current = true;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  /* The counter is a positive quantity (never below 1). */
  const adjustQuantity = (amount) => {
    setFormData((prev) => {
      const current = Number.isInteger(Number(prev.qty)) ? Number(prev.qty) : 1;
      return { ...prev, qty: String(Math.min(MAX_QTY, Math.max(1, current + amount))) };
    });
  };

  const handleSave = async (e, { confirmed = false } = {}) => {
    // The product box is a themed dropdown now (no browser "required" check).
    if (!formData.productId) {
      e?.preventDefault?.();
      setStockError('Choose a product first.');
      return;
    }
    if (priceMissing()) {
      e?.preventDefault?.();
      setStockError(PRICE_REQUIRED_MESSAGE);
      return;
    }
    e?.preventDefault?.();

    /* No movements yet → the form is in Opening Stock mode: set the starting
       balance directly instead of recording a movement. */
    if (canSetOpeningStock) {
      await handleSaveOpeningStock();
      return;
    }

    /* Editing updates only the details (variant, price, notes, recorded by)
       and keeps the entry's quantity as it is. Stock is changed with the
       − / + buttons in the QTY column, not here. */
    if (editId !== null) {
      /* A sale's price was changed (2026-12-05, team): it becomes the price for
         NEW sales (the product's Selling price) and this past sale keeps its own
         price. No pop-up (team: keep it simple). */
      const original = stockFromDatabase.find((row) => row.id === editId);
      const typedPrice = formData.unitPrice === '' ? null : Number(formData.unitPrice);
      const oldPrice = original?.unitPrice != null ? Number(original.unitPrice) : null;
      const saleRepriced = original && original.type === 'Stock Out' && typedPrice !== null && typedPrice !== oldPrice;
      const forNewSales = saleRepriced;
      const otherDetailsChanged = original && (
        String(original.variantName || '') !== String(formData.variantName || '')
        || String(original.notes || '') !== String(formData.notes || '')
        || String(original.recordedBy || '') !== String(formData.recordedBy || '')
      );
      try {
        if (forNewSales) {
          const priceResponse = await apiFetch(`/api/products/${encodeURIComponent(original.productId)}/selling-price`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ sellingPrice: typedPrice }),
          });
          const priceResult = await priceResponse.json().catch(() => ({}));
          if (!priceResponse.ok) {
            const priceError = priceResult.errors ? Object.values(priceResult.errors).flat()[0] : priceResult.message;
            throw new Error(priceError || `Could not save the selling price (${priceResponse.status}).`);
          }
        }
        if (!forNewSales || otherDetailsChanged) {
          const response = await apiFetch(`/api/stock-movements/${editId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              detailsOnly: true,
              variantName: formData.variantName || null,
              notes: formData.notes || null,
              recordedBy: formData.recordedBy || null,
              // "Use for new sales": this past sale keeps its own price.
              unitPrice: forNewSales ? oldPrice : typedPrice,
            }),
          });
          const result = await response.json().catch(() => ({}));
          if (!response.ok) {
            const validationError = result.errors ? Object.values(result.errors).flat()[0] : result.message;
            throw new Error(validationError || `Save failed (${response.status}).`);
          }
        }
        if (forNewSales) {
          setMergeNotice(`New sales of ${original.productName} will use ${formatCurrency(typedPrice)}. Past sales keep their own price.`);
        }
        setStockError('');
        closeModal();
        await refreshStockData();
        await loadStockActivities();
        if (historyProduct && historyProduct !== '—') await loadStockActivities(historyProduct);
      } catch (error) {
        setStockError(error.message || 'Could not save the changes.');
      }
      return;
    }

    /* Quantity is a positive number; the Type decides Stock In or Stock Out. */
    const amount = Number(formData.qty);
    if (!Number.isInteger(amount) || amount < 1) {
      setStockError('Enter a quantity of 1 or more.');
      return;
    }
    if (amount > MAX_QTY) {
      setStockError(`The quantity can have at most 4 digits (up to ${MAX_QTY.toLocaleString()}).`);
      return;
    }
    if (askIfUnusual('form', amount, () => handleSave(null, { confirmed }))) return;

    if (currentOnHand === null || currentOnHand < 0) {
      setStockError('The selected product does not have a valid current stock balance. Refresh stock data and try again.');
      return;
    }

    const isStockOut = formData.type === 'Stock Out';
    if (isStockOut && currentOnHand - amount < 0) {
      setStockError(`Only ${currentOnHand} on hand — a Stock Out of ${amount} would make the total negative.`);
      return;
    }
    // Same product listed once per variant: the variant's own count must not
    // go below zero either (the product total alone let one variant go negative).
    if (isStockOut && String(formData.variantName || '').trim() !== '') {
      const variantOnHand = variantData.stockByKey.get(
        variantKeyOf({ productId: formData.productId, productName: formData.productName, variantName: formData.variantName })
      ) ?? 0;
      if (variantOnHand - amount < 0) {
        setStockError(`Only ${Math.max(0, variantOnHand)} of ${formData.productName} (${formData.variantName}) on hand — a Stock Out of ${amount} would make this variant negative.`);
        return;
      }
    }

    // Safety-stock confirmation: the sale is allowed, but only after the user
    // confirms they want to use the units kept in reserve.
    if (isStockOut && safetyReached && !confirmed) {
      setConfirmSale({ ...safetyReached, productName: formData.productName });
      return;
    }
    setConfirmSale(null);

    const crossedSafety = safetyCrossing;   // captured before saving
    const payload = {
      productId: formData.productId,
      productName: formData.productName,
      variantName: formData.variantName,
      notes: formData.notes || null,
      recordedBy: formData.recordedBy || null,
      date: formData.date || null,
      type: isStockOut ? 'Stock Out' : 'Stock In',
      qty: amount,
      unitPrice: formData.unitPrice === '' ? null : Number(formData.unitPrice),
    };

    try {
      const response = await apiFetch(editId === null ? '/api/stock-movements' : `/api/stock-movements/${editId}`, {
        method: editId === null ? 'POST' : 'PUT',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      });

      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const validationError = result.errors ? Object.values(result.errors).flat()[0] : result.message;
        throw new Error(validationError || `Save failed (${response.status}).`);
      }

      closeModal();
      if (result.merged) {
        const sign = payload.type === 'Stock Out' ? '−' : '+';
        setMergeNotice(
          `${payload.productName}: ${sign}${result.addedQty} was added to today's entry `
          + `(${sign}${result.mergedFromQty} → ${sign}${result.qty}), so no new row was created.`
        );
        /* ===== SHOW WHERE IT WENT (2026-11-22) ===== the row it was added
           to flashes, so it doesn't look like the entry disappeared. */
        if (payload.productId) {
          setHighlightId(payload.productId);
          setTimeout(() => setHighlightId(null), 2600);
        }
      } else {
        setMergeNotice('');
      }
      setSafetyAlert(crossedSafety
        ? { ...crossedSafety, productId: payload.productId, productName: payload.productName }
        : null);
      await refreshStockData();
      await loadStockActivities();
      if (historyProduct && historyProduct !== '—') await loadStockActivities(historyProduct);
      onInventoryChanged?.();
    } catch (error) {
      console.error('Could not save stock movement:', error);
      setStockError(error.message || 'Could not save stock movement.');
    }
  };

  /* ===== QUICK − / + / ✓ (QTY column) =====
     − and + only change a draft amount for that row (nothing is saved yet),
     so they can be pressed many times. ✓ creates a distinct ledger movement
     for the selected row's product and variant. The source movement ID is
     checked by the backend, and quick adjustments never merge into another
     same-day row. Stock remains a product-wide balance. */
  // Draft amount per row id, e.g. { 12: +3, 15: -2 }. Not saved until ✓.
  const [pendingQty, setPendingQty] = useState({});
  /* ===== PRICE CELL (2026-12-05, team: "make the price adjustable like the QTY") =====
     The Stock tab's Price = the price the NEXT sale uses (the product's Selling
     price, else the last selling price). Type a new price → ✓ saves it for new
     sales; past sales keep their own price. ↺ / Esc discards. Keyed by product. */
  const [typedPrice, setTypedPrice] = useState({});
  const [priceBusy, setPriceBusy] = useState(new Set());
  const clearTypedPrice = (productId) => setTypedPrice((prev) => { const next = { ...prev }; delete next[productId]; return next; });
  const pendingFor = (rowId) => pendingQty[rowId] || 0;

  const stepPending = (row, direction) => {
    // A typed count is waiting: − / + adjust that count instead.
    if (typedQty[row.id] !== undefined) {
      const current = Number.parseInt(typedQty[row.id], 10);
      const base = Number.isFinite(current) ? current : variantStockOf(row);
      setTypedQty((prev) => ({ ...prev, [row.id]: String(Math.max(0, base + direction)) }));
      return;
    }
    const product = productById.get(row.productId);
    const onHand = Number(product?.stock);
    if (!Number.isInteger(onHand)) return;
    const variantOnHand = variantStockOf(row);
    setPendingQty((prev) => {
      const next = (prev[row.id] || 0) + direction;
      if (onHand + next < 0 || variantOnHand + next < 0) return prev; // never below 0 on hand
      const updated = { ...prev };
      if (next === 0) delete updated[row.id];
      else updated[row.id] = next;
      return updated;
    });
  };

  /* ===== TYPED COUNT (the QTY box) =====
     Clicking the number and typing the real count saves a Correction for
     that product + variant (a physical count — not counted as a sale).
     − / + without typing still save Stock In / Stock Out exactly as before. */
  const [typedQty, setTypedQty] = useState({});   // e.g. { 12: '4' }
  const variantStockOf = (row) => variantData.stockByKey.get(variantKeyOf(row)) ?? 0;
  const typedCountFor = (rowId) => {
    const value = Number.parseInt(typedQty[rowId] ?? '', 10);
    return Number.isFinite(value) ? value : null;
  };
  const typeCount = (row, raw) => {
    const text = String(raw).replace(/\s+/g, '');
    // Up to 6 digits (999,999), so big products can be counted too (2026-11-22;
    // it was 4). A count is a total on hand, not an amount moved.
    if (!/^\d{0,6}$/.test(text)) return;
    setPendingQty((prev) => { const next = { ...prev }; delete next[row.id]; return next; });
    setTypedQty((prev) => ({ ...prev, [row.id]: text }));
  };
  const clearTyped = (rowId) => setTypedQty((prev) => { const next = { ...prev }; delete next[rowId]; return next; });
  /* Leaving the box empty or unchanged puts the saved count back. */
  const tidyTyped = (row) => {
    const value = typedCountFor(row.id);
    if (typedQty[row.id] !== undefined && (value === null || value === variantStockOf(row))) clearTyped(row.id);
  };

  const applyCount = async (row, { skipUndo = false } = {}) => {
    const product = productById.get(row.productId);
    const counted = typedCountFor(row.id);
    const variantOnHand = variantStockOf(row);
    if (!product || counted === null || counted === variantOnHand || quickBusy.has(row.id)) return;
    // Undo a sale instead? (count went up on a product sold today)
    if (!skipUndo && counted > variantOnHand && offerUndoSale(row, counted - variantOnHand, 'count')) return;
    // "Unusual" means a big CHANGE (e.g. an extra zero), not a big count.
    if (askIfUnusual(`row-${row.id}`, Math.abs(counted - variantOnHand), () => applyCount(row, { skipUndo: true }))) return;
    const before = Number(product.stock);
    // The server's correction rule sets the PRODUCT total to the counted
    // number, so send the total changed by this variant's difference.
    const after = before + (counted - variantOnHand);
    if (!Number.isInteger(before) || after < 0) {
      setStockError(`${product.name} has only ${before} on hand in total — this count would make it negative.`);
      return;
    }
    const safetyInfo = { productId: product.id, productName: product.name, safetyStock: product.safetyStock };
    const crossed = after < before ? safetyCrossingFor(safetyInfo, before, after, safetyStock) : null;

    setQuickBusy((prev) => new Set(prev).add(row.id));
    try {
      const response = await apiFetch('/api/stock-movements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          productId: product.id,
          productName: product.name,
          variantName: row.variantName || null,
          type: 'Adjustment',
          countedStock: after,
          notes: null,
          recordedBy: currentUserName || null,
          date: todayLocal(),
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const validationError = result.errors ? Object.values(result.errors).flat()[0] : result.message;
        throw new Error(validationError || `Could not save the count (${response.status}).`);
      }
      clearTyped(row.id);
      setStockError('');
      setMergeNotice('');
      setSafetyAlert(crossed ? { ...crossed, productId: product.id, productName: product.name } : null);
      await refreshStockData();
      await loadStockActivities();
      if (historyProduct && historyProduct !== '—') await loadStockActivities(historyProduct);
      onInventoryChanged?.();
    } catch (error) {
      setStockError(error.message || 'Could not save the count.');
    } finally {
      setQuickBusy((prev) => {
        const next = new Set(prev);
        next.delete(row.id);
        return next;
      });
    }
  };

  const clearPending = (rowId) => {
    setPendingQty((prev) => {
      const updated = { ...prev };
      delete updated[rowId];
      return updated;
    });
  };
  const resetQty = (rowId) => {
    clearTyped(rowId);
    clearPending(rowId);
  };

  /* ===== UNDO A SALE (2026-11-22) =====
     Before, pressing + (or typing a higher count) after a sale saved a NEW
     Stock In / Correction, so the sale stayed in the Dashboard chart. Now,
     when this product + variant was sold TODAY, a small box asks what the
     extra units are:
       - "Undo sale": today's sale is lowered on the server (an entry that
         reaches 0 goes to the Trash Bin), so the stock goes back AND the
         sales chart drops. Needs "Edit entries" in Role Access.
       - "New stock arrived" (+) / "Save as Correction" (typed count): the
         same as before.
     { row, amount, soldToday, kind: 'quick' | 'count' } while open. */
  const [undoChoice, setUndoChoice] = useState(null);
  const [undoBusy, setUndoBusy] = useState(false);
  const soldTodayFor = (row) => {
    const key = variantKeyOf(row);
    const today = todayLocal();
    return stockFromDatabase
      .filter((entry) => entry.type === 'Stock Out' && String(entry.date) === today && variantKeyOf(entry) === key)
      .reduce((sum, entry) => sum + (Number(entry.qty) || 0), 0);
  };
  /* True (and opens the box) when there is a sale today to undo. */
  const offerUndoSale = (row, amount, kind) => {
    if (!canEditStock) return false;
    const soldToday = soldTodayFor(row);
    if (soldToday <= 0) return false;
    setUndoChoice({ row, amount, soldToday, kind });
    return true;
  };
  const chooseNotUndo = () => {
    if (!undoChoice) return;
    const { row, kind } = undoChoice;
    setUndoChoice(null);
    if (kind === 'count') applyCount(row, { skipUndo: true });
    else applyPending(row, { skipUndo: true });
  };
  const confirmUndoSale = async () => {
    if (!undoChoice || undoBusy) return;
    const { row, amount } = undoChoice;
    const product = productById.get(row.productId);
    if (!product) return;
    setUndoBusy(true);
    try {
      const response = await apiFetch('/api/stock-movements/undo-sale', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ productId: product.id, variantName: row.variantName || null, qty: amount }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const validationError = result.errors ? Object.values(result.errors).flat()[0] : result.message;
        throw new Error(validationError || `Could not undo the sale (${response.status}).`);
      }
      setUndoChoice(null);
      resetQty(row.id);
      setStockError('');
      setSafetyAlert(null);
      setMergeNotice(`Sale undone: ${amount} ${product.name}${row.variantName ? ` (${row.variantName})` : ''} back in stock and removed from sales.`);
      await refreshStockData();
      await loadStockActivities();
      if (historyProduct && historyProduct !== '—') await loadStockActivities(historyProduct);
      onInventoryChanged?.();
    } catch (error) {
      setUndoChoice(null);
      setStockError(error.message || 'Could not undo the sale.');
    } finally {
      setUndoBusy(false);
    }
  };

  /* Last Stock In price per product + variant (2026-11-08). A Correction
     (typed count) has no price, so when it is a variant's newest entry the
     Price column shows this price instead of "—".
     Example: White — Stock In at $20, then a count of 28 → Price shows $20. */
  const lastStockInPriceByKey = useMemo(() => {
    const latest = new Map();
    stockFromDatabase.forEach((row) => {
      if (row.type !== 'Stock In' || row.unitPrice == null) return;
      const key = variantKeyOf(row);
      const current = latest.get(key);
      if (!current
        || new Date(row.date) - new Date(current.date) > 0
        || (row.date === current.date && Number(row.id) > Number(current.id))) {
        latest.set(key, row);
      }
    });
    return new Map([...latest].map(([key, row]) => [key, Number(row.unitPrice)]));
  }, [stockFromDatabase]);

  /* The product's Selling price (Products & Suppliers, 2026-12-05), or null. */
  const sellingPriceOf = (productId) => {
    const value = productById.get(productId)?.sellingPrice;
    return value == null || value === '' || !(Number(value) >= 0) ? null : Number(value);
  };

  /* Price the next sale of this product uses (shown in the Stock tab's Price cell). */
  const nextSalePriceFor = (productId, rowPrice) => sellingPriceOf(productId)
    ?? lastPriceFor(productId, 'Stock Out')
    ?? (rowPrice != null ? Number(rowPrice) : null);

  const saveSellingPrice = async (stock) => {
    const raw = typedPrice[stock.productId];
    if (raw === undefined) return;
    const price = raw.trim() === '' ? NaN : Number(raw.replace(/,/g, ''));
    if (!Number.isFinite(price) || price < 0 || price > 99999.99) {
      setStockError('Enter a price from 0 to 99,999.99.');
      return;
    }
    const rounded = Math.round(price * 100) / 100;
    if (rounded === nextSalePriceFor(stock.productId, stock.unitPrice)) { clearTypedPrice(stock.productId); return; }
    setPriceBusy((prev) => new Set(prev).add(stock.productId));
    try {
      const response = await apiFetch(`/api/products/${encodeURIComponent(stock.productId)}/selling-price`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ sellingPrice: rounded }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const firstError = result.errors ? Object.values(result.errors).flat()[0] : result.message;
        throw new Error(firstError || `Could not save the price (${response.status}).`);
      }
      clearTypedPrice(stock.productId);
      setStockError('');
      setMergeNotice(`New sales of ${stock.productName} will use ${formatCurrency(rounded)}. Past sales keep their own price.`);
      await refreshStockData();
      onInventoryChanged?.();
    } catch (error) {
      setStockError(error.message || 'Could not save the price.');
    } finally {
      setPriceBusy((prev) => { const next = new Set(prev); next.delete(stock.productId); return next; });
    }
  };

  const lastPriceFor = (productId, type) => {
    let latest = null;
    stockFromDatabase.forEach((row) => {
      if (row.productId !== productId || row.type !== type || row.unitPrice == null) return;
      if (!latest
        || new Date(row.date) - new Date(latest.date) > 0
        || (row.date === latest.date && Number(row.id) > Number(latest.id))) {
        latest = row;
      }
    });
    return latest ? Number(latest.unitPrice) : null;
  };

  const applyPending = async (row, { confirmed = false, skipUndo = false } = {}) => {
    const product = productById.get(row.productId);
    const amount = pendingFor(row.id);
    if (!product || amount === 0 || quickBusy.has(row.id)) return;
    // + on a product sold today: ask "undo the sale" or "new stock arrived".
    if (!skipUndo && amount > 0 && offerUndoSale(row, amount, 'quick')) return;

    const before = Number(product.stock);
    if (!Number.isInteger(before) || before < 0) {
      setStockError('This product does not have a valid stock balance. Refresh and try again.');
      return;
    }
    const after = before + amount;
    if (after < 0) {
      setStockError(`Only ${before} of ${product.name} on hand — you can't deduct ${Math.abs(amount)}.`);
      return;
    }

    const safetyInfo = { productId: product.id, productName: product.name, safetyStock: product.safetyStock };
    if (amount < 0 && !confirmed) {
      const reached = safetyReachedFor(safetyInfo, before, after, safetyStock);
      if (reached) {
        setConfirmSale({ ...reached, productName: product.name, quick: { row } });
        return;
      }
    }
    setConfirmSale(null);
    const crossed = amount < 0 ? safetyCrossingFor(safetyInfo, before, after, safetyStock) : null;

    const type = amount > 0 ? 'Stock In' : 'Stock Out';
    // Unit price: a sale uses the product's Selling price (2026-12-05); otherwise
    // the last price recorded for this product and type, then this row's price, then 0.
    const unitPrice = (type === 'Stock Out' ? sellingPriceOf(product.id) : null)
      ?? lastPriceFor(product.id, type) ?? (row.unitPrice != null ? Number(row.unitPrice) : 0);

    setQuickBusy((prev) => new Set(prev).add(row.id));
    try {
      const response = await apiFetch('/api/stock-movements', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          productId: product.id,
          productName: product.name,
          sourceMovementId: row.id,
          mergeSameDay: false,
          variantName: row.variantName || null,
          type,
          qty: Math.abs(amount),
          unitPrice,
          notes: null,
          recordedBy: currentUserName || null,
          date: todayLocal(),
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const validationError = result.errors ? Object.values(result.errors).flat()[0] : result.message;
        throw new Error(validationError || `Could not update the quantity (${response.status}).`);
      }
      clearPending(row.id);
      setStockError('');
      setMergeNotice('');
      setSafetyAlert(crossed ? { ...crossed, productId: product.id, productName: product.name } : null);
      await refreshStockData();
      await loadStockActivities();
      if (historyProduct && historyProduct !== '—') await loadStockActivities(historyProduct);
      onInventoryChanged?.();
    } catch (error) {
      setStockError(error.message || 'Could not update the quantity.');
    } finally {
      setQuickBusy((prev) => {
        const next = new Set(prev);
        next.delete(row.id);
        return next;
      });
    }
  };

  /* Unit Price field: beside Notes on a new entry, beside Category when editing. */
  const unitPriceField = (
    <>
                      <label htmlFor="unitPrice">
                        Unit Price ({currencySymbol}) {!editingCorrection && <span className="sc-required">*</span>}
                      </label>
                      {/* Up to 99,999.99, with commas while typing (2026-11-10). */}
                      <CommaNumberInput
                        id="unitPrice"
                        name="unitPrice"
                        maxWholeDigits={5}
                        value={formData.unitPrice ?? ''}
                        onChange={handleFormChange}
                        placeholder="e.g. 299.00"
                        required={!editingCorrection}
                      />
                      {/* Helper text until a price is typed; then the computed total,
                          which stays visible even with field descriptions turned off. */}
                      <span className={`sc-field-hint${formData.unitPrice === '' || !(Number(formData.unitPrice) >= 0) ? '' : ' sc-field-total'}`}>
                        {(() => {
                          if (formData.unitPrice === '' || !(Number(formData.unitPrice) >= 0)) {
                            return 'Required · cost per unit (Stock In) or selling price per unit (Stock Out).';
                          }
                          const units = canSetOpeningStock ? Number(openingStock) : Math.abs(Number(projectedChange));
                          const fromLast = editId === null && !priceTypedRef.current
                            ? ` · last ${formData.type === 'Stock Out' ? 'selling' : 'cost'} price, you can change it`
                            : '';
                          return (Number.isFinite(units) && units > 0
                            ? `Total: ${formatCurrency(Number(formData.unitPrice) * units)} for ${units} unit${units === 1 ? '' : 's'}`
                            : `${formatCurrency(Number(formData.unitPrice))} per unit`) + fromLast;
                        })()}
                      </span>
    </>
  );

  return (
    <div className="sc-table-parent">

      {/* ===== ONE TOOLBAR ROW: tabs, then search bar, then buttons ===== */}
      <div className="sc-navigation-bar">
        {/* Tabs: Stock (manage inventory) | History (change log) */}
        <div className="sc-view-tabs" role="tablist" aria-label="Stock Control view">
          <button type="button" role="tab" aria-selected={view === 'stock'} className={view === 'stock' ? 'is-active' : ''} onClick={() => setView('stock')}>
            <Package size={13} aria-hidden="true" /> Stock
          </button>
          <button type="button" role="tab" aria-selected={view === 'history'} className={view === 'history' ? 'is-active' : ''} onClick={() => setView('history')}>
            <History size={13} aria-hidden="true" /> History
            {newEntryCount > 0 && <span className="sc-new-count" aria-label={`${newEntryCount} new`}>{newEntryCount}</span>}
          </button>
        </div>

        <div className="sc-search-wrapper">
          {/* Preset searches: the categories your products already use. */}
          <SearchSuggestions
            recentKey="stock"
            query={query}
            suggestions={productOptions.map((product) => product.category)}
            onPick={setQuery}
            label="Categories"
          >
            <div className="sc-search-box xs-search">
              <Search size={16} className="sc-search-icon" />
              <input
                autoComplete="off"
                type="search"
                placeholder="Search movements…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search stock movements"
              />
            </div>
          </SearchSuggestions>
        </div>

        {/* ===== SORT DROPDOWN (icon button, Stock tab) ===== */}
        {view === 'stock' && (
        <div className="sc-sort-wrap">
          <button
            className="sc-add-btn sc-icon-only"
            onClick={() => setSortMenuOpen((o) => !o)}
            type="button"
            title="Sort movements"
            aria-label="Sort movements"
            aria-expanded={sortMenuOpen}
          >
            <ArrowUpDown size={14} />
          </button>
          {sortMenuOpen && (
            <div className="sc-sort-menu" role="menu">
              {[
                { key: 'date', label: 'Date' },
                { key: 'product', label: 'Product' },
                { key: 'total', label: 'QTY' },
              ].map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  role="menuitemradio"
                  aria-checked={sortBy === opt.key}
                  className={`sc-sort-item${sortBy === opt.key ? ' is-active' : ''}`}
                  onClick={() => { setSortBy(opt.key); setSortMenuOpen(false); }}
                >
                  {opt.label}
                </button>
              ))}
              <div className="sc-sort-divider" />
              <button
                type="button"
                className="sc-sort-item"
                onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
              >
                {sortDir === 'asc' ? 'Ascending ↑' : 'Descending ↓'}
              </button>
            </div>
          )}
        </div>
        )}

        {/* History tab (2026-12-05): show one user's entries only. */}
        {view === 'history' && (
          <div className="sc-user-filter" title="Show only the entries recorded by one user">
            <CustomSelect
              id="sc-history-user"
              className="sc-form-select"
              floating
              value={historyUser}
              onChange={setHistoryUser}
              ariaLabel="Filter by user"
              searchable
              searchPlaceholder="Search users…"
              options={historyUserOptions}
            />
          </div>
        )}

        {view === 'history' && canDeleteStock && historySelected.size > 0 && (
          <button
            className="sc-add-btn sc-delete-selected-btn sc-add-collapse"
            onClick={requestDeleteSelectedEntries}
            type="button"
            data-count={historySelected.size}
            aria-label={`Delete ${historySelected.size} selected entr${historySelected.size === 1 ? 'y' : 'ies'}`}
            title={`Delete ${historySelected.size} selected entr${historySelected.size === 1 ? 'y' : 'ies'} (stock goes back to before them)`}
          >
            <p>Delete ({historySelected.size})</p>
            <Trash2 size={12} />
          </button>
        )}

        {view === 'stock' && canClearStock && selectedProductIds.length > 0 && (
          <button
            className="sc-add-btn sc-delete-selected-btn sc-add-collapse"
            onClick={requestClearSelectedProducts}
            type="button"
            data-count={selectedProductIds.length}
            aria-label={`Clear stock for ${selectedProductIds.length} selected product(s)`}
            title={`Clear stock for ${selectedProductIds.length} selected product(s)`}
          >
            <p>Clear stock ({selectedProductIds.length})</p>
            <Eraser size={12} />
          </button>
        )}
        {view === 'history' && newEntryCount > 0 && (
          <button
            className="sc-add-btn sc-mark-read-btn"
            onClick={markAllRead}
            type="button"
            title={`${newEntryCount} new entr${newEntryCount === 1 ? 'y' : 'ies'} since you last read the history. Click a row to mark only that one.`}
          >
            <Check size={12} strokeWidth={3} aria-hidden="true" />
            <p>Mark all as read ({newEntryCount})</p>
          </button>
        )}
        {canAddStock && (
        <button className="sc-add-btn sc-add-btn-primary sc-add-collapse" onClick={openAddModal} type="button" title="Update Stock" aria-label="Update Stock">
          <p>Update Stock</p>
          <Plus size={12} className="sc-add-icon" />
        </button>
        )}
        {/* 2026-12-05 (team): toolbar order = dropdown · Update Stock · Download · History (both tabs). */}
        {canExportStock && (
        <ExportMenu
          className="sc-add-btn sc-icon-only"
          periodKey="stock-control"
          reportName="Stock Movement Report"
          periodNote={`Exports the stock entries dated inside the period${query.trim() ? ` that match “${query.trim()}”` : ''}.`}
          disabled={visibleRows.length === 0}
          title="Export as an Excel or PDF file"
          onExport={exportStockFile}
        >
          <Download size={14} aria-label="Export" />
        </ExportMenu>
        )}

        {canViewActivity && (
        <button
          className="sc-add-btn sc-icon-only"
          onClick={() => {
            setShowActivity(true);
            loadStockActivities();
          }}
          type="button"
          title="View transaction & activity history"
          aria-label="Activity history"
        >
          <Activity size={14} />
        </button>
        )}
      </div>

      {/* Errors also pop up at the bottom right, so they show above an open form. */}
      <PageToast message={stockError} type="error" />
      {stockError && (
        <div className="sc-error-banner" role="alert">
          <span>{stockError}</span>
          <button type="button" onClick={() => refreshStockData().catch((error) => setStockError(error.message))}>Retry</button>
        </div>
      )}

      {/* Page messages and the safety stock alert show as bottom-right
          pop-ups (2026-11-06). The alert keeps its Calculate Now button. */}
      {/* Stays 10 seconds (was the short default) so it can be read (2026-11-22). */}
      <PageToast message={mergeNotice} type="info" duration={10000} onShown={() => setMergeNotice('')} />
      <PageToast
        type={safetyAlert?.level === 'out' ? 'error' : 'warning'}
        title={safetyAlert?.level === 'out' ? 'Out of stock' : 'Below safety stock'}
        message={safetyAlert
          ? (safetyAlert.level === 'out'
            ? `${safetyAlert.productName} is now out of stock.`
            : `${safetyAlert.productName} is now below safety stock — ${safetyAlert.after} left, minimum ${safetyAlert.safety}.`)
          : ''}
        action={safetyAlert && canComputeEoq && onNavigate
          ? { label: 'Calculate Now', onClick: () => orderFromSafetyAlert(safetyAlert) }
          : undefined}
        onShown={() => setSafetyAlert(null)}
      />

      {/* ===== TABLE (Stock tab) ===== */}
      {view === 'stock' && (<>
      <MobileSelectBar
        total={pageRows.length}
        count={selectedIds.size}
        allSelected={allSelected}
        onToggleAll={toggleSelectAll}
        onClear={() => setSelectedIds(new Set())}
      />
      <div className="sc-table-scroll sc-stock-table-scroll" ref={tableBoxRef}>
        <table className="sc-table sc-stock-table m-folders">
          <thead>
            <tr>
              <th className="sc-th-check">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleSelectAll}
                  aria-label="Select all rows"
                />
              </th>
              <th>Date</th>
              <th className="sc-th-left">Product</th>
              <th>Variant</th>
              <th>Type</th>
              <th className="sc-th-quantity" title="Stock on hand for this product + variant. − / + save a Stock In / Stock Out; typing the real count saves a Correction.">QTY</th>
              <th className="sc-th-quantity" title={canEditStock ? 'Selling price for the next sales. Type a new price and press ✓; past sales keep their own price (see History).' : 'Unit price recorded on this transaction (cost on Stock In, selling price on Stock Out).'}>Price</th>
              <th>Reorder Point</th>
              <th className="sc-th-left">Notes</th>
              <th>Recorded by</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {stockLoading ? (
              <tr><td colSpan={11} className="sc-empty-state ui-loading">Loading stock movements…</td></tr>
            ) : pageRows.map(({ row: stock, id, totalQty, change, balanceAfter, variantStock }) => {
              const product = productById.get(stock.productId);
              const statusRow = {
                ...stock,
                safetyStock: product?.safetyStock,
                annualDemand: product?.annualDemand || product?.demandFromHistory,
                leadTimeDays: product?.leadTimeDays,
                // Status of THIS product + variant: its own count against the product's reorder point.
                remainingStock: variantStock,
              };
              const signedText = `${change >= 0 ? '+' : '-'}${Math.abs(change)}`;
              // A variant row uses that variant's own Low / Critical (2026-12-08, per-variant reorder point).
              const variantPolicy = variantPolicyFor(variantPolicies, stock.productId, stock.variantName);
              const variantStatus = variantPolicy && Number.isFinite(Number(variantStock))
                ? (Number(variantStock) <= 0 ? 'outofstock' : Number(variantStock) <= variantPolicy.criticalPoint ? 'critical' : Number(variantStock) <= variantPolicy.lowPoint ? 'low' : 'healthy')
                : null;
              const status = variantStatus || stockStatusFor(statusRow, safetyStock);
              const point = variantPolicy ? variantPolicy.reorderPoint : reorderPointFor(statusRow, safetyStock);
              return (
                <tr
                  className={`${status ? `sc-row-${status}` : ''} ${selectedIds.has(id) ? 'is-selected' : ''} ${highlightId && stock.productId === highlightId ? 'sc-row-highlight' : ''}`}
                  key={id}
                >
                  <td className="sc-td-check m-keep">
                    <input
                      type="checkbox"
                      checked={selectedIds.has(id)}
                      onChange={() => toggleSelectRow(id)}
                      aria-label={`Select movement ${id}`}
                    />
                  </td>
                  <td className="sc-td-nowrap" data-label="Date">{stock.date}</td>
                  <td className="sc-td-left sc-cell-name m-title" data-label="Product" title={stock.productName}>
                    <span className="sc-name-cell">
                      {productImageByName.get(stock.productId) ? (
                        <img className="sc-thumb" src={productImageByName.get(stock.productId)} alt="" loading="lazy" />
                      ) : (
                        <span className="sc-thumb sc-thumb-empty" aria-hidden="true"><Package size={12} /></span>
                      )}
                      <button
                        type="button"
                        className="sc-product-link"
                        onClick={() => openHistory(stock.productId)}
                        title={`View movement history for ${stock.productName}`}
                      >
                        {stock.productName}
                      </button>
                      {stock.productDeleted && <small className="sc-deleted-tag" title="This product was deleted. The entry stays as history and can't be edited.">(deleted product)</small>}
                    </span>
                  </td>
                  <td data-label="Variant">{stock.variantName || '—'}</td>
                  <td className="m-peek" data-label="Type">
                    <span
                      className={`sc-type-pill sc-type-${(stock.type || '').replace(/\s+/g, '').toLowerCase()}`}
                      title={`${movementLabel(stock.type)} on ${stock.date}: ${signedText} units`}
                    >
                      {movementLabel(stock.type)}
                    </span>
                  </td>
                  <td className="sc-td-nowrap sc-td-strong" data-label="QTY">
                    {canAddStock && !stock.productDeleted ? (() => {
                      // QTY = this product + variant's own count (all variants together: totalQty).
                      const pending = pendingFor(id);
                      const typed = typedCountFor(id);
                      const isTyping = typedQty[id] !== undefined;
                      const busy = quickBusy.has(id);
                      const shown = isTyping ? typed ?? variantStock : variantStock + pending;
                      const countChange = isTyping && typed !== null ? typed - variantStock : 0;
                      const hasChange = isTyping ? countChange !== 0 : pending !== 0;
                      const pendingText = `${pending > 0 ? '+' : '−'}${Math.abs(pending)}`;
                      const save = () => (isTyping ? applyCount(stock) : applyPending(stock));
                      return (
                        <span className={`sc-qty-control sc-qty-typed${hasChange ? ' has-pending' : ''}`}>
                          <button
                            type="button"
                            className="sc-qty-btn sc-qty-reset"
                            onClick={() => resetQty(id)}
                            disabled={busy || !hasChange}
                            aria-label={`Restore saved quantity for ${stock.productName}`}
                            title={`Discard this row's unsaved edits and restore the saved on-hand count (${variantStock})`}
                          >
                            <RotateCcw size={12} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="sc-qty-btn sc-qty-minus"
                            onClick={() => stepPending(stock, -1)}
                            disabled={busy || !(shown > 0)}
                            aria-label={`Deduct one ${stock.productName}`}
                            title={shown > 0 ? (isTyping ? 'One less in your count' : 'Deduct 1 (press ✓ to save)') : 'Nothing left to deduct'}
                          >
                            −
                          </button>
                          <input
                            className={`sc-qty-input${isTyping ? ' is-count' : pending > 0 ? ' sc-in' : pending < 0 ? ' sc-out' : ''}`}
                            type="text"
                            inputMode="numeric"
                            value={isTyping ? typedQty[id] : String(shown)}
                            onChange={(e) => typeCount(stock, e.target.value)}
                            onFocus={(e) => e.target.select()}
                            onBlur={() => tidyTyped(stock)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') { e.preventDefault(); save(); }
                              if (e.key === 'Escape') { clearTyped(id); clearPending(id); }
                            }}
                            disabled={busy}
                            aria-label={`Quantity of ${stock.productName}${stock.variantName ? ` ${stock.variantName}` : ''} — type the real count to save a Correction`}
                            title={`${variantStock} on hand for this ${stock.variantName ? 'variant' : 'product'}${totalQty !== variantStock ? ` · ${totalQty} for the whole product` : ''}. Type the real count to save a Correction.`}
                          />
                          <button
                            type="button"
                            className="sc-qty-btn sc-qty-plus"
                            onClick={() => stepPending(stock, 1)}
                            disabled={busy}
                            aria-label={`Add one ${stock.productName}`}
                            title={isTyping ? 'One more in your count' : 'Add 1 (press ✓ to save). If it was sold today, you can undo the sale.'}
                          >
                            +
                          </button>
                          <button
                            type="button"
                            className="sc-qty-btn sc-qty-apply"
                            onClick={save}
                            disabled={busy || !hasChange}
                            aria-label={hasChange ? `Save the change for ${stock.productName}` : 'No change to save'}
                            title={!hasChange
                              ? 'Use − / + or type the real count, then press ✓'
                              : isTyping
                                ? `Save a Correction: ${variantStock} → ${typed}`
                                : `Save ${pendingText} (${pending > 0 ? 'Stock In' : 'Stock Out / sale'})`}
                          >
                            {busy ? '…' : <Check size={12} strokeWidth={3} />}
                          </button>
                        </span>
                      );
                    })() : (
                      <span title={`${variantStock} on hand for this ${stock.variantName ? 'variant' : 'product'} · ${totalQty} for the whole product`}>{variantStock}</span>
                    )}
                  </td>
                  {(() => {
                    // Newest entry is a Correction (no price): show the last Stock In price.
                    const fallbackPrice = stock.unitPrice == null && stock.type === 'Adjustment'
                      ? lastStockInPriceByKey.get(variantKeyOf(stock))
                      : undefined;
                    /* Editable price (2026-12-05): the price the next sale uses. */
                    if (canEditStock && !stock.productDeleted) {
                      const current = nextSalePriceFor(stock.productId, stock.unitPrice ?? fallbackPrice);
                      const typing = typedPrice[stock.productId] !== undefined;
                      const value = typing ? typedPrice[stock.productId] : (current != null ? current.toFixed(2) : '');
                      const typedNumber = typing && typedPrice[stock.productId].trim() !== '' ? Number(typedPrice[stock.productId].replace(/,/g, '')) : null;
                      const changed = typing && typedNumber !== null && Number.isFinite(typedNumber)
                        && Math.round(typedNumber * 100) / 100 !== current;
                      const busy = priceBusy.has(stock.productId);
                      return (
                        <td className="sc-td-nowrap" data-label="Price">
                          <span className={`sc-qty-control sc-price-control${changed ? ' has-pending' : ''}`}>
                            <button
                              type="button"
                              className="sc-qty-btn sc-qty-reset"
                              onClick={() => clearTypedPrice(stock.productId)}
                              disabled={busy || !typing}
                              aria-label={`Discard the new price for ${stock.productName}`}
                              title="Discard the typed price"
                            >
                              <RotateCcw size={12} aria-hidden="true" />
                            </button>
                            {/* 2026-12-05 (team): the currency sign sits INSIDE the box and stays there while typing. */}
                            <span className="sc-price-field">
                            <span className="sc-price-symbol" aria-hidden="true">{currencySymbol}</span>
                            <input
                              className={`sc-qty-input sc-price-input${changed ? ' is-count' : ''}`}
                              type="text"
                              inputMode="decimal"
                              value={value}
                              placeholder="0.00"
                              onChange={(e) => {
                                const next = e.target.value.replace(/[^0-9.,]/g, '');
                                setTypedPrice((prev) => ({ ...prev, [stock.productId]: next }));
                              }}
                              onFocus={(e) => e.target.select()}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') { e.preventDefault(); saveSellingPrice(stock); }
                                if (e.key === 'Escape') clearTypedPrice(stock.productId);
                              }}
                              disabled={busy}
                              aria-label={`Selling price of ${stock.productName} for the next sales`}
                              title={`Price the next sale of ${stock.productName} uses${sellingPriceOf(stock.productId) == null ? ' (the last selling price)' : ''}. Type a new price and press ✓ — past sales keep their own price.`}
                            />
                            </span>
                            <button
                              type="button"
                              className="sc-qty-btn sc-qty-apply"
                              onClick={() => saveSellingPrice(stock)}
                              disabled={busy || !changed}
                              aria-label={changed ? `Save the new price for ${stock.productName}` : 'No price change to save'}
                              title={changed ? `Use ${formatCurrency(typedNumber)} for the next sales` : 'Type a new price, then press ✓'}
                            >
                              {busy ? '…' : <Check size={12} strokeWidth={3} />}
                            </button>
                          </span>
                        </td>
                      );
                    }
                    return (
                      <td
                        className="sc-td-nowrap"
                        data-label="Price"
                        title={stock.unitPrice != null
                          ? `${formatCurrency(stock.unitPrice)} × ${stock.qty} = ${formatCurrency(Number(stock.unitPrice) * Number(stock.qty || 0))}`
                          : fallbackPrice != null
                            ? 'Last Stock In price (a Correction has no price of its own)'
                            : 'No price recorded'}
                      >
                        {stock.unitPrice != null
                          ? formatCurrency(stock.unitPrice)
                          : fallbackPrice != null ? formatCurrency(fallbackPrice) : '—'}
                      </td>
                    );
                  })()}
                  <td data-label="Reorder Point">
                    {status ? (() => {
                      /* Overstock (2026-12-04): the whole product is above its maximum level (from the server). */
                      const shown = shownStatusFor(status, product);
                      return (
                        <span
                          className={`sc-safety-badge sc-safety-${shown}`}
                          title={`${statusRow.remainingStock} on hand for this ${stock.variantName ? 'variant' : 'product'}${totalQty !== statusRow.remainingStock ? ` (${totalQty} for the whole product)` : ''} · reorder point ${point} (safety stock plus demand during lead time)${shown === 'overstock' ? ` · Overstock: ${overstockTip(product)}` : ''}`}
                        >
                          {shown !== 'healthy' && shown !== 'overstock' && <AlertTriangle size={10} />}
                          {STATUS_LABEL[shown]}
                          <small>{shown === 'overstock' ? `>${product.maximumLevel}` : `≤${point}`}</small>
                        </span>
                      );
                    })() : '—'}
                  </td>
                  <td className="sc-td-left sc-td-muted" data-label="Notes">
                    <NoteText text={stock.notes} />
                    {/* Received in the Reorder List with a proof photo (2026-11-03). */}
                    {stock.hasProof && (
                      <a
                        className="sc-proof-link"
                        href={`/api/stock-movements/${stock.id}/proof`}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(event) => event.stopPropagation()}
                        aria-label="View proof photo (opens in a new tab)"
                        title="View proof photo"
                      >
                        {/* Small arrow instead of the "View proof photo" text (2026-11-11). */}
                        <ArrowUpRight size={13} aria-hidden="true" />
                      </a>
                    )}
                  </td>
                  <td className="sc-td-nowrap" data-label="Recorded by" title={stock.recordedBy || ''}>{stock.recordedBy || '—'}</td>
                  <td className="sc-td-actions" data-label="Actions">
                    <div className="sc-action-cell-container">
                      {/* Economic Order Quantity Calculator: follows the calculator box in Role Access */}
                      {canComputeEoq && !stock.productDeleted && status && status !== 'healthy' && (
                        <button
                          className="sc-table-action-btn sc-eoq-btn"
                          onClick={() => computeEoqFor(stock)}
                          aria-label={`Compute order quantity for ${stock.productName}`}
                          title={`Reorder needed — compute order quantity for ${stock.productName}`}
                          type="button"
                        >
                          <Calculator size={14} />
                        </button>
                      )}
                      <button
                        className="sc-table-action-btn sc-history-btn"
                        onClick={() => openHistory(stock.productId)}
                        aria-label="View movement history"
                        title="View movement history"
                        type="button"
                      >
                        <History size={14} />
                      </button>
                      {canEditStock && !stock.productDeleted && (
                      <button
                        className="sc-table-action-btn sc-edit-btn"
                        onClick={() => openEditModal(id)}
                        aria-label="Edit this past entry"
                        title="Edit this past entry (a new sale price is used for the next sales; this sale keeps its price)"
                        type="button"
                      >
                        <Edit size={14} />
                      </button>
                      )}
                      {canDeleteStock && !stock.productDeleted && (
                      <button
                        className="sc-table-action-btn sc-delete-btn"
                        onClick={() => requestDeleteSingleEntry(stock)}
                        aria-label={`Delete this entry for ${stock.productName}`}
                        title="Delete this entry only (stock goes back to before it)"
                        type="button"
                      >
                        <Trash2 size={14} />
                      </button>
                      )}
                      {/* ===== ERASER REMOVED (2026-11-22) ===== it sat next to the
                          trash button and cleared EVERY entry of the product. Clearing a
                          whole product is still possible: tick it, then "Clear stock". */}
                    </div>
                  </td>
                </tr>
              );
            })}

            {!stockLoading && !stockError && tableRows.length === 0 && (
              <tr>
                <td colSpan={11} className="sc-empty-state">
                  {/* ===== NEW PRODUCT HINT (2026-11-22) =====
                      A product shows here only after its first entry. If the
                      search names a product with no entries yet, say how to start it. */}
                  {(() => {
                    const q = query.trim().toLowerCase();
                    const waiting = q
                      ? productOptions.find((p) => String(p.name || '').toLowerCase().includes(q)
                        && !stockFromDatabase.some((row) => row.productId === p.id))
                      : null;
                    if (stockFromDatabase.length === 0) {
                      return 'No stock movements recorded yet. Click “Update Stock”, pick a product, then “Set Opening Stock”.';
                    }
                    if (waiting) {
                      return `${waiting.name} has no stock entries yet. Click “Update Stock”, pick it, then “Set Opening Stock” to start it.`;
                    }
                    return 'No movements match your search. New products appear here after “Set Opening Stock” (in Update Stock).';
                  })()}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {!stockLoading && tableRows.length > 0 && (
        <div className="rows-footer">
          <span />
          {showAll
            ? <span className="rows-footer-all">Showing all {tableRows.length.toLocaleString('en-PH')} entries</span>
            : <TablePager label="Stock movement pages" page={currentPage} pageCount={pageCount} onPage={setPage} />}
          <RowsPicker value={rowsChoice} options={['fit', '10', '25', '50']} onChange={chooseRows} total={tableRows.length} label="Stock rows per page" />
        </div>
      )}
      </>)}

      {/* ===== HISTORY TAB: read-only log of stock changes ===== */}
      {view === 'history' && (<>
      {canDeleteStock && (
        <MobileSelectBar
          total={historyTickableRows.length}
          count={historySelected.size}
          allSelected={historyAllSelected}
          onToggleAll={toggleHistoryAll}
          onClear={() => setHistorySelected(new Set())}
        />
      )}
      <div className="sc-table-scroll" ref={tableBoxRef}>
        <table className="sc-table sc-history-table m-folders">
          <thead>
            <tr>
              {canDeleteStock && (
                <th className="sc-th-check">
                  <input
                    type="checkbox"
                    checked={historyAllSelected}
                    onChange={toggleHistoryAll}
                    disabled={historyTickableRows.length === 0}
                    aria-label="Select all entries on this page"
                  />
                </th>
              )}
              <th>Date &amp; time</th>
              <th className="sc-th-left sc-th-product">Product</th>
              <th className="sc-th-left">Variant</th>
              <th className="sc-th-left">User</th>
              <th>Type</th>
              <th className="sc-th-quantity">Change</th>
              <th className="sc-th-quantity" title="Total price of this entry = quantity × unit price (cost on Stock In, selling price on Stock Out). The unit price is under it.">Total Price</th>
              <th className="sc-th-quantity" title="Stock of this product + variant before and after the change.">Before → After</th>
              {canDeleteStock && <th>Actions</th>}
            </tr>
          </thead>
          <tbody>
            {stockLoading ? (
              <tr><td colSpan={canDeleteStock ? 10 : 8} className="sc-empty-state ui-loading">Loading stock history…</td></tr>
            ) : historyPageRows.map(({ row: stock, id, change }) => {
              const after = variantData.afterById.get(id) ?? 0;
              const before = after - change;
              return (
                <tr
                  key={id}
                  className={`${historySelected.has(id) ? 'is-selected' : ''}${isNewEntry(stock) ? ' is-new' : ''}`.trim() || undefined}
                  onClick={(event) => {
                    // Clicking a new row marks it as read (not when ticking or deleting).
                    if (event.target.closest('button, input, a')) return;
                    markEntryRead(stock);
                  }}
                  title={isNewEntry(stock) ? 'New since you last read the history — click to mark as read' : undefined}
                >
                  {canDeleteStock && (
                    <td className="sc-td-check m-keep">
                      {!stock.productDeleted && (
                        <input
                          type="checkbox"
                          checked={historySelected.has(id)}
                          onChange={() => toggleHistoryRow(id)}
                          aria-label={`Select this ${movementLabel(stock.type)} entry for ${stock.productName}`}
                        />
                      )}
                    </td>
                  )}
                  <td className="sc-td-nowrap" data-label="Date & time">
                    {isNewEntry(stock) && <span className="sc-new-pill">New</span>}
                    {entryWhen(stock)}
                  </td>
                  <td className="sc-td-left m-title" data-label="Product">
                    {stock.productName}
                    {stock.productDeleted && <small className="sc-deleted-tag"> (deleted product)</small>}
                  </td>
                  <td className="sc-td-left" data-label="Variant">{stock.variantName || '—'}</td>
                  <td className="sc-td-left" data-label="User">{stock.recordedBy || '—'}</td>
                  <td className="m-peek" data-label="Type">
                    <span className={`sc-type-pill sc-type-${(stock.type || '').replace(/\s+/g, '').toLowerCase()}`}>{movementLabel(stock.type)}</span>
                  </td>
                  <td className="sc-td-nowrap sc-td-strong" data-label="Change">
                    <span className={change >= 0 ? 'sc-in' : 'sc-out'}>{change >= 0 ? '+' : '−'}{Math.abs(change)}</span>
                  </td>
                  {/* 2026-12-04 (team): "I can't see the price" — each entry's own price. */}
                  {/* 2026-12-05 (team): the cell shows the entry's TOTAL (quantity × unit price);
                      the unit price stays under it in small text. */}
                  <td
                    className="sc-td-nowrap sc-td-price"
                    data-label="Total Price"
                    title={stock.unitPrice != null && stock.type !== 'Adjustment'
                      ? `${formatCurrency(stock.unitPrice)} × ${Math.abs(change)} = ${formatCurrency(Number(stock.unitPrice) * Math.abs(change))}`
                      : undefined}
                  >
                    {stock.unitPrice != null && stock.type !== 'Adjustment' ? (
                      <span className="sc-price-total">
                        <strong>{formatCurrency(Number(stock.unitPrice) * Math.abs(change))}</strong>
                        <small>{formatCurrency(stock.unitPrice)} each</small>
                      </span>
                    ) : '—'}
                  </td>
                  <td className="sc-td-nowrap" data-label="Before → After">{before} → {after}</td>
                  {canDeleteStock && (
                    <td className="sc-td-actions" data-label="Actions">
                      <div className="sc-action-cell-container">
                        {!stock.productDeleted && (
                          <button
                            className="sc-table-action-btn sc-delete-btn"
                            onClick={() => requestDeleteSingleEntry(stock, { fromHistory: true })}
                            aria-label={`Delete this ${movementLabel(stock.type)} entry for ${stock.productName}`}
                            title="Delete this entry only (stock goes back to before it)"
                            type="button"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              );
            })}
            {!stockLoading && !stockError && historyRows.length === 0 && (
              <tr>
                <td colSpan={canDeleteStock ? 10 : 8} className="sc-empty-state">
                  {stockFromDatabase.length === 0
                    ? 'No stock changes recorded yet.'
                    : historyUser ? 'No changes by this user match your search.' : 'No changes match your search.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {!stockLoading && historyRows.length > 0 && (
        <div className="rows-footer">
          <span />
          {showAll
            ? <span className="rows-footer-all">Showing all {historyRows.length.toLocaleString('en-PH')} entries</span>
            : <TablePager label="Stock history pages" page={currentHistoryPage} pageCount={historyPageCount} onPage={setHistoryPage} />}
          <RowsPicker value={rowsChoice} options={['fit', '10', '25', '50']} onChange={chooseRows} total={historyRows.length} label="History rows per page" />
        </div>
      )}
      </>)}

      {/* ===== ADD ITEM MODAL ===== */}
      {isModalOpen && createPortal(
        <div className="sc-modal-overlay" onClick={closeModal}>
          <div
            className="sc-modal"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="sc-modal-title"
          >
            <div className="sc-modal-header">
              <div className="sc-modal-heading">
                <span className="sc-modal-icon" aria-hidden="true">
                  <ClipboardList size={18} />
                </span>
                <div className="sc-modal-titles">
                  <h3 id="sc-modal-title">
                    {editId !== null
                      ? 'Edit This Past Entry'
                      : canSetOpeningStock
                        ? 'Set Opening Stock'
                        : 'Update Stock'}
                  </h3>
                  <p className="sc-modal-subtitle">
                    {editId !== null
                      ? 'This entry was already recorded. A new price on a sale becomes the price for the next sales; this sale keeps the price it was sold at. To change the quantity, use − / + in the QTY column.'
                      : canSetOpeningStock
                        ? 'This product has no movements yet. Set its starting quantity on hand.'
                        : 'Pick a product, choose Stock In or Stock Out, then enter how many.'}
                  </p>
                </div>
              </div>
              <button className="sc-modal-close-btn" onClick={closeModal} type="button" aria-label="Close">
                <X size={16} />
              </button>
            </div>

            <form className="sc-modal-form" onSubmit={handleSave}>
              <div className="sc-modal-body">
                <section className="sc-form-section">
                  <h4 className="sc-form-section-title">Movement</h4>

                  <div className="sc-form-row">
                    <div className="sc-form-group">
                      <label htmlFor="date">
                        Date <span className="sc-required">*</span>
                      </label>
                      <button
                        id="date"
                        ref={dateTriggerRef}
                        type="button"
                        className={`sc-date-trigger${datePickerOpen ? ' is-active' : ''}`}
                        aria-expanded={datePickerOpen}
                        disabled={editId !== null}
                        onClick={() => setDatePickerOpen((open) => !open)}
                      >
                        <span>{formatEventDate(formData.date) || 'Pick a date'}</span>
                        <CalendarDays size={15} aria-hidden="true" />
                      </button>
                      {datePickerOpen && editId === null && (
                        <EventRangeCalendar
                          single
                          maxDate={todayLocal()}
                          startDate={formData.date}
                          endDate=""
                          picking="start"
                          anchorRef={dateTriggerRef}
                          onPick={({ startDate }) => {
                            setFormData((prev) => ({ ...prev, date: startDate }));
                            setDatePickerOpen(false);
                          }}
                          onClose={() => setDatePickerOpen(false)}
                        />
                      )}
                    </div>
                    <div className="sc-form-group">
                      <label htmlFor="recordedBy">Recorded by</label>
                      <input
                        id="recordedBy"
                        name="recordedBy"
                        value={formData.recordedBy}
                        readOnly
                        aria-readonly="true"
                        title="Taken from the signed-in account"
                        placeholder="Signed-in user"
                      />
                    </div>
                  </div>
                </section>

                <section className="sc-form-section">
                  <h4 className="sc-form-section-title">Item</h4>

                  <div className="sc-form-group">
                    <div className = "product-variant-Name" aria-label="div-alignment">
                      <label htmlFor="productName">
                        Product Name <span className="sc-required">*</span>
                      </label>
                      {/* Themed dropdown with a search box (2026-11-06), instead of
                          the browser's plain list. The product code shows as a tag. */}
                      <CustomSelect
                        id="productName"
                        className="sc-form-select"
                        floating
                        value={formData.productId}
                        onChange={(productId) => handleProductSelect({ target: { name: 'productName', value: productId } })}
                        disabled={editId !== null}
                        searchable
                        searchPlaceholder="Search products…"
                        placeholder={productOptions.length === 0
                          ? 'No products yet — add one under Product & Supplier'
                          : 'Select a product…'}
                        emptyText="No products yet — add one under Product & Supplier"
                        options={productOptions.map((p) => ({ value: p.id, label: p.name, sub: p.id }))}
                      />

                      <label htmlFor="variantName">Variant</label>
                      <CustomSelect
                        id="variantName"
                        className="sc-form-select"
                        floating
                        value={formData.variantName}
                        onChange={(variantName) => setFormData((prev) => ({ ...prev, variantName }))}
                        disabled={!formData.productId}
                        options={[
                          {
                            value: '',
                            label: !formData.productId
                              ? 'Select a product first'
                              : selectedVariantChoices.length
                                ? 'No specific variant'
                                : 'No variants — add them in Product & Supplier',
                          },
                          ...selectedVariantChoices.map((variant) => ({ value: variant, label: variant })),
                        ]}
                      />
                    </div>  
                  </div>

                  <div className="sc-form-row">
                    <div className="sc-form-group">
                      <label htmlFor="category">Category</label>
                      <input
                        id="category"
                        name="category"
                        value={formData.category}
                        onChange={handleFormChange}
                        placeholder="Taken from the selected product"
                        readOnly
                      />
                    </div>
                    <div className="sc-form-group">
                      {canSetOpeningStock ? (
                        <>
                          <label htmlFor="openingStock">
                            Opening Stock <span className="sc-required">*</span>
                          </label>
                          <input
                            id="openingStock"
                            name="openingStock"
                            type="number"
                            min="1"
                            step="1"
                            value={openingStock}
                            max={MAX_QTY}
                            onChange={(e) => setOpeningStock(limitQtyDigits(e.target.value))}
                            placeholder="0"
                            required
                          />
                          <span className="sc-field-hint">
                            This product has no movements yet. Set its starting quantity
                            on hand — Total Qty counts up from here. Can only be set
                            before the first movement.
                          </span>
                        </>
                      ) : editId !== null ? (
                        /* Edit mode: no quantity changer (stock is changed with
                           − / + in the table's QTY column) and no Type field.
                           Unit Price takes this spot, beside Category. */
                        unitPriceField
                      ) : (
                        /* Compact (2026-11-16): Quantity and Type share this half,
                           Quantity on the left, Type as two small In / Out buttons. */
                        <div className="sc-qty-type">
                          <div className="sc-qty-type-field">
                            <label htmlFor="qty">
                              Quantity <span className="sc-required">*</span>
                            </label>
                              <div className="sc-stepper">
                                <button
                                  type="button"
                                  className="sc-stepper-btn sc-stepper-minus"
                                  aria-label="Decrease quantity by one"
                                  onClick={() => adjustQuantity(-1)}
                                  disabled={!(Number(formData.qty) > 1)}
                                  title="Decrease quantity by one"
                                >
                                  <span>−</span>
                                </button>
                                <input
                                  id="qty"
                                  name="qty"
                                  type="number"
                                  className="sc-stepper-value"
                                  aria-describedby="sc-qty-hint"
                                  min="1"
                                  max={isOut && currentOnHand !== null ? Math.min(currentOnHand, MAX_QTY) : MAX_QTY}
                                  step="1"
                                  value={formData.qty}
                                  onChange={handleFormChange}
                                  required
                                />
                                <button
                                  type="button"
                                  className="sc-stepper-btn sc-stepper-plus"
                                  aria-label="Increase quantity by one"
                                  onClick={() => adjustQuantity(1)}
                                  disabled={isOut && currentOnHand !== null && Number(formData.qty) >= currentOnHand}
                                  title="Increase quantity by one"
                                >
                                  <span>+</span>
                                </button>
                              </div>
                          </div>
                          <div className="sc-qty-type-field">
                            <span className="sc-form-label" id="sc-type-label">
                              Type <span className="sc-required">*</span>
                            </span>
                            <div className="sc-type-toggle" role="radiogroup" aria-labelledby="sc-type-label">
                              <button
                                type="button"
                                role="radio"
                                aria-checked={!isOut}
                                className={!isOut ? 'is-in' : ''}
                                onClick={() => chooseType('Stock In')}
                                title="Stock In (Added)"
                              >
                                <ArrowDownToLine size={14} aria-hidden="true" /> In
                              </button>
                              <button
                                type="button"
                                role="radio"
                                aria-checked={isOut}
                                className={isOut ? 'is-out' : ''}
                                onClick={() => chooseType('Stock Out')}
                                title="Stock Out (Sold)"
                              >
                                <ArrowUpFromLine size={14} aria-hidden="true" /> Out
                              </button>
                            </div>
                          </div>
                            <span className="sc-field-hint" id="sc-qty-hint">
                              {!formData.productName
                                ? 'Select a product first.'
                                : isOut
                                  ? `${currentOnHand} units on hand. You can sell up to ${currentOnHand}.`
                                  : `${currentOnHand} units on hand. This many will be added.`}
                            </span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* ===== PRICE + NOTES (below quantity) =====
                      New entry: Unit Price | Notes side by side.
                      Edit: Unit Price sits beside Category (above), and Notes
                      gets its own full-width last row. */}
                  <div className={editId === null ? 'sc-form-row' : 'sc-form-row sc-form-row-full'}>
                    {editId === null && <div className="sc-form-group">{unitPriceField}</div>}
                    <div className="sc-form-group">
                      <label htmlFor="notes">Notes</label>
                      {editId === null ? (
                        <input
                          id="notes"
                          name="notes"
                          value={formData.notes}
                          onChange={handleFormChange}
                          placeholder="Delivery reference, sales batch…"
                        />
                      ) : (
                        <textarea
                          id="notes"
                          name="notes"
                          rows={3}
                          maxLength={255}
                          value={formData.notes}
                          onChange={handleFormChange}
                          placeholder="Delivery reference, sales batch…"
                        />
                      )}
                    </div>
                  </div>
                </section>

                {/* Result preview only for new entries; editing keeps the quantity. */}
                {editId === null && (
                <section className="sc-form-section">
                  <h4 className="sc-form-section-title">Result</h4>

                  {/* ===== RESULT (Current Stock / Change / New Total) ===== */}
                  <div className="sc-computed-field" aria-live="polite">
                    <div className="sc-computed-copy">
                      <span className="sc-computed-label">Total Qty</span>
                      {canSetOpeningStock ? (
                        openingValid ? (
                          <span className="sc-computed-note">
                            Opening balance · starting Total Qty {parsedOpening}
                          </span>
                        ) : (
                          <span className="sc-computed-empty">Set the opening stock for this product</span>
                        )
                      ) : projectedRemaining === null ? (
                        <span className="sc-computed-empty">Pick a product and enter a quantity</span>
                      ) : (
                        <span className="sc-computed-note">
                          Current {currentOnHand} · Change {projectedChange >= 0 ? '+' : '−'}{Math.abs(projectedChange)} · New total {projectedRemaining}
                        </span>
                      )}
                    </div>
                    {canSetOpeningStock
                      ? openingValid && (
                          <span className="sc-computed-value">
                            {parsedOpening}
                            <small>units</small>
                          </span>
                        )
                      : projectedRemaining !== null && (
                          <span className="sc-computed-value">
                            {projectedRemaining}
                            <small>units</small>
                          </span>
                        )}
                  </div>

                  {(() => {
                    /* Status badge + note (2026-11-10): shown in the SAME row as
                       "Added stock … +1 units", so no extra row is wasted. */
                    /* Overstock (2026-12-04): this entry would take the product above its maximum level. */
                    const projectedShown = shownStatusFor(projectedStatus, productById.get(formData.productId), projectedRemaining);
                    const statusBadge = projectedStatus && (
                      <span
                        className={`sc-safety-badge sc-safety-${projectedShown}`}
                        title={projectedShown === 'overstock' ? `After this entry the stock is above its maximum level. ${overstockTip(productById.get(formData.productId))}` : undefined}
                      >
                        {projectedShown !== 'healthy' && projectedShown !== 'overstock' && <AlertTriangle size={10} />}
                        {STATUS_LABEL[projectedShown]}
                        <small>≤{reorderPointFor({
                          ...formData,
                          annualDemand: productById.get(formData.productId)?.annualDemand
                            || productById.get(formData.productId)?.demandFromHistory,
                          leadTimeDays: productById.get(formData.productId)?.leadTimeDays,
                        }, safetyStock)}</small>
                      </span>
                    );
                    const statusNote = projectedStatus && (
                      <span className="sc-status-preview-note">
                        {projectedShown === 'overstock'
                          ? `This entry puts the item above its maximum level (${productById.get(formData.productId)?.maximumLevel}) — more stock than it needs.`
                          : projectedStatus === 'healthy'
                          ? 'This entry keeps the item above its reorder point.'
                          : projectedStatus === 'low'
                            ? 'This entry puts the item at or below its reorder point — time to order.'
                            : projectedStatus === 'critical'
                              ? 'This entry puts the item at or below its safety stock.'
                              : 'This entry leaves the item out of stock.'}
                      </span>
                    );

                    if (!canSetOpeningStock && projectedChange !== null) {
                      return (
                        <div className="sc-variant-preview sc-variant-row" aria-live="polite">
                          <div className="sc-computed-copy">
                            <span className="sc-computed-label">{projectedType}</span>
                            <span className="sc-computed-note">
                              {`${currentOnHand} on hand → ${projectedRemaining}`}
                            </span>
                            {statusNote}
                          </div>
                          <div className="sc-variant-side">
                            <span className={`sc-variant-value ${projectedChange > 0 ? 'sc-in' : projectedChange < 0 ? 'sc-out' : ''}`}>
                              {projectedChange >= 0 ? '+' : '−'}{Math.abs(projectedChange)}
                              <small>units</small>
                            </span>
                            {statusBadge}
                          </div>
                        </div>
                      );
                    }

                    return projectedStatus ? (
                      <div className="sc-status-preview" aria-live="polite">
                        {statusBadge}
                        {statusNote}
                      </div>
                    ) : null;
                  })()}

                </section>
                )}
              </div>

              {safetyReached && (
                <div className={`sc-safety-warning is-${safetyReached.level}`} role="alert">
                  <AlertTriangle size={14} aria-hidden="true" />
                  <span>
                    {safetyReached.level === 'out'
                      ? <>This leaves <strong>0</strong> of {formData.productName}. It will be <strong>out of stock</strong>.</>
                      : <>This leaves <strong>{safetyReached.after}</strong> of {formData.productName}, at or below its safety stock of <strong>{safetyReached.safety}</strong>.</>}
                    {' '}You’ll be asked to confirm before it’s saved.
                  </span>
                </div>
              )}

              <div className="sc-modal-actions">
                <button type="button" className="sc-modal-cancel-btn" onClick={closeModal}>
                  Cancel
                </button>
                <button
                  type="submit"
                  className="sc-modal-save-btn"
                  disabled={
                    openingSaving ||
                    !formData.productName ||
                    (canSetOpeningStock
                      ? !openingValid
                      : !validMovementQuantity)
                  }
                >
                  {canSetOpeningStock
                    ? (openingSaving ? 'Saving…' : 'Set Opening Stock')
                    : (editId === null ? 'Save' : 'Save Changes')}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}
      {/* ===== UNDO SALE OR NEW STOCK? (2026-11-22) ===== */}
      {undoChoice && createPortal(
        <div className="sc-modal-overlay sc-confirm-overlay" onClick={() => !undoBusy && setUndoChoice(null)}>
          <div
            className="sc-modal sc-confirm-modal"
            onClick={(e) => e.stopPropagation()}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="sc-undo-title"
            aria-describedby="sc-undo-text"
          >
            <span className="sc-confirm-icon" aria-hidden="true"><RotateCcw size={22} /></span>
            {/* ===== CLEAR CHOICES (2026-11-22) ===== two full-width options with
                a short line each, then Cancel, so nothing wraps or crowds. */}
            <h3 id="sc-undo-title">Undo the sale or add stock?</h3>
            <p id="sc-undo-text" className="sc-undo-intro">
              <strong>{undoChoice.row.productName}{undoChoice.row.variantName ? ` (${undoChoice.row.variantName})` : ''}</strong>
              <span className="sc-confirm-detail">
                Sold today: {undoChoice.soldToday} · You’re adding: +{undoChoice.amount}
              </span>
            </p>
            <div className="sc-undo-options">
              {undoChoice.amount <= undoChoice.soldToday ? (
                <button type="button" className="sc-undo-option is-primary" onClick={confirmUndoSale} disabled={undoBusy} autoFocus>
                  <RotateCcw size={16} aria-hidden="true" />
                  <span>
                    <strong>{undoBusy ? 'Undoing…' : 'Undo sale'}</strong>
                    <small>It was a mistake. Stock goes back up and the sale is removed from the sales chart.</small>
                  </span>
                </button>
              ) : (
                <p className="sc-undo-note">
                  Only {undoChoice.soldToday} sold today can be undone. To undo, change the amount to {undoChoice.soldToday} or less.
                </p>
              )}
              <button type="button" className="sc-undo-option" onClick={chooseNotUndo} disabled={undoBusy}>
                {undoChoice.kind === 'count' ? <Check size={16} aria-hidden="true" /> : <PlusCircle size={16} aria-hidden="true" />}
                <span>
                  <strong>{undoChoice.kind === 'count' ? 'Save as Correction' : 'New stock arrived'}</strong>
                  <small>
                    {undoChoice.kind === 'count'
                      ? 'The sale stays. The counted number is saved (found stock).'
                      : 'The sale stays. A Stock In is saved.'}
                  </small>
                </span>
              </button>
            </div>
            <button type="button" className="sc-modal-cancel-btn sc-undo-cancel" onClick={() => setUndoChoice(null)} disabled={undoBusy}>
              Cancel
            </button>
          </div>
        </div>,
        document.body
      )}

      {/* ===== MOVEMENT HISTORY ===== */}
      {/* ===== SAFETY STOCK CONFIRMATION ===== */}
      {confirmDelete && createPortal(
        <div className="sc-modal-overlay sc-confirm-overlay" onClick={() => !deleteBusy && setConfirmDelete(null)}>
          <div
            className="sc-modal sc-confirm-modal"
            onClick={(e) => e.stopPropagation()}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="sc-delete-title"
            aria-describedby="sc-delete-text"
          >
            <span className="sc-confirm-icon is-out" aria-hidden="true">
              {confirmDelete.kind === 'entry' ? <Trash2 size={22} /> : <Eraser size={22} />}
            </span>
            {confirmDelete.kind === 'entry' ? (
              <>
                <h3 id="sc-delete-title">{confirmDelete.fromHistory ? 'Delete this entry?' : 'Delete this variant’s latest entry?'}</h3>
                <p id="sc-delete-text">
                  The stock will go back to what it was before this entry. Other entries are not affected. The entry moves to the Trash Bin, where it can be restored.
                  <span className="sc-confirm-detail">
                    {confirmDelete.stock.productName}
                    {confirmDelete.stock.variantName ? ` (${confirmDelete.stock.variantName})` : ''}
                    {' · '}{movementLabel(confirmDelete.stock.type)}{' '}
                    <strong>{confirmDelete.changeText}</strong>
                    {' · '}{confirmDelete.stock.date}
                  </span>
                  {confirmDelete.laterCorrection && (
                    <span className="sc-confirm-detail">
                      A Correction was saved after this entry. Delete that Correction too, or the stock will stay off by this amount.
                    </span>
                  )}
                </p>
              </>
            ) : confirmDelete.kind === 'entries' ? (
              <>
                <h3 id="sc-delete-title">Delete {confirmDelete.entries.length} entr{confirmDelete.entries.length === 1 ? 'y' : 'ies'}?</h3>
                <p id="sc-delete-text">
                  The stock goes back to what it was before these entries. Other entries are not affected. They move to the Trash Bin, where they can be restored.
                  <span className="sc-confirm-detail">
                    {confirmDelete.entries.slice(0, 6).map((entry) => `${entry.productName} · ${movementLabel(entry.type)} ${signedQty(entry) >= 0 ? '+' : '−'}${Math.abs(signedQty(entry))} · ${entry.date}`).join('; ')}
                    {confirmDelete.entries.length > 6 ? `; +${confirmDelete.entries.length - 6} more` : ''}
                  </span>
                  {confirmDelete.laterCorrections > 0 && (
                    <span className="sc-confirm-detail">
                      {confirmDelete.laterCorrections} Correction{confirmDelete.laterCorrections === 1 ? ' was' : 's were'} saved after these entries and {confirmDelete.laterCorrections === 1 ? 'is' : 'are'} not ticked. Delete {confirmDelete.laterCorrections === 1 ? 'it' : 'them'} too, or the stock will stay off.
                    </span>
                  )}
                </p>
              </>
            ) : confirmDelete.kind === 'bulk' ? (
              <>
                <h3 id="sc-delete-title">Clear stock for {confirmDelete.products.length} product{confirmDelete.products.length === 1 ? '' : 's'}?</h3>
                <p id="sc-delete-text">
                  This moves <strong>every</strong> stock entry for the selected products to the Trash Bin and sets their stock to 0.
                  <span className="sc-confirm-detail">
                    {confirmDelete.products.map((product) => product.name).join(', ')}
                    <br />The products themselves stay. Entries can be restored from the Trash Bin.
                  </span>
                </p>
              </>
            ) : (
              <>
                <h3 id="sc-delete-title">Clear all stock records?</h3>
                <p id="sc-delete-text">
                  This moves <strong>every</strong> stock entry for {confirmDelete.productName} to the Trash Bin and sets its stock to 0.
                  <span className="sc-confirm-detail">The product itself stays. Entries can be restored from the Trash Bin.</span>
                </p>
              </>
            )}
            <div className="sc-modal-actions">
              <button
                type="button"
                className="sc-modal-cancel-btn"
                onClick={() => setConfirmDelete(null)}
                disabled={deleteBusy}
                autoFocus
              >
                Cancel
              </button>
              <button
                type="button"
                className="sc-modal-save-btn sc-confirm-danger-btn"
                onClick={confirmDeleteAction}
                disabled={deleteBusy}
              >
                {deleteBusy
                  ? 'Deleting…'
                  : confirmDelete.kind === 'entry' ? 'Delete entry'
                    : confirmDelete.kind === 'entries' ? `Delete ${confirmDelete.entries.length} entr${confirmDelete.entries.length === 1 ? 'y' : 'ies'}`
                      : 'Clear all records'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {confirmSale && createPortal(
        <div className="sc-modal-overlay sc-confirm-overlay" onClick={() => setConfirmSale(null)}>
          <div
            className="sc-modal sc-confirm-modal"
            onClick={(e) => e.stopPropagation()}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="sc-confirm-title"
            aria-describedby="sc-confirm-text"
          >
            <span className={`sc-confirm-icon is-${confirmSale.level}`} aria-hidden="true"><AlertTriangle size={22} /></span>
            <h3 id="sc-confirm-title">Stock has reached the safety stock level.</h3>
            <p id="sc-confirm-text">
              Do you still want to proceed with this sale?
              <span className="sc-confirm-detail">
                {confirmSale.productName}: {confirmSale.before} → <strong>{confirmSale.after}</strong> left
                {' '}(safety stock {confirmSale.safety}{confirmSale.level === 'out' ? ', this will be out of stock' : ''}).
              </span>
            </p>
            <div className="sc-modal-actions">
              <button type="button" className="sc-modal-cancel-btn" onClick={() => setConfirmSale(null)} autoFocus>
                Cancel
              </button>
              <button type="button" className="sc-modal-save-btn" onClick={() => (confirmSale.quick
                ? applyPending(confirmSale.quick.row, { confirmed: true })
                : handleSave(null, { confirmed: true }))}>
                Proceed with sale
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {confirmUnusual && createPortal(
        <div className="sc-modal-overlay sc-confirm-overlay" onClick={() => setConfirmUnusual(null)}>
          <div
            className="sc-modal sc-confirm-modal"
            onClick={(e) => e.stopPropagation()}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="sc-unusual-title"
            aria-describedby="sc-unusual-text"
          >
            <span className="sc-confirm-icon is-critical" aria-hidden="true"><AlertTriangle size={22} /></span>
            <h3 id="sc-unusual-title">Please check the quantity</h3>
            <p id="sc-unusual-text">
              {UNUSUAL_QTY_MESSAGE}
              <span className="sc-confirm-detail">
                Quantity entered: <strong>{confirmUnusual.qty.toLocaleString()}</strong>
              </span>
            </p>
            <div className="sc-modal-actions">
              <button type="button" className="sc-modal-cancel-btn" onClick={() => setConfirmUnusual(null)} autoFocus>
                No, change it
              </button>
              <button type="button" className="sc-modal-save-btn" onClick={approveUnusual}>
                Yes, enter it
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {historyProduct && createPortal(
        <div className="sc-modal-overlay" onClick={() => setHistoryProduct(null)}>
          <div className="sc-history-panel" onClick={(e) => e.stopPropagation()}>
            <div className="sc-modal-header">
              <div>
                <h3>Movement History</h3>
                <p className="sc-history-product">{activeLedger?.productName || 'Product'}</p>
              </div>
              <button
                className="sc-modal-close-btn"
                onClick={() => setHistoryProduct(null)}
                type="button"
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>

            <div className="sc-history-summary">
              <div className="sc-history-stat">
                <span className="sc-history-stat-label">Total In</span>
                <span className="sc-history-stat-value sc-in"><MarqueeText>+{(activeLedger?.totalIn ?? 0).toLocaleString()}</MarqueeText></span>
              </div>
              <div className="sc-history-stat">
                <span className="sc-history-stat-label">Total Out</span>
                <span className="sc-history-stat-value sc-out"><MarqueeText>−{(activeLedger?.totalOut ?? 0).toLocaleString()}</MarqueeText></span>
              </div>
              <div className="sc-history-stat">
                <span className="sc-history-stat-label">Net Change</span>
                <span className="sc-history-stat-value">
                  <MarqueeText>{(activeLedger?.net ?? 0) >= 0 ? '+' : '−'}{Math.abs(activeLedger?.net ?? 0).toLocaleString()}</MarqueeText>
                </span>
              </div>
              <div className="sc-history-stat">
                <span className="sc-history-stat-label">On Hand</span>
                <span className="sc-history-stat-value sc-history-closing">
                  <MarqueeText>{(activeLedger?.closing ?? 0).toLocaleString()}</MarqueeText>
                </span>
              </div>
            </div>

            {priceBatches && priceBatches.lots.length > 0 && (
              <div className="sc-history-batches" aria-label="Price batches of the stock on hand">
                <span className="sc-history-batches-label">{priceBatches.ownCost ? 'Unit cost' : 'Price batches'}</span>
                <span className="sc-history-batches-list">
                  {priceBatches.lots.map((lot, index) => (
                    <span
                      key={`${lot.price}-${lot.since || 'older'}-${index}`}
                      className="sc-batch"
                      title={lot.since ? `From the Stock In of ${lot.since}` : 'Older stock (before the first priced Stock In)'}
                    >
                      <b>{Number(lot.qty).toLocaleString()}</b>{index === 0 && priceBatches.lots.length > 1 ? ' left' : ''} at {lot.price != null ? formatCurrency(lot.price) : 'no price'}
                    </span>
                  ))}
                </span>
                {priceBatches.value != null && (
                  <span className="sc-history-batches-value" title="Each batch × its own price (oldest units are sold first)">
                    Value {formatCurrency(priceBatches.value)}
                  </span>
                )}
              </div>
            )}

            <div className="sc-history-body">
              {activeLedger && activeLedger.movements.length > 0 && (
                <div className="sc-history-filter">
                  <span className="sc-history-filter-count">
                    {historyMarks.size.toLocaleString()} of {activeLedger.movements.length.toLocaleString()} {activeLedger.movements.length === 1 ? 'entry has' : 'entries have'} a change mark
                  </span>
                  <button
                    type="button"
                    className={`sc-history-filter-btn${historyChangedOnly ? ' is-on' : ''}`}
                    aria-pressed={historyChangedOnly}
                    onClick={() => setHistoryChangedOnly((on) => !on)}
                    disabled={historyMarks.size === 0 && !historyChangedOnly}
                  >
                    Show only changed rows
                  </button>
                </div>
              )}
              {activeLedger && activeLedger.movements.length > 0 && shownHistoryMoves.length === 0 ? (
                <div className="sc-empty-state">No changed rows for this product.</div>
              ) : activeLedger && activeLedger.movements.length > 0 ? (
                <ol className="sc-history-list">
                  {shownHistoryMoves.map((move) => {
                    const marks = historyMarks.get(move.id) || [];
                    const recordedAt = move.createdAt ? new Date(move.createdAt) : null;
                    const recordedText = recordedAt && !Number.isNaN(recordedAt.getTime())
                      ? recordedAt.toLocaleString('en-PH', EDIT_TIME)
                      : '';
                    return (
                    <li className={`sc-history-item${marks.length ? ' is-changed' : ''}`} key={move.id}>
                      <span className={`sc-history-dir ${move.delta >= 0 ? 'sc-in' : 'sc-out'}`}>
                        {move.delta >= 0 ? <ArrowUpRight size={14} /> : <ArrowDownRight size={14} />}
                      </span>

                      <div className="sc-history-main">
                        <div className="sc-history-top">
                          <span className="sc-history-type">{move.type || 'Movement'}</span>
                          <span className="sc-history-date">{move.type === 'Stock In' ? `Arrived ${move.date || '—'}` : (move.date || '—')}</span>
                          {move.unitPrice != null && move.type !== 'Adjustment' && (
                            <span className="sc-history-price">at {formatCurrency(Number(move.unitPrice))} each</span>
                          )}
                        </div>
                        {marks.length > 0 && (
                          <div className="sc-history-marks">
                            {marks.map((mark) => (
                              <span key={mark.key} className={`sc-mark sc-mark--${mark.key}`} title={mark.tip}>{mark.label}</span>
                            ))}
                          </div>
                        )}
                        <div className="sc-history-meta">
                          {`Recorded${recordedText ? ` ${recordedText}` : ''} by ${move.recordedBy || '—'}`}
                          {move.notes ? ` · ${move.notes}` : ''}
                        </div>
                      </div>

                      <div className="sc-history-numbers">
                        <span className={`sc-history-delta ${move.delta >= 0 ? 'sc-in' : 'sc-out'}`}>
                          {move.delta >= 0 ? '+' : '−'}{Math.abs(move.delta)}
                        </span>
                        <span className="sc-history-balance">balance {move.balance}</span>
                      </div>
                    </li>
                    );
                  })}
                </ol>
              ) : (
                <div className="sc-empty-state">NO MOVEMENTS RECORDED FOR THIS ITEM YET.</div>
              )}

              <h4 className="sc-product-activity-title">Activity Report</h4>
              {productActivityLoading ? (
                <div className="sc-empty-state ui-loading">Loading product activity…</div>
              ) : productActivityError ? (
                <div className="sc-error-banner" role="alert">{productActivityError}</div>
              ) : productActivityLog.length > 0 ? (
                <>
                <ol className="sc-activity-list">
                  {(showAllActivity ? productActivityLog : productActivityLog.slice(0, 5)).map((item) => {
                    const { Icon, cls, label } = activityPresentation(item);
                    return (
                      <li className="sc-activity-item" key={item.id}>
                        <span className={`sc-activity-dot ${cls}`}><Icon size={14} /></span>
                        <div className="sc-activity-main">
                          <div className="sc-activity-top">
                            <span className="sc-activity-action">{label}</span>
                          </div>
                          <div className="sc-activity-detail">{item.description}</div>
                          <div className="sc-activity-actor">By {item.userName || 'Unknown user'}</div>
                          <div className="sc-activity-time">
                            <Clock size={10} />
                            {item.createdAt
                              ? new Date(item.createdAt).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' })
                              : '—'}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ol>
                {productActivityLog.length > 5 && (
                  <button type="button" className="sc-activity-more" onClick={() => setShowAllActivity((open) => !open)}>
                    {showAllActivity ? 'Show the newest 5 only' : `Show all ${productActivityLog.length} activities`}
                  </button>
                )}
                </>
              ) : (
                <div className="sc-empty-state">No stock activity recorded for this product yet.</div>
              )}
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* ===== ACTIVITY DRAWER ===== */}
      {showActivity && createPortal(
        <div className="sc-drawer-overlay" onClick={() => setShowActivity(false)}>
          <aside
            className="sc-activity-drawer"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="sc-activity-title"
          >
            <div className="sc-drawer-header">
              <div className="sc-drawer-heading">
                <span className="sc-modal-icon" aria-hidden="true"><Activity size={18} /></span>
                <div className="sc-modal-titles">
                  <h3 id="sc-activity-title">Transaction History</h3>
                  <p className="sc-modal-subtitle">
                    Every change to inventory — adds, edits and deletions.
                  </p>
                </div>
              </div>
              <button
                className="sc-modal-close-btn"
                onClick={() => setShowActivity(false)}
                type="button"
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>

            <div className="sc-drawer-body">
              {activityLoading ? (
                <div className="sc-empty-state ui-loading">Loading stock activity…</div>
              ) : activityError ? (
                <div className="sc-error-banner" role="alert">{activityError}</div>
              ) : activityLog.length === 0 ? (
                <div className="sc-empty-state">
                  No activity yet. Adding, editing or deleting an entry will show up here.
                </div>
              ) : (
                <ol className="sc-activity-list">
                  {activityLog.map((item) => {
                    const { Icon, cls, label } = activityPresentation(item);
                    return (
                      <li className="sc-activity-item" key={item.id}>
                        <span className={`sc-activity-dot ${cls}`}>
                          <Icon size={14} />
                        </span>
                        <div className="sc-activity-main">
                          <div className="sc-activity-top">
                            <span className="sc-activity-action">{label}</span>
                            <span className="sc-activity-product">{item.meta?.product || '—'}</span>
                          </div>
                          <div className="sc-activity-detail">{item.description}</div>
                          <div className="sc-activity-actor">By {item.userName || 'Unknown user'}</div>
                          <div className="sc-activity-time">
                            <Clock size={10} />
                            {item.createdAt
                              ? new Date(item.createdAt).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' })
                              : '—'}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>

            {!activityLoading && !activityError && activityLog.length > 0 && (
              <div className="sc-drawer-footer">
                <span className="sc-drawer-count">{activityLog.length} record{activityLog.length !== 1 ? 's' : ''}</span>
              </div>
            )}
          </aside>
        </div>,
        document.body
      )}
    </div>
  );
}

export default StockControl;