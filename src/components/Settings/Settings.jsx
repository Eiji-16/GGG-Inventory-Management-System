import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { limitDigits } from '../../utils/numberLimit';
import MarqueeText from '../../utils/marqueeText';
import { PageToast } from '../../utils/toast';
import {
  Sun,
  Moon,
  ChevronDown,
  RotateCcw,
  Check,
  Info,
  Search,
  PenLine,
  X,
} from 'lucide-react';
import './settings.css';
import { readShowFieldHints, saveShowFieldHints } from '../../fieldHints';
import {
  SAFETY_STOCK_DEFAULTS,
  DEFAULT_SAFETY_STOCK,
  DEFAULT_LOW_POINT,
  DEFAULT_CRITICAL_POINT,
} from '../../data/safetyStock';
import { CURRENCIES, useCurrency } from '../../CurrencyContext';
import CustomSelect from '../Forecasting/CustomSelect';
import { useVariantPolicies } from '../../data/variantPolicies'; /* per-variant reorder points (2026-12-08) */
import RoleAccess from './roleAccess';
import SystemData from './systemData';
import SystemRules from './systemRules';
import MaintenanceMode from './maintenanceMode';
import apiFetch from '../../apiFetch';
import { DEFAULT_SYSTEM_NAME, SYSTEM_NAME_MAX, setSystemName, useSystemName } from '../../systemName';

const THEMES = [
  { value: 'soft-white', label: 'Soft White' },
  { value: 'lavender', label: 'Lavender' },
  { value: 'citrus', label: 'Teal Citrus' },
  { value: 'olive', label: 'Olive' },
  { value: 'graphite', label: 'Graphite' },
  { value: 'midnight-blue', label: 'Midnight Blue' },
  { value: 'ember', label: 'Ember' },
  // Real dark mode: black and white (2026-11-06).
  { value: 'noir', label: 'Dark' },
];
const LIGHT_THEMES = ['soft-white', 'lavender', 'citrus', 'olive'];
const MAX_POLICY_COUNT = 1_000_000;

const validatePolicyValue = (field, value) => {
  if (value === '' || value == null) return '';

  const number = Number(value);
  if (!Number.isFinite(number) || !Number.isInteger(number)) return 'Enter a whole number.';
  if (number < 0) return 'Enter zero or a positive number.';
  if (field === 'leadTimeDays' && number > 365) return 'Lead time cannot exceed 365 days.';
  // Overstock (2026-12-04): days between purchases 1–365, a typed maximum at least 1.
  if (field === 'orderCycleDays' && (number < 1 || number > 365)) return 'Enter 1 to 365 days.';
  if (field === 'maxPoint' && number < 1) return 'Enter 1 or more.';
  if (field === 'safetyDays' && (number < 1 || number > 365)) return 'Enter 1 to 365 days.';
  if (number > MAX_POLICY_COUNT) return `Value cannot exceed ${MAX_POLICY_COUNT.toLocaleString()}.`;
  return '';
};

const validateRequiredPolicyValue = (field, value) => (
  (value === '' || value == null) && field !== 'leadTimeDays' && field !== 'orderCycleDays'
    ? 'This value is required.'
    : validatePolicyValue(field, value)
);

function Settings({
  theme,
  onThemeChange,
  role = 'Staff',
  safetyStock = SAFETY_STOCK_DEFAULTS,
  onUpdateSafetyStock,
  policyLoading = false,
  policyError = '',
  // From Role Access ("Change currency"); the server checks the same box.
  canChangeCurrency: canChangeCurrencyProp,
  isSuperAdmin: isSuperAdminProp,
  // 2026-12-04 (team): 'policy' = the Stock Policy tab (only the Safety
  // Stock Policy, full width). Settings itself no longer shows the policy.
  mode = 'settings',
}) {
  const policyPage = mode === 'policy';
  const isSuperAdmin = isSuperAdminProp ?? role === 'Super Admin';
  const canChangeCurrency = canChangeCurrencyProp ?? (role === 'Super Admin' || role === 'Admin');
  const { currency, currencySymbol, updateCurrency } = useCurrency();

  /* ===== SYSTEM NAME (Super Admin, 2026-11-06) =====
     One name for the whole system: browser tab, sidebar, login page, reports
     and emails. Saved on the server (PUT /branding/name). */
  const systemName = useSystemName();
  const [nameDraft, setNameDraft] = useState(systemName);
  const [nameSaving, setNameSaving] = useState(false);
  const [nameSaved, setNameSaved] = useState(false);
  const [nameError, setNameError] = useState('');
  useEffect(() => { setNameDraft(systemName); }, [systemName]);
  const nameChanged = nameDraft.trim().replace(/\s+/g, ' ') !== systemName;
  const saveSystemName = async (value = nameDraft) => {
    const name = String(value).trim().replace(/\s+/g, ' ');
    if (name.length < 2) { setNameError('The name must be at least 2 characters.'); return; }
    setNameSaving(true);
    setNameError('');
    setNameSaved(false);
    try {
      const response = await apiFetch('/branding/name', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ name }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(Object.values(body?.errors || {}).flat()[0] || body?.message || `Could not save (${response.status}).`);
      setSystemName(body.name);
      setNameSaved(true);
      window.setTimeout(() => setNameSaved(false), 3000);
    } catch (error) {
      setNameError(error.message || 'The name could not be saved.');
    } finally {
      setNameSaving(false);
    }
  };
  const activeThemeName = THEMES.find((option) => option.value === theme)?.label || 'Midnight Blue';
  const selectedThemeRef = useRef(theme);
  const themeButtonRefs = useRef([]);
  selectedThemeRef.current = theme;

  // Starts closed for everyone; the Super Admin opens it when needed.
  const [advancedOpen, setAdvancedOpen] = useState(policyPage);
  const [policyQuery, setPolicyQuery] = useState('');
  const [draft, setDraft] = useState(() => safetyStock);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [policyInputErrors, setPolicyInputErrors] = useState({});
  const [currencySaving, setCurrencySaving] = useState(false);
  const [currencyError, setCurrencyError] = useState('');
  const [currencySaved, setCurrencySaved] = useState(false);
  const [showFieldHints, setShowFieldHints] = useState(readShowFieldHints);


  const toggleFieldHints = () => {
    const next = !showFieldHints;
    setShowFieldHints(next);
    saveShowFieldHints(next);
  };

  /* ===== SERVICE LEVEL (2026-12-04, Phase 8) =====
     One setting for every product: how often the calculated safety stock
     should cover the waiting time (90 / 95 / 97.5 / 99%). */
  const savedServiceLevel = String(Object.values(safetyStock || {})[0]?.serviceLevel || '95');
  const [serviceLevelDraft, setServiceLevelDraft] = useState(savedServiceLevel);

  useEffect(() => {
    setDraft(safetyStock);
    setPolicyInputErrors({});
    setServiceLevelDraft(savedServiceLevel);
  }, [safetyStock]);

  const rows = useMemo(
    () => Object.entries(draft).map(([productId, values]) => ({ productId, ...values })),
    [draft]
  );

  /* ===== PER-VARIANT REORDER POINTS (2026-12-08, IT experts) =====
     variantPolicies = the server's numbers per variant; variantDraft = typed
     changes not applied yet: { [productCode]: { [variantName]: {safetyStock, lowPoint, criticalPoint} } }.
     Saved with Apply Policy (PUT /api/variant-policies/{code}). */
  const [variantPolicies, reloadVariantPolicies] = useVariantPolicies(safetyStock);
  const [variantDraft, setVariantDraft] = useState({});
  const variantDirty = Object.keys(variantDraft).length > 0;
  const variantValue = (code, variant, field) => {
    const typed = variantDraft[code]?.[variant.name]?.[field];
    if (typed !== undefined) return typed;
    const saved = { safetyStock: variant.safetyTyped, lowPoint: variant.lowTyped, criticalPoint: variant.criticalTyped }[field];
    return saved == null ? '' : String(saved);
  };
  const editVariant = (code, variant, field, value) => {
    const clean = String(value).replace(/[^0-9]/g, '').slice(0, 7);
    setSaved(false);
    setSaveError('');
    setVariantDraft((current) => {
      const product = { ...(current[code] || {}) };
      const entry = {
        safetyStock: variantValue(code, variant, 'safetyStock'),
        lowPoint: variantValue(code, variant, 'lowPoint'),
        criticalPoint: variantValue(code, variant, 'criticalPoint'),
        ...(product[variant.name] || {}),
        [field]: clean,
      };
      // Low and Critical go together: typing one fills the other with today's number.
      if (field === 'lowPoint' && clean !== '' && entry.criticalPoint === '') entry.criticalPoint = String(variant.criticalPoint);
      if (field === 'criticalPoint' && clean !== '' && entry.lowPoint === '') entry.lowPoint = String(variant.lowPoint);
      if ((field === 'lowPoint' || field === 'criticalPoint') && clean === '') { entry.lowPoint = ''; entry.criticalPoint = ''; }
      product[variant.name] = entry;
      return { ...current, [code]: product };
    });
  };

  const dirty = useMemo(
    () => variantDirty || JSON.stringify(draft) !== JSON.stringify(safetyStock)
      || serviceLevelDraft !== savedServiceLevel
      || rows.some((row) => !row.configured),
    [draft, safetyStock, rows, serviceLevelDraft, savedServiceLevel, variantDirty]
  );

  /* ===== SAFETY STOCK USED BY THE FORMULAS (2026-12-04, Phase 8) =====
     Typed = the number typed; Formula = the server's calculated safety stock
     (professor's PDF formula); Days = days of stock × daily sales. Falls back
     to the typed number when there isn't enough data (same as the server). */
  const effectiveSafetyFor = (row) => {
    const typed = Number(row.safetyStock) || 0;
    if (row.safetyMode === 'calculated') return row.calculatedSafety?.units ?? typed;
    if (row.safetyMode === 'days') {
      const daily = (Number(row.demandFromHistory) || 0) / 365;
      const days = Number(row.safetyDays);
      return days > 0 && daily > 0 ? Math.ceil(days * daily) : typed;
    }
    return typed;
  };

  const setSafetyMode = (row, mode) => {
    setSaved(false);
    setSaveError('');
    if (mode !== 'days') {
      setPolicyInputErrors((current) => {
        const next = { ...current };
        delete next[`${row.productId}:safetyDays`];
        return next;
      });
    }
    setDraft((prev) => ({
      ...prev,
      [row.productId]: { ...prev[row.productId], safetyMode: mode, safetyDays: mode === 'days' ? prev[row.productId].safetyDays : '' },
    }));
  };

  /* ===== LIVE REORDER POINT (same formula as the server) =====
     safety stock + (last 12 months of sales ÷ 365) × lead time, where lead
     time is the override if set, else the supplier's. */
  const previewFor = (row) => {
    const safety = effectiveSafetyFor(row);
    // Override → supplier → default lead time from "Security and defaults" (2026-11-11).
    const lead = row.leadTimeDays !== '' && row.leadTimeDays != null
      ? Number(row.leadTimeDays)
      : (row.supplierLeadTimeDays ?? row.defaultLeadTimeDays ?? null);
    const daily = (Number(row.demandFromHistory) || 0) / 365;
    if (lead == null || !Number.isFinite(Number(lead)) || daily <= 0) {
      return { point: safety, detail: lead == null ? 'no lead time set' : 'no sales in the last 12 months' };
    }
    return {
      point: Math.ceil(safety + daily * Number(lead)),
      detail: `${safety} + ${daily.toFixed(1)}/day × ${lead} days`,
    };
  };

  /* ===== MAXIMUM LEVEL PREVIEW (2026-12-04, Overstock — panel revision 3.1) =====
     Same formula as the server (ReorderPointService::maximumLevel):
       safety stock + daily sales × (lead time + days between purchases)
     Days between purchases: the typed number, else the server's default
     (Economic Order Quantity ÷ daily sales when costs are saved, else 30).
     The saved value always comes back from the server. */
  const maxPreviewFor = (row) => {
    if (row.maxMode === 'manual') {
      return { point: row.maxPoint === '' ? null : Number(row.maxPoint), detail: 'typed by you' };
    }
    const safety = effectiveSafetyFor(row);
    const lead = row.leadTimeDays !== '' && row.leadTimeDays != null
      ? Number(row.leadTimeDays)
      : (row.supplierLeadTimeDays ?? row.defaultLeadTimeDays ?? 0);
    const cycle = row.orderCycleDays !== '' && row.orderCycleDays != null
      ? Number(row.orderCycleDays)
      : Number(row.orderCycleDefaultDays) || 30;
    // 2026-12-08: the server's daily sales for the maximum (next month's forecast ÷ days), else the 12-month average.
    const fromForecast = row.maximumDemandSource === 'forecast' && Number(row.maximumDailyDemand) > 0;
    const daily = fromForecast ? Number(row.maximumDailyDemand) : (Number(row.demandFromHistory) || 0) / 365;
    if (daily <= 0) return { point: null, detail: 'no sales in the last 12 months' };
    // Never below the reorder point (same guard as the server).
    const point = Math.max(Math.ceil(safety + daily * (Number(lead) + cycle)), previewFor(row).point);
    return {
      point,
      detail: `${safety} + ${daily.toFixed(1)}/day${fromForecast ? ' (forecast)' : ''} × (${lead} + ${cycle} days)`,
    };
  };
  const cycleHint = (row) => (row.orderCycleDefaultSource === 'economic_order_quantity'
    ? `Blank = ${row.orderCycleDefaultDays} days (Economic Order Quantity ÷ daily sales)`
    : `Blank = ${row.orderCycleDefaultDays ?? 30} days (one month)`);

  const setMaxMode = (row, mode) => {
    setSaved(false);
    setSaveError('');
    if (mode === 'formula') {
      setPolicyInputErrors((current) => {
        const next = { ...current };
        delete next[`${row.productId}:maxPoint`];
        return next;
      });
    }
    const preview = maxPreviewFor({ ...row, maxMode: 'formula' });
    setDraft((prev) => ({
      ...prev,
      [row.productId]: {
        ...prev[row.productId],
        maxMode: mode,
        // Start Manual from the current formula maximum, so nothing jumps.
        maxPoint: mode === 'manual' ? (prev[row.productId].maxPoint === '' ? (preview.point ?? '') : prev[row.productId].maxPoint) : '',
      },
    }));
  };

  const maxError = (row) => {
    if (row.maxMode !== 'manual') return '';
    if (row.maxPoint === '' || row.maxPoint == null) return 'Enter the maximum.';
    if (row.statusMode === 'manual' && row.lowPoint !== '' && Number(row.maxPoint) <= Number(row.lowPoint)) return 'Must be above Low.';
    return '';
  };

  /* Status bands from the Low and Critical points (same rule as the server). */
  /* ===== STATUS DOTS =====
     Compact look (2026-11-17): a coloured dot and the numbers, e.g.
     ● >8  ● 4–8  ● 1–3. The Healthy / Low / Critical key is in the toolbar,
     and the full name shows on hover and is read aloud. */
  const bandsFor = (critical, low) => {
    const criticalText = critical === 1 ? '1' : `1–${critical}`;
    return (
      <>
        <span className="s-dot is-healthy" title={`Healthy: above ${low}`} aria-label={`Healthy above ${low}`}><i aria-hidden="true" />&gt;{low}</span>
        {low > critical && <span className="s-dot is-low" title={`Low: ${critical + 1}–${low}`} aria-label={`Low ${critical + 1} to ${low}`}><i aria-hidden="true" />{critical + 1}–{low}</span>}
        {critical >= 1 && <span className="s-dot is-critical" title={`Critical: ${criticalText}`} aria-label={`Critical ${criticalText}`}><i aria-hidden="true" />{criticalText}</span>}
      </>
    );
  };

  /* Automatic = Low at the reorder point, Critical at safety stock.
     Manual    = the owner types the Low and Critical points. */
  const setStatusMode = (row, mode) => {
    setSaved(false);
    setSaveError('');
    if (mode === 'auto') {
      setPolicyInputErrors((current) => {
        const next = { ...current };
        delete next[`${row.productId}:lowPoint`];
        delete next[`${row.productId}:criticalPoint`];
        return next;
      });
    }
    const preview = previewFor(row);
    setDraft((prev) => ({
      ...prev,
      [row.productId]: {
        ...prev[row.productId],
        statusMode: mode,
        // Start Manual from the current automatic points, so nothing jumps.
        lowPoint: mode === 'manual' ? (prev[row.productId].lowPoint === '' ? preview.point : prev[row.productId].lowPoint) : '',
        criticalPoint: mode === 'manual' ? (prev[row.productId].criticalPoint === '' ? effectiveSafetyFor(row) : prev[row.productId].criticalPoint) : '',
      },
    }));
  };

  const manualError = (row) => {
    if (row.statusMode !== 'manual') return '';
    if (row.lowPoint === '' || row.criticalPoint === '') return 'Enter both points.';
    if (Number(row.criticalPoint) > Number(row.lowPoint)) return 'Critical must be at or below Low.';
    return '';
  };

  const editRow = (productId, field, rawValue) => {
    // Digit limits (2026-11-10): lead time up to 3 digits (365), counts up to 7 (1,000,000).
    const value = limitDigits(rawValue, { whole: field === 'leadTimeDays' || field === 'orderCycleDays' || field === 'safetyDays' ? 3 : 7 });
    const error = validatePolicyValue(field, value);
    const errorKey = `${productId}:${field}`;
    setPolicyInputErrors((current) => {
      if (error) return { ...current, [errorKey]: error };
      const next = { ...current };
      delete next[errorKey];
      return next;
    });
    if (error) return;

    setSaved(false);
    setSaveError('');
    setDraft((prev) => ({
      ...prev,
      [productId]: { ...prev[productId], [field]: value === '' ? '' : Number(value) },
    }));
  };

  const resetRow = (productId) => {
    setSaved(false);
    setSaveError('');
    setPolicyInputErrors((current) => Object.fromEntries(
      Object.entries(current).filter(([key]) => !key.startsWith(`${productId}:`))
    ));
    setDraft((prev) => ({
      ...prev,
      [productId]: {
        ...prev[productId],
        safetyStock: DEFAULT_SAFETY_STOCK,
        leadTimeDays: '',
        statusMode: 'manual',
        lowPoint: DEFAULT_LOW_POINT,
        criticalPoint: DEFAULT_CRITICAL_POINT,
        maxMode: 'formula',
        maxPoint: '',
        orderCycleDays: '',
        safetyMode: 'typed',
        safetyDays: '',
      },
    }));
  };

  const applyChanges = async () => {
    if (!onUpdateSafetyStock) return;
    const fieldsFor = (row) => [
      'safetyStock', 'leadTimeDays', 'orderCycleDays',
      ...(row.statusMode === 'manual' ? ['lowPoint', 'criticalPoint'] : []),
      ...(row.maxMode === 'manual' ? ['maxPoint'] : []),
      ...(row.safetyMode === 'days' ? ['safetyDays'] : []),
    ];
    const invalid = rows.find((row) => (
      fieldsFor(row).some((field) => validateRequiredPolicyValue(field, row[field])) || manualError(row) || maxError(row)
    ));
    if (Object.keys(policyInputErrors).length > 0) {
      setSaveError('Correct the highlighted policy values before applying changes.');
      return;
    }
    if (invalid) {
      const fields = fieldsFor(invalid);
      const fieldErrors = fields.reduce((errors, field) => {
        const error = validateRequiredPolicyValue(field, invalid[field]);
        if (error) errors[`${invalid.productId}:${field}`] = error;
        return errors;
      }, {});
      setPolicyInputErrors((current) => ({ ...current, ...fieldErrors }));
      const invalidField = fields.find((field) => validateRequiredPolicyValue(field, invalid[field]));
      setSaveError(`${invalid.productName}: ${invalidField ? validateRequiredPolicyValue(invalidField, invalid[invalidField]) : (manualError(invalid) || maxError(invalid))}`);
      return;
    }
    setSaving(true);
    setSaveError('');
    try {
      const policyDirty = JSON.stringify(draft) !== JSON.stringify(safetyStock)
        || serviceLevelDraft !== savedServiceLevel
        || rows.some((row) => !row.configured);
      if (policyDirty) {
        await onUpdateSafetyStock(draft, serviceLevelDraft !== savedServiceLevel ? { serviceLevel: serviceLevelDraft } : {});
      }
      // Per-variant numbers (2026-12-08): one save per changed product; empty = follow the product.
      for (const [code, changes] of Object.entries(variantDraft)) {
        const variants = {};
        (variantPolicies[code]?.variants || []).forEach((variant) => {
          const value = (field) => {
            const raw = changes[variant.name]?.[field] ?? { safetyStock: variant.safetyTyped, lowPoint: variant.lowTyped, criticalPoint: variant.criticalTyped }[field];
            return raw === '' || raw == null ? null : Number(raw);
          };
          variants[variant.name] = { safetyStock: value('safetyStock'), lowPoint: value('lowPoint'), criticalPoint: value('criticalPoint') };
        });
        const response = await apiFetch(`/api/variant-policies/${encodeURIComponent(code)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ variants }),
        });
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          const name = rows.find((row) => row.productId === code)?.productName || code;
          throw new Error(`${name}: ${Object.values(body?.errors || {}).flat()[0] || body?.message || `variants could not be saved (${response.status})`}`);
        }
        setVariantDraft((current) => {
          const next = { ...current };
          delete next[code];
          return next;
        });
      }
      reloadVariantPolicies();
      setSaved(true);
    } catch (error) {
      setSaveError(error.message || 'Could not apply the reorder policy.');
    } finally {
      setSaving(false);
    }
  };

  const handleCurrencyChange = async (nextCurrency) => {
    setCurrencySaving(true);
    setCurrencyError('');
    setCurrencySaved(false);
    try {
      await updateCurrency(nextCurrency);
      setCurrencySaved(true);
    } catch (error) {
      setCurrencyError(error.message || 'Could not save the currency preference.');
    } finally {
      setCurrencySaving(false);
    }
  };

  const discardChanges = () => {
    setDraft(safetyStock);
    setVariantDraft({});
    setServiceLevelDraft(savedServiceLevel);
    setSaved(false);
    setSaveError('');
    setPolicyInputErrors({});
  };

  const restoreThemePreview = () => {
    document.documentElement.setAttribute('data-theme', selectedThemeRef.current);
  };

  const chooseTheme = (nextTheme) => {
    selectedThemeRef.current = nextTheme;
    document.documentElement.setAttribute('data-theme', nextTheme);
    onThemeChange(nextTheme);
  };

  const handleThemeKeyDown = (event, index) => {
    let nextIndex;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % THEMES.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + THEMES.length) % THEMES.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = THEMES.length - 1;
    } else {
      return;
    }

    event.preventDefault();
    const nextTheme = THEMES[nextIndex].value;
    chooseTheme(nextTheme);
    themeButtonRefs.current[nextIndex]?.focus();
  };

  /* Product search inside the policy card (display only; saving still sends
     every product's draft). */
  const policyQueryText = policyQuery.trim().toLowerCase();
  /* ===== STOCK POLICY REDESIGN (2026-12-04, team: "organized, professional,
     clean and easy to understand") =====
     Summary tiles, an always-visible search, filter chips, an "Edited" mark
     on changed rows and a footer that says how many products changed. The
     save logic below is unchanged. */
  const [policyFilter, setPolicyFilter] = useState('all');
  // 2026-12-05 (team): sort dropdown + "Need help" product tour (the help text panel was removed).
  const [policySort, setPolicySort] = useState('name-asc');
  // 2026-12-08: the product shown in the side panel (null = the first card; phones: sheet closed).
  const [openPolicyRow, setOpenPolicyRow] = useState(null);
  // Phones (≤820px): the Stock Policy panel is a bottom sheet.
  const [policyIsPhone, setPolicyIsPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia?.('(max-width: 820px)').matches);
  useEffect(() => {
    const media = window.matchMedia?.('(max-width: 820px)');
    if (!media) return undefined;
    const update = () => setPolicyIsPhone(media.matches);
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);
  // "Need help" tour: the top-bar button on every tab (PageTour, 2026-12-05).
  const policyRef = useRef(null);
  const hasLeadTime = (row) => (row.leadTimeDays !== '' && row.leadTimeDays != null)
    || row.supplierLeadTimeDays != null || row.defaultLeadTimeDays != null;
  const hasSales = (row) => (Number(row.demandFromHistory) || 0) > 0;
  const isRowChanged = (row) => Boolean(variantDraft[row.productId]) || JSON.stringify(draft[row.productId]) !== JSON.stringify(safetyStock?.[row.productId]);
  const changedCount = rows.filter(isRowChanged).length;
  const policyCounts = {
    all: rows.length,
    manualStatus: rows.filter((row) => row.statusMode === 'manual').length,
    manualMax: rows.filter((row) => row.maxMode === 'manual').length,
    safetyFormula: rows.filter((row) => row.safetyMode === 'calculated' || row.safetyMode === 'days').length,
    changed: changedCount,
    noLeadTime: rows.filter((row) => !hasLeadTime(row)).length,
    noSales: rows.filter((row) => !hasSales(row)).length,
  };
  const matchesFilter = (row) => (
    policyFilter === 'manualStatus' ? row.statusMode === 'manual'
      : policyFilter === 'manualMax' ? row.maxMode === 'manual'
        : policyFilter === 'safetyFormula' ? (row.safetyMode === 'calculated' || row.safetyMode === 'days')
          : policyFilter === 'changed' ? isRowChanged(row)
            : policyFilter === 'noLeadTime' ? !hasLeadTime(row)
              : policyFilter === 'noSales' ? !hasSales(row)
                : true
  );
  const visibleRows = rows.filter((row) => matchesFilter(row) && (!policyQueryText || [
    row.productId,
    row.productName,
    row.category,
    row.brand,
    row.model,
    row.supplierName,
  ].some((field) => String(field || '').toLowerCase().includes(policyQueryText))))
    .sort((a, b) => {
      if (policySort === 'point-desc' || policySort === 'point-asc') {
        const diff = (Number(previewFor(a).point) || 0) - (Number(previewFor(b).point) || 0);
        if (diff !== 0) return policySort === 'point-desc' ? -diff : diff;
      }
      const byName = String(a.productName || '').localeCompare(String(b.productName || ''), undefined, { sensitivity: 'base', numeric: true });
      return policySort === 'name-desc' ? -byName : byName;
    });
  const filterOptions = [
    { value: 'all', label: 'All products', sub: String(policyCounts.all) },
    { value: 'changed', label: 'Edited — not applied yet', sub: String(policyCounts.changed) },
    { value: 'manualStatus', label: 'Manual status levels', sub: String(policyCounts.manualStatus) },
    { value: 'manualMax', label: 'Manual maximum', sub: String(policyCounts.manualMax) },
    { value: 'safetyFormula', label: 'Safety stock by Formula / Days', sub: String(policyCounts.safetyFormula) },
    { value: 'noLeadTime', label: 'No lead time set', sub: String(policyCounts.noLeadTime) },
    { value: 'noSales', label: 'No sales in 12 months', sub: String(policyCounts.noSales) },
  ];
  const sortOptions = [
    { value: 'name-asc', label: 'Product A–Z' },
    { value: 'name-desc', label: 'Product Z–A' },
    { value: 'point-desc', label: 'Reorder point: high to low' },
    { value: 'point-asc', label: 'Reorder point: low to high' },
  ];

  /* ===== SAFETY STOCK POLICY (the card; also the whole Stock Policy tab) ===== */
  const policySection = (
    <section className={`s-card s-policy${advancedOpen ? ' is-open' : ''}${isSuperAdmin ? '' : ' is-locked'}${policyPage ? ' is-page' : ''}`} aria-labelledby="s-policy-title" ref={policyRef}>

      {advancedOpen && (
        <div className="s-policy-body" id="s-policy-body">
          {/* Toolbar: search, filters, service level */}
          <div className="sp-toolbar">
            {/* 2026-12-05 (team): same expanding search as the other pages (icon → opens on click). */}
            <div className="s-search xs-search sp-search" data-tour="search">
              <Search size={13} aria-hidden="true" />
              <input
                autoComplete="off"
                type="search"
                placeholder="Search product, brand, model, category or supplier"
                value={policyQuery}
                onChange={(e) => setPolicyQuery(e.target.value)}
                aria-label="Search products in the stock policy"
              />
            </div>
            <div className="sp-select" data-tour="filter">
              <CustomSelect
                id="sp-filter"
                className="sp-filter-select"
                value={policyFilter}
                onChange={setPolicyFilter}
                ariaLabel="Filter products"
                options={filterOptions}
              />
              <CustomSelect
                id="sp-sort"
                className="sp-sort-select"
                value={policySort}
                onChange={setPolicySort}
                ariaLabel="Sort products"
                options={sortOptions}
              />
            </div>
            {/* Service level only matters for safety stock set to Formula, so it
                shows only when a product uses Formula (2026-12-04, team). */}
            {rows.some((row) => row.safetyMode === 'calculated') && (
            <div className="sp-service" data-tour="service" title="Service level: how sure the Formula safety stock should be that stock lasts until the delivery arrives (95% = runs out in about 1 of 20 waits). Higher = more extra units. Only affects products whose safety stock is set to Formula.">
              <span className="sp-service-label">Service level</span>
              <div className="s-mode-toggle" role="radiogroup" aria-label="Service level for the calculated safety stock">
                {['90', '95', '97.5', '99'].map((level) => (
                  <button
                    key={level}
                    type="button"
                    role="radio"
                    aria-checked={serviceLevelDraft === level}
                    className={serviceLevelDraft === level ? 'is-active' : ''}
                    onClick={() => { setServiceLevelDraft(level); setSaved(false); }}
                  >
                    {level}%
                  </button>
                ))}
              </div>
            </div>
            )}
            <span className="sp-legend" aria-label="Stock status colours" data-tour="legend">
              <span><i className="is-healthy" />Healthy</span>
              <span><i className="is-low" />Low</span>
              <span><i className="is-critical" />Critical</span>
              <span><i className="is-over" />Overstock</span>
            </span>
          </div>

          {/* ===== 2026-12-08 CARDS + SIDE PANEL (team picked option B) =====
              Left: one card per product (reorder point big, a red / yellow / green
              bar, Safety · Lead · Max). Click a card → its settings in the panel on
              the right. Same save logic as before (editRow / setSafetyMode /
              setStatusMode / setMaxMode / resetRow, Apply Policy below). */}
          {(() => {
            const selectedRow = visibleRows.find((row) => row.productId === openPolicyRow) || visibleRows[0] || null;
            const rowInfo = (row) => {
              const preview = previewFor(row);
              const maxPreview = maxPreviewFor(row);
              const safetyMode = row.safetyMode || 'typed';
              const statusManual = row.statusMode === 'manual';
              const maxMode = row.maxMode === 'manual' ? 'manual' : 'formula';
              const safetyValue = effectiveSafetyFor(row);
              const leadTyped = row.leadTimeDays !== '' && row.leadTimeDays != null;
              const leadValue = leadTyped ? Number(row.leadTimeDays) : (row.supplierLeadTimeDays ?? row.defaultLeadTimeDays ?? null);
              const critical = statusManual ? Number(row.criticalPoint) || 0 : safetyValue;
              const low = statusManual ? Number(row.lowPoint) || 0 : preview.point;
              const hasError = Object.keys(policyInputErrors).some((key) => key.startsWith(`${row.productId}:`)) || Boolean(maxError(row)) || Boolean(statusManual && manualError(row));
              return { preview, maxPreview, safetyMode, statusManual, maxMode, safetyValue, leadTyped, leadValue, critical, low, hasError };
            };
            /* ===== SIDE PANEL: the chosen product's settings ===== */
            const panelEl = (
              <aside className="sp3-panel" aria-label="Edit the chosen product">
                {!selectedRow ? (
                  <p className="sp3-panel-empty">Choose a product to edit its policy.</p>
                ) : (() => {
                  const row = selectedRow;
                  const info = rowInfo(row);
                  const inputError = (field) => policyInputErrors[`${row.productId}:${field}`];
                  const calc = row.calculatedSafety || {};
                  return (
                    <>
                      <div className="sp3-panel-head">
                        <span>
                          <small className="sp3-eyebrow">Editing</small>
                          <strong>{row.productName}</strong>
                          <small>{[row.brand, row.model, row.supplierName || 'No supplier'].filter(Boolean).join(' · ')}</small>
                        </span>
                        <button type="button" className="sp3-sheet-close" onClick={() => setOpenPolicyRow(null)} aria-label="Close"><X size={15} /></button>
                      </div>
                      <div className="sp3-big">
                        <div title={info.preview.detail} data-tour="col-point"><small>Reorder at</small><strong>{info.preview.point.toLocaleString()}</strong></div>
                        <div title={info.maxPreview.detail}><small>Maximum</small><strong>{info.maxPreview.point == null ? '—' : info.maxPreview.point.toLocaleString()}</strong></div>
                      </div>
                      <div className="sp3-ranges" data-tour="col-status">
                        {info.statusManual && manualError(row)
                          ? <small className="s-policy-input-error">{manualError(row)}</small>
                          : (
                            <>
                            <span><i className="is-critical" />{info.critical <= 1 ? '1' : `1–${info.critical}`}</span>
                            {info.low > info.critical && <span><i className="is-low" />{info.critical + 1}–{info.low}</span>}
                            <span><i className="is-healthy" />&gt;{info.low}</span>
                            </>
                          )}
                      </div>

                      {/* Safety stock: Typed / Auto (formula) / Days */}
                      <div className="sp3-line" data-tour="col-safety">
                        <label>Safety stock{info.safetyMode === 'days' && !inputError('safetyDays') && <small className="sp3-label-sub" title={`${row.safetyDays || 0} days of sales`}> = {info.safetyValue.toLocaleString()}</small>}{info.safetyMode === 'calculated' && calc.units == null && <small className="sp3-label-sub" title={`${calc.reason || 'Not enough data yet'} — the typed number is used`}> · typed {Number(row.safetyStock) || 0}</small>}</label>
                        <span className="sp3-ctrl">
                          <span className="s-mode-toggle sp3-seg" role="radiogroup" aria-label={`Safety stock for ${row.productName}: typed, auto or days`}>
                            {[['typed', 'T', 'Typed: your own number'], ['calculated', 'A', 'Auto: worked out from past sales and the service level'], ['days', 'D', 'Days: that many days of sales']].map(([mode, label, tip]) => (
                            <button key={mode} type="button" role="radio" title={tip} aria-label={tip.split(':')[0]} aria-checked={info.safetyMode === mode} className={info.safetyMode === mode ? 'is-active' : ''} onClick={() => setSafetyMode(row, mode)}>{label}</button>
                            ))}
                          </span>
                          {info.safetyMode === 'typed' && (
                            <input type="number" min="0" max={MAX_POLICY_COUNT} step="1" value={row.safetyStock ?? ''}
                            onChange={(e) => editRow(row.productId, 'safetyStock', e.target.value)}
                            aria-label={`Safety stock for ${row.productName}`} aria-invalid={Boolean(inputError('safetyStock'))} />
                          )}
                          {info.safetyMode === 'days' && (
                            <input type="number" min="1" max="365" step="1" value={row.safetyDays ?? ''}
                            onChange={(e) => editRow(row.productId, 'safetyDays', e.target.value)}
                            aria-label={`Safety stock in days for ${row.productName}`} aria-invalid={Boolean(inputError('safetyDays'))}
                            title={`${row.safetyDays || 0} days of sales = ${info.safetyValue} units`} />
                          )}
                          {info.safetyMode === 'calculated' && (
                            <strong className="sp3-value" title={calc.units != null ? `${calc.serviceLevel}% service level · ${calc.months} months of sales` : `${calc.reason || 'Not enough data yet'} — the typed ${row.safetyStock} is used`}>
                            {(calc.units ?? (Number(row.safetyStock) || 0)).toLocaleString()}
                            </strong>
                          )}
                        </span>

                        {(inputError('safetyStock') || inputError('safetyDays')) && <small className="s-policy-input-error">{inputError('safetyStock') || inputError('safetyDays')}</small>}
                      </div>

                      {/* Lead time: blank = supplier / default */}
                      <div className="sp3-line" data-tour="col-lead">
                        <label>Lead time</label>
                        <span className="sp3-ctrl">
                          <input type="number" min="0" max="365" step="1" value={row.leadTimeDays ?? ''}
                            onChange={(e) => editRow(row.productId, 'leadTimeDays', e.target.value)}
                            aria-label={`Lead time override in days for ${row.productName}`} aria-invalid={Boolean(inputError('leadTimeDays'))}
                            placeholder={row.supplierLeadTimeDays != null ? String(row.supplierLeadTimeDays) : row.defaultLeadTimeDays != null ? String(row.defaultLeadTimeDays) : '—'}
                            title={row.supplierLeadTimeDays != null ? `Blank = supplier’s ${row.supplierLeadTimeDays} days` : row.defaultLeadTimeDays != null ? `Blank = default ${row.defaultLeadTimeDays} days` : 'No lead time set'} />
                          <span className="sp3-unit">days</span>
                        </span>
                        {inputError('leadTimeDays') && <small className="s-policy-input-error">{inputError('leadTimeDays')}</small>}
                      </div>

                      {/* Low · Critical: Auto / Manual */}
                      <div className="sp3-line">
                        <label>Low · Critical</label>
                        <span className="sp3-ctrl">
                          <span className="s-mode-toggle sp3-seg" role="radiogroup" aria-label={`Status points for ${row.productName}`}>
                            {[['auto', 'A', 'Auto: Low = reorder point, Critical = safety stock'], ['manual', 'M', 'Manual: your own Low and Critical numbers']].map(([mode, label, tip]) => (
                            <button key={mode} type="button" role="radio" title={tip} aria-label={tip.split(':')[0]} aria-checked={(row.statusMode || 'auto') === mode} className={(row.statusMode || 'auto') === mode ? 'is-active' : ''} onClick={() => setStatusMode(row, mode)}>{label}</button>
                            ))}
                          </span>
                          {info.statusManual ? (
                            <>
                            <input type="number" min="0" max={MAX_POLICY_COUNT} step="1" value={row.lowPoint ?? ''}
                              onChange={(e) => editRow(row.productId, 'lowPoint', e.target.value)}
                              aria-label={`Low point for ${row.productName}`} title="Low at (yellow)" className="is-low" aria-invalid={Boolean(inputError('lowPoint'))} />
                            <input type="number" min="0" max={MAX_POLICY_COUNT} step="1" value={row.criticalPoint ?? ''}
                              onChange={(e) => editRow(row.productId, 'criticalPoint', e.target.value)}
                              aria-label={`Critical point for ${row.productName}`} title="Critical at (red)" className="is-critical" aria-invalid={Boolean(inputError('criticalPoint'))} />
                            </>
                          ) : <strong className="sp3-value">{info.low.toLocaleString()} · {info.critical.toLocaleString()}</strong>}
                        </span>
                        {(inputError('lowPoint') || inputError('criticalPoint')) && <small className="s-policy-input-error">{inputError('lowPoint') || inputError('criticalPoint')}</small>}
                      </div>

                      {/* Maximum: Auto / Manual (Overstock above it) */}
                      <div className="sp3-line" data-tour="col-max">
                        <label>Maximum</label>
                        <span className="sp3-ctrl">
                          <span className="s-mode-toggle sp3-seg" role="radiogroup" aria-label={`Maximum for ${row.productName}`}>
                            {[['formula', 'A', 'Auto: safety stock + daily sales × (lead time + days between purchases)'], ['manual', 'M', 'Manual: a number you type']].map(([value, label, tip]) => (
                            <button key={value} type="button" role="radio" title={tip} aria-label={tip.split(':')[0]} aria-checked={info.maxMode === value} className={info.maxMode === value ? 'is-active' : ''} onClick={() => setMaxMode(row, value)}>{label}</button>
                            ))}
                          </span>
                          {info.maxMode === 'manual' ? (
                            <input type="number" min="1" max={MAX_POLICY_COUNT} step="1" value={row.maxPoint ?? ''}
                            onChange={(e) => editRow(row.productId, 'maxPoint', e.target.value)}
                            aria-label={`Maximum stock for ${row.productName}`} aria-invalid={Boolean(inputError('maxPoint') || maxError(row))}
                            title="Above this the product shows as Overstock" />
                          ) : (
                            <>
                            <span className="sp3-unit">every</span>
                            <input type="number" min="1" max="365" step="1" value={row.orderCycleDays ?? ''}
                              placeholder={String(row.orderCycleDefaultDays ?? 30)}
                              onChange={(e) => editRow(row.productId, 'orderCycleDays', e.target.value)}
                              aria-label={`Days between purchases for ${row.productName}. ${cycleHint(row)}`}
                              aria-invalid={Boolean(inputError('orderCycleDays'))} title={cycleHint(row)} />
                            <span className="sp3-unit">days</span>
                            </>
                          )}
                        </span>
                        {(inputError('maxPoint') || inputError('orderCycleDays') || maxError(row)) && <small className="s-policy-input-error">{inputError('maxPoint') || inputError('orderCycleDays') || maxError(row)}</small>}
                      </div>

                      {/* ===== VARIANTS (2026-12-08): each colour / size its own numbers ===== */}
                      {(variantPolicies[row.productId]?.variants || []).length > 0 && (
                        <div className="sp3-variants" data-tour="variants">
                          <div className="sp3-variants-head">
                            <span>Variants</span>
                            <small>grey = follows the product</small>
                          </div>
                          <table>
                            <thead>
                              <tr><th>Variant</th><th>Stock</th><th>Safety</th><th>Low</th><th>Critical</th></tr>
                            </thead>
                            <tbody>
                              {variantPolicies[row.productId].variants.map((variant) => (
                                <tr key={variant.name} title={`${variant.sharePct}% of this product's sales (last 12 months) · reorder point ${variant.reorderPoint}`}>
                                  <td><i className={`sp3-dot is-${variant.status}`} aria-hidden="true" />{variant.name}</td>
                                  <td>{variant.stock.toLocaleString()}</td>
                                  {[['safetyStock', variant.safetyStock], ['lowPoint', variant.lowPoint], ['criticalPoint', variant.criticalPoint]].map(([field, auto]) => (
                                    <td key={field}>
                                      <input
                                        type="text"
                                        inputMode="numeric"
                                        value={variantValue(row.productId, variant, field)}
                                        placeholder={String(auto)}
                                        onChange={(e) => editVariant(row.productId, variant, field, e.target.value)}
                                        aria-label={`${({ safetyStock: 'Safety stock', lowPoint: 'Low', criticalPoint: 'Critical' })[field]} for ${row.productName} ${variant.name}`}
                                      />
                                    </td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}

                      <button
                        type="button"
                        className="sp3-reset-btn"
                        onClick={() => resetRow(row.productId)}
                        title={`Reset to safety stock ${DEFAULT_SAFETY_STOCK}, Low ${DEFAULT_LOW_POINT}, Critical ${DEFAULT_CRITICAL_POINT}`}
                        data-tour="reset"
                      >
                        <RotateCcw size={13} /> Reset this product
                      </button>
                    </>
                  );
                })()}
              </aside>
            );
            return (
              <div className={`sp3-shell`}>
                <div className="sp3-cards" role="list" aria-label="Products in the stock policy" data-tour="cards">
                  {policyLoading && <div className="s-policy-empty ui-loading">Loading products and reorder policies…</div>}
                  {policyError && <div className="s-policy-error" role="alert">{policyError}</div>}
                  {!policyLoading && !policyError && rows.length === 0 && (
                    <div className="s-policy-empty">No products are available in the catalog.</div>
                  )}
                  {!policyLoading && rows.length > 0 && visibleRows.length === 0 && (
                    <div className="s-policy-empty">{policyQueryText ? `No products match “${policyQuery}”.` : 'No products in this filter.'}</div>
                  )}
                  {visibleRows.map((row) => {
                    const info = rowInfo(row);
                    const changed = isRowChanged(row);
                    const isSelected = selectedRow?.productId === row.productId;
                    const cardVariants = variantPolicies[row.productId]?.variants || [];
                    const lowVariantCount = cardVariants.filter((variant) => variant.status !== 'healthy').length;
                    const tag = info.hasError ? 'Check'
                      : changed ? 'Edited'
                        : lowVariantCount > 0 ? `${lowVariantCount} low`
                        : (info.statusManual || info.maxMode === 'manual') ? 'Manual'
                          : info.safetyMode === 'days' ? 'Days'
                            : info.safetyMode === 'calculated' ? 'Auto' : '';
                    // Bar: red = Critical, yellow = Low, green = Healthy (up to the maximum).
                    const top = Math.max(Number(info.maxPreview.point) || 0, info.low * 1.6, 1);
                    const redPct = Math.max(4, Math.min(80, (info.critical / top) * 100));
                    const yellowPct = Math.max(4, Math.min(92 - redPct, ((info.low - info.critical) / top) * 100));
                    return (
                      <button
                        type="button"
                        role="listitem"
                        key={row.productId}
                        className={`sp3-card${isSelected ? ' is-selected' : ''}${changed ? ' is-changed' : ''}${info.hasError ? ' has-error' : ''}`}
                        onClick={() => setOpenPolicyRow(row.productId)}
                        aria-pressed={isSelected}
                        title={[row.productName, row.brand, row.model].filter(Boolean).join(' · ')}
                      >
                        <span className="sp3-card-top">
                          <span className="sp3-card-name">
                            <strong>{row.productName}</strong>
                            <small>{row.supplierName || row.brand || 'No supplier'}</small>
                          </span>
                          {tag ? <em className={`sp3-tag is-${tag.toLowerCase().replace(/^\d+ /, 'n-')}`}>{tag}</em> : <PenLine size={12} className="sp3-pen" aria-hidden="true" />}
                        </span>
                        <span className="sp3-point" title={info.preview.detail}>
                          <strong>{info.preview.point.toLocaleString()}</strong>
                          <small>reorder at</small>
                        </span>
                        <span className="sp3-bar" aria-hidden="true">
                          <i className="is-critical" style={{ width: `${redPct}%` }} />
                          <i className="is-low" style={{ width: `${yellowPct}%` }} />
                          <i className="is-healthy" />
                        </span>
                        {cardVariants.length > 0 ? (
                          <span className="sp3-kv sp3-kv-variants" title="Each variant's own reorder point">
                            {cardVariants.slice(0, 2).map((variant) => (
                              <span key={variant.name}>{variant.name} <b className={`is-${variant.status}`}>{variant.lowPoint.toLocaleString()}</b></span>
                            ))}
                            {cardVariants.length > 2 && <span>+{cardVariants.length - 2}</span>}
                          </span>
                        ) : (
                        <span className="sp3-kv">
                          <span>Safety <b>{info.safetyValue.toLocaleString()}</b></span>
                          <span>Lead <b>{info.leadValue == null ? '—' : `${info.leadValue}d`}</b></span>
                          <span>Max <b>{info.maxPreview.point == null ? '—' : info.maxPreview.point.toLocaleString()}</b></span>
                        </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {/* Phones: the panel opens as a sheet from the bottom (portal, so no
                    parent transform/zoom can push it off the screen). */}
                {policyIsPhone
                  ? (openPolicyRow && selectedRow ? createPortal(
                    <div className="sp3-sheet-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpenPolicyRow(null); }}>
                      {panelEl}
                    </div>,
                    document.body,
                  ) : null)
                  : panelEl}
              </div>
            );
          })()}

          {/* Footer stays visible */}
          <footer className="s-policy-footer">
            <span className="s-policy-footer-status">
              <PageToast message={saveError} type="error" onShown={() => setSaveError('')} />
              {!saveError && dirty && (
                <span className="s-unsaved">
                  <i aria-hidden="true" /> {changedCount > 0 ? `${changedCount} product${changedCount === 1 ? '' : 's'} changed` : 'Unsaved changes'}
                  {serviceLevelDraft !== savedServiceLevel ? ` · service level ${serviceLevelDraft}%` : ''} — not applied yet
                </span>
              )}
              {!saveError && !dirty && !saved && <span className="sp-footer-hint hint-text">Edit any number, then Apply Policy. Changes update every page.</span>}
              {!saveError && saved && !dirty && <span className="s-saved-flag"><Check size={12} /> Policy applied</span>}
            </span>
            <button
              type="button"
              className="s-ghost-btn"
              onClick={discardChanges}
              disabled={!dirty || saving}
            >
              <RotateCcw size={13} /> Discard
            </button>
            <button
              type="button"
              className="s-primary-btn"
              data-tour="apply"
              onClick={applyChanges}
              disabled={!dirty || saving || policyLoading || Boolean(policyError)}
            >
              {saving ? 'Applying…' : 'Apply Policy'}
            </button>
          </footer>
        </div>
      )}
    </section>
  );

  /* Stock Policy tab (2026-12-04, team: Super Admin, Planning section): only the policy, full width. */
  if (policyPage) {
    return (
      <div className="s-container s-policy-page">
        {isSuperAdmin ? policySection : <p className="s-policy-error" role="alert">Only the Super Admin can open the Stock Policy.</p>}
      </div>
    );
  }

  /* Super Admin-only controls share the right column; preferences stay left. */
  return (
    <div className={`s-container${isSuperAdmin ? ' s-container-split' : ''}`}>
      <div className="s-col">
      {/* ===== PREFERENCES ===== */}
      <section className="s-card s-prefs" aria-labelledby="s-prefs-title">
        <header className="s-card-head">
          <div className="s-card-titles">
            <h2 className="s-card-title" id="s-prefs-title">Preferences</h2>
            <span className="s-card-sub hint-text">Display options for the whole workspace</span>
          </div>
        </header>

        {/* Appearance */}
        <div className="s-pref-row">
          <span className="s-pref-icon" aria-hidden="true">
            {LIGHT_THEMES.includes(theme) ? <Sun size={15} /> : <Moon size={15} />}
          </span>
          <div className="s-pref-text">
            <span className="s-pref-title">Appearance</span>
            <span className="s-pref-desc">{activeThemeName} theme is active</span>
          </div>
          <div
            className="s-theme-selector"
            role="radiogroup"
            aria-label="Choose appearance theme"
            data-active-theme={theme}
            // The gold line fills up to the chosen dot (works for any number of themes).
            style={{ '--theme-count': THEMES.length, '--theme-index': Math.max(0, THEMES.findIndex((option) => option.value === theme)) }}
            onPointerLeave={restoreThemePreview}
          >
            <span className="s-theme-track" aria-hidden="true">
              <span className="s-theme-track-progress" />
            </span>
            {THEMES.map((option, index) => (
              <button
                key={option.value}
                ref={(element) => { themeButtonRefs.current[index] = element; }}
                type="button"
                className={`s-theme-stop s-theme-stop-${option.value}${theme === option.value ? ' is-selected' : ''}`}
                role="radio"
                aria-checked={theme === option.value}
                aria-label={option.label}
                aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Home End"
                data-theme-name={option.label}
                tabIndex={theme === option.value ? 0 : -1}
                onPointerEnter={() => document.documentElement.setAttribute('data-theme', option.value)}
                onClick={() => chooseTheme(option.value)}
                onKeyDown={(event) => handleThemeKeyDown(event, index)}
              >
                <span className="s-theme-stop-dot" aria-hidden="true" />
              </button>
            ))}
          </div>
        </div>

        {/* Currency — shown to the Super Admin only (2026-11-11). Admin and
            Staff still see amounts in the chosen currency everywhere. */}
        {isSuperAdmin && (
        <div className="s-pref-row s-pref-row-currency">
          <span className="s-pref-icon s-pref-icon-text" aria-hidden="true">{currencySymbol}</span>
          <div className="s-pref-text">
            <label className="s-pref-title" htmlFor="s-currency">Currency</label>
            <span className="s-pref-desc hint-text">
              {canChangeCurrency
                ? 'Applies to every account and report. Amounts are not converted.'
                : 'Set for the whole system by someone with currency access.'}
            </span>
            {currencySaving && <span className="s-pref-status" role="status">Saving currency…</span>}
            {currencySaved && <span className="s-pref-status" role="status"><Check size={11} /> Saved for the whole system</span>}
            <PageToast message={currencyError} type="error" onShown={() => setCurrencyError('')} />
          </div>
          <CustomSelect
            id="s-currency"
            className="s-currency-select"
            value={currency}
            onChange={handleCurrencyChange}
            disabled={currencySaving || !canChangeCurrency}
            ariaLabel="System currency"
            options={CURRENCIES.map((option) => ({ value: option.code, label: option.label }))}
          />
        </div>
        )}

        {/* System name (Super Admin only) */}
        {isSuperAdmin && (
          <div className="s-pref-row s-pref-row-name">
            <span className="s-pref-icon" aria-hidden="true"><PenLine size={15} /></span>
            <div className="s-pref-text">
              <label className="s-pref-title" htmlFor="s-system-name">System name</label>
              <span className="s-pref-desc hint-text">Shown in the browser tab, the sidebar, the login page, reports and emails, for every account.</span>
              {/* 2026-11-12: the limit (40 characters) and how many are used. */}
              <span className="s-pref-desc hint-text s-name-count" aria-live="polite">{nameDraft.length}/{SYSTEM_NAME_MAX} characters</span>
              {nameSaving && <span className="s-pref-status" role="status">Saving name…</span>}
              {nameSaved && <span className="s-pref-status" role="status"><Check size={11} /> Saved for the whole system</span>}
              <PageToast message={nameError} type="error" onShown={() => setNameError('')} />
            </div>
            <form
              className="s-name-field"
              onSubmit={(event) => { event.preventDefault(); if (nameChanged) saveSystemName(); }}
            >
              <input
                id="s-system-name"
                type="text"
                autoComplete="off"
                maxLength={SYSTEM_NAME_MAX}
                value={nameDraft}
                onChange={(event) => { setNameDraft(event.target.value); setNameError(''); }}
                disabled={nameSaving}
              />
              <button type="submit" className="s-name-save" disabled={nameSaving || !nameChanged || nameDraft.trim().length < 2}>
                Save
              </button>
              {systemName !== DEFAULT_SYSTEM_NAME && (
                <button
                  type="button"
                  className="s-name-reset"
                  onClick={() => saveSystemName(DEFAULT_SYSTEM_NAME)}
                  disabled={nameSaving}
                  title={`Use the original name: ${DEFAULT_SYSTEM_NAME}`}
                  aria-label="Use the original name"
                >
                  <RotateCcw size={13} />
                </button>
              )}
            </form>
          </div>
        )}

        {/* Font size removed 2026-12-04 (team): everyone uses the normal size. */}

        {/* Field descriptions */}
        <div className="s-pref-row">
          <span className="s-pref-icon" aria-hidden="true"><Info size={15} /></span>
          <div className="s-pref-text">
            <span className="s-pref-title" id="s-hints-title">Show field descriptions</span>
            <span className="s-pref-desc">Short helper notes under inputs (like “About 20–25% of the unit cost per year”) the short descriptions above tables and cards, and the line under each page title. Errors and numbers always stay.</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={showFieldHints}
            aria-labelledby="s-hints-title"
            className={`s-switch${showFieldHints ? ' is-on' : ''}`}
            onClick={toggleFieldHints}
          >
            <span className="s-switch-knob" aria-hidden="true" />
          </button>
        </div>
      </section>
      </div>

      {isSuperAdmin && (
      <div className="s-admin-col">
      {/* ===== ROLE ACCESS (Super Admin only) ===== */}
      <RoleAccess />

      {/* ===== SECURITY AND DEFAULTS (Super Admin only, 2026-11-11) ===== */}
      <SystemRules />

      {/* ===== MAINTENANCE MODE (Super Admin only, 2026-12-05) ===== */}
      <MaintenanceMode />

      {/* ===== DATA & SYSTEM: backup, import, reset (Super Admin only) ===== */}
      <SystemData />

      {/* Safety Stock Policy: its own tab, Planning → Stock Policy (2026-12-04, team). */}
      </div>
      )}
    </div>
  );
}

export default Settings;
