import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useRef } from 'react';
import { PageToast } from '../../utils/toast';
import { createPortal } from 'react-dom';
import {
  LayoutDashboard,
  Users,
  Boxes,
  TrendingUp,
  BarChart3,
  LogOut,
  Bell,
  BellOff,
  AlertTriangle,
  PackageCheck,
  TrendingUp as TrendUpIcon,
  Info,
  Check,
  User,
  Menu,
  X,
  UsersRound,
  Settings as SettingsIcon,
  BellRing,
  CircleUserRound,
  Camera,
  Trash2,
  PanelLeft,
  ShieldCheck,
  Wrench,
  HelpCircle,
  Sun,
  Moon,
} from 'lucide-react'; /* ===== ICONS ===== */

import './landingPage.css'; /* ===== STYLES ===== */
import apiFetch from '../../apiFetch';
import { SAFETY_STOCK_DEFAULTS, DEFAULT_SAFETY_STOCK, reorderPointFor, safetyPointFor, statusPointsFor } from '../../data/safetyStock'; /* ===== POLICY ===== */
import Dashboard from '../Dashboard/dashboard'; /* ===== DASHBOARD ===== */
import ProductSupplier from '../ProductSupplier/productSupplier'; /* ===== PRODUCTS ===== */
import SalesForecasting from '../Forecasting/forecasting'; /* ===== FORECASTING ===== */
import ReportAnalytics from '../Reports/reports'; /* ===== REPORTS ===== */
import StockManagement from '../StockControl/stockControl'; /* ===== STOCK ===== */
import ReorderAlerts from '../ReorderAlerts/reorderAlerts'; /* ===== REORDER ALERTS ===== */
import CalculatorModal from '../AutoCalculator/CalculatorModal'; /* ===== ECONOMIC ORDER QUANTITY POP-UP ===== */
import Settings from '../Settings/Settings'; /* ===== SETTINGS ===== */
import Profile from '../Profile/profile'; /* ===== PROFILE ===== */
import Staffs from '../Staffs/staffs'; /* ===== STAFFS ===== */
import TrashBin from '../TrashBin/trashBin'; /* ===== TRASH BIN & ARCHIVE ===== */
import BackButton from '../BackButton/BackButton'; /* ===== BACK BUTTON (2026-12-03) ===== */
import PageTour from '../PageTour/PageTour'; /* ===== "NEED HELP" TOUR (2026-12-05) ===== */
import { TOUR_STEPS } from '../PageTour/pageTourSteps';
import { removePlainBackground } from '../../utils/removePlainBackground'; /* ===== LOGO BACKGROUND ===== */
import { setSystemName, useSystemName } from '../../systemName'; /* ===== SYSTEM NAME ===== */
import playPageEnter from '../../utils/pageEnter'; /* ===== PAGE ENTER WAVE (2026-12-08) ===== */
import revealTheme from '../../utils/themeReveal'; /* ===== NIGHT / LIGHT TOGGLE (2026-12-08) ===== */

/* ===== NOTIFICATION ICONS ===== */
const NOTIF_ICONS = {
  critical: { Icon: AlertTriangle, cls: 'notif-ic-critical' },
  warning:  { Icon: AlertTriangle, cls: 'notif-ic-warning' },
  forecast: { Icon: TrendUpIcon,   cls: 'notif-ic-forecast' },
  success:  { Icon: PackageCheck,  cls: 'notif-ic-success' },
  info:     { Icon: Info,          cls: 'notif-ic-info' },
};

function formatNotificationTime(timestamp) {
  if (!timestamp) return 'Recently';
  const elapsed = Math.max(0, Date.now() - new Date(timestamp).getTime());
  if (!Number.isFinite(elapsed)) return 'Recently';
  const minutes = Math.floor(elapsed / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

function mapSafetyStockPolicies(records) {
  return Object.fromEntries(records.map((record) => {
    const defaults = record.configured ? {} : SAFETY_STOCK_DEFAULTS[record.productName] || {};
    return [record.productId, {
      productName: record.productName,
      safetyStock: record.safetyStock ?? defaults.safetyStock ?? DEFAULT_SAFETY_STOCK,
      leadTimeDays: record.leadTimeDays ?? defaults.leadTimeDays ?? '',
      // Status points: 'auto' (reorder point / safety stock) or 'manual'.
      statusMode: record.statusMode || 'manual',
      lowPoint: record.lowPoint ?? '',
      criticalPoint: record.criticalPoint ?? '',
      // Maximum level for Overstock (2026-12-04): 'formula' or 'manual' (typed maxPoint),
      // and the optional typed days between purchases.
      maxMode: record.maxMode === 'manual' ? 'manual' : 'formula',
      maxPoint: record.maxPoint ?? '',
      orderCycleDays: record.orderCycleDays ?? '',
      // Read-only context for the Settings preview (not saved by the policy).
      category: record.category || '',
      brand: record.brand || '',
      model: record.model || '',
      supplierName: record.supplierName || '',
      supplierLeadTimeDays: record.supplierLeadTimeDays ?? null,
      demandFromHistory: record.demandFromHistory ?? 0,
      defaultLeadTimeDays: record.defaultLeadTimeDays ?? null,
      maximumLevel: record.maximumLevel ?? null,
      orderCycleDefaultDays: record.orderCycleDefaultDays ?? 30,
      orderCycleDefaultSource: record.orderCycleDefaultSource || 'default',
      // 2026-12-08: daily sales behind the maximum (forecast or 12-month average), for the preview.
      maximumDailyDemand: record.maximumDailyDemand ?? null,
      maximumDemandSource: record.maximumDemandSource || 'average',
      // One place for computations (2026-12-04, Phase 5): the reorder point and
      // the Low / Critical levels worked out by the server. safetyStock.js uses
      // these as they are (read-only; never sent back when saving).
      serverReorderPoint: record.reorderPoint ?? null,
      serverStatusMode: record.effectiveStatusMode ?? null,
      serverLowPoint: record.effectiveLowPoint ?? null,
      serverCriticalPoint: record.effectiveCriticalPoint ?? null,
      // Phase 8 (2026-12-04): safety stock mode and the number the formulas use.
      safetyMode: record.safetyMode || 'typed',
      safetyDays: record.safetyDays ?? '',
      serverSafetyStock: record.effectiveSafetyStock ?? null,
      calculatedSafety: record.calculatedSafety || null,
      serviceLevel: record.serviceLevel || '95',
      orderingCost: record.orderingCost ?? defaults.orderingCost ?? '',
      holdingCost: record.holdingCost ?? defaults.holdingCost ?? '',
      configured: record.configured,
    }];
  }));
}

/* ===== EMAIL BUTTON LINKS (2026-11-18) =====
   Buttons in the system's emails open a page directly, for example
   https://ggg-inventory.store/?open=reorder&product=P-0012 opens the
   Reorder List with that product lit up. The link is read once when the
   app loads (it survives the sign-in screen), then removed from the address
   bar so a page refresh does not open it again.
     open=reorder           → Reorder List (+ product=<code> to light it up)
     open=stock-history     → Stock Control, History tab
     open=account-requests  → Staffs, Account Requests tab */
const EMAIL_LINKS = {
  reorder: (params) => ({ view: 'Reorder-Alerts', payload: params.get('product') ? { highlightProductId: params.get('product') } : null }),
  'stock-history': () => ({ view: 'Stock', payload: { view: 'history' } }),
  'account-requests': () => ({ view: 'Staffs', payload: { staffView: 'requests' } }),
};
const emailLink = { current: null };
if (typeof window !== 'undefined') {
  try {
    const params = new URLSearchParams(window.location.search);
    const make = EMAIL_LINKS[params.get('open')];
    if (make) {
      emailLink.current = make(params);
      window.history.replaceState(null, '', window.location.pathname + window.location.hash);
    }
  } catch { /* an odd address: just open the Dashboard */ }
}

/* ===== TAB ADDRESSES (2026-12-03, panel revision 1.1) =====
   Every tab has its own address, e.g. https://ggg-inventory.store/#/stock-control,
   so the browser Back button and the phone's back gesture move between tabs
   instead of leaving the site, and a page refresh stays on the same tab.
   The Dashboard keeps the plain address (no #/...). */
const VIEW_SLUGS = {
  'Product-Supplier': 'products-suppliers',
  Stock: 'stock-control',
  'Reorder-Alerts': 'reorder-list',
  Forecasting: 'forecasting',
  'Stock-Policy': 'stock-policy',
  Reports: 'reports',
  Staffs: 'staffs',
  'Trash-Archive': 'trash-bin',
  Setting: 'settings',
  Profile: 'profile',
};
const SLUG_VIEWS = Object.fromEntries(Object.entries(VIEW_SLUGS).map(([view, slug]) => [slug, view]));
function viewFromAddress() {
  if (typeof window === 'undefined') return 'Dashboard';
  const slug = window.location.hash.replace(/^#\/?/, '').split(/[/?#]/)[0].toLowerCase();
  return SLUG_VIEWS[slug] || 'Dashboard';
}
function hashForView(view) {
  return VIEW_SLUGS[view] ? `#/${VIEW_SLUGS[view]}` : '';
}
function addressForView(view) {
  return window.location.pathname + window.location.search + hashForView(view);
}

/* ===== BACK / FORWARD TRAIL (2026-12-03; fresh every sign-in 2026-12-05) =====
   Each tab the user opens is one browser history step; the step number is
   kept in history.state.gggIndex and the tab of each step in this list.
   2026-12-05 (team): the trail starts EMPTY at every sign-in (and page load):
   no Back / Forward until a tab is opened. Each sign-in gets its own id
   (history.state.gggSession), so steps from an earlier sign-in are ignored. */
const TRAIL_KEY = 'ggg-tab-trail';   // old saved trail (before 2026-12-05) — only removed now
const NAV_SESSION = { id: null };
const historyStep = () => (typeof window !== 'undefined'
  && window.history.state?.gggSession === NAV_SESSION.id
  && Number.isInteger(window.history.state?.gggIndex) ? window.history.state.gggIndex : 0);

function eoqHandoffStorageKey(userId) {
  return `ggg-inventory-forecast-eoq:${userId}`;
}

function readSavedEoqHandoff(userId) {
  if (!userId || typeof window === 'undefined') return null;
  try {
    const saved = window.sessionStorage.getItem(eoqHandoffStorageKey(userId));
    if (!saved) return null;
    const handoff = JSON.parse(saved);
    if (
      handoff?.type !== 'forecast-eoq'
      || !handoff.productId
      || !Number.isFinite(Number(handoff.annualDemand))
      || !Number.isFinite(Number(handoff.baseForecast))
      || !Number.isFinite(Number(handoff.adjustedForecast))
      || !['week', 'month', 'year'].includes(handoff.periodType)
      || !handoff.forecastPeriod
    ) {
      window.sessionStorage.removeItem(eoqHandoffStorageKey(userId));
      return null;
    }
    return handoff;
  } catch (error) {
    console.error('Could not restore the forecast EOQ handoff:', error);
    return null;
  }
}

/* Bell items = reorder alerts. Same rule as the Dashboard "Reorder Alerts"
   card, the sidebar badge and the Reorder Alerts page: a product that has
   at least one stock entry and is at or below its low point. (Staff restock
   requests are added to the bell separately.) */
function createNotifications(summary, policy) {
  const notifications = [];
  (summary.products || []).forEach((product) => {
    if (product.inStockControl === false) return; // no stock entries yet
    const stock = Number(product.stock) || 0;
    const reorderPoint = reorderPointFor({
      productId: product.id,
      productName: product.name,
      safetyStock: product.safetyStock,
      annualDemand: product.annualDemand,
      leadTimeDays: product.leadTimeDays,
    }, policy);
    // Same status points as everywhere else (Automatic or Manual).
    const row = { productId: product.id, productName: product.name, safetyStock: product.safetyStock, annualDemand: product.annualDemand, leadTimeDays: product.leadTimeDays };
    const points = statusPointsFor(row, policy);
    if (stock > points.low) return;
    const safety = safetyPointFor(row, policy);
    const level = stock <= 0 ? 'out' : stock <= points.critical ? 'critical' : 'low';
    notifications.push({
      id: `stock-${product.id}-${level}`,
      type: level === 'low' ? 'warning' : 'critical',
      title: {
        out: `${product.name} is out of stock`,
        critical: `${product.name} is critically low`,
        low: `${product.name} is running low`,
      }[level],
      meta: level === 'low'
        ? `${stock} on hand · low at ${points.low} — time to order`
        : `${stock} on hand · critical at ${points.critical} · safety stock ${safety} · reorder point ${reorderPoint}`,
      time: 'Current stock',
      view: 'Reorder-Alerts',
      read: false,
      // For the visual row in the bell: product, level, stock vs reorder point.
      kind: 'stock',
      product: product.name,
      level,
      stock,
      reorderPoint,
    });
  });

  // "Stock in/out recorded" notices are no longer added: they made the bell
  // number bigger than the Reorder Alerts count. Recent entries are still on
  // the Dashboard and in Stock Control's activity history.

  return notifications;
}

function loadNotificationPreference(key) {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    return {
      readIds: Array.isArray(saved.readIds) ? saved.readIds.filter((id) => typeof id === 'string') : [],
      dismissedIds: Array.isArray(saved.dismissedIds) ? saved.dismissedIds.filter((id) => typeof id === 'string') : [],
    };
  } catch (error) {
    console.error('Could not load notification preferences:', error);
    return { readIds: [], dismissedIds: [] };
  }
}

// Light themes (same list as Settings); the rest are night themes.
const LIGHT_THEME_VALUES = ['soft-white', 'lavender', 'citrus', 'olive'];

function LandingPage({onLogout, onSessionRevoked, user, theme, onThemeChange}) {
  /* ===== ROLE ACCESS =====
     Which pages and buttons this account may use. The Super Admin sets the
     boxes in Settings → Role Access; the server sends the result as
     user.permissions and checks the same boxes on every action.
     Dashboard, Profile and Settings are always open; Staffs is Super Admin only. */
  const role = user?.role || 'staff';
  const isSuperAdminRole = role === 'super_admin' || user?.isSuperAdmin === true;
  const [permissions, setPermissions] = useState(() => user?.permissions || {});
  useEffect(() => { setPermissions(user?.permissions || {}); }, [user?.permissions]);

  /* Pick up changes the Super Admin makes while this account is signed in. */
  const refreshPermissions = useCallback(async () => {
    try {
      const response = await fetch('/api/role-access', { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (!response.ok) return;
      const body = await response.json();
      if (body?.permissions) setPermissions(body.permissions);
    } catch {
      /* keep the last known permissions */
    }
  }, []);
  useEffect(() => {
    // Once a minute, only while this tab is on screen (2026-11-18).
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') refreshPermissions(); }, 60000);
    window.addEventListener('focus', refreshPermissions);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshPermissions);
    };
  }, [refreshPermissions]);

  const can = (key) => isSuperAdminRole || permissions?.[key] === true;
  const VIEW_PERMISSION = {
    'Product-Supplier': 'products.view',
    Stock:              'stock.view',
    'Reorder-Alerts':   'reorder.view',
    'Auto-Calculator':  'calculator.use',
    Forecasting:        'forecast.view',
    Reports:            'reports.view',
  };
  const canAccess = (view) => {
    if (view === 'Dashboard' || view === 'Profile' || view === 'Setting') return true;
    // Stock Policy (2026-12-04, team): the Safety Stock Policy's own tab, Super Admin only.
    if (view === 'Stock-Policy') return isSuperAdminRole;
    // Super Admin, or an Admin with Role Access "Manage Staff" (Staff accounts only).
    if (view === 'Staffs') return isSuperAdminRole || (role === 'admin' && can('staff.manage'));
    // Super Admin, or an Admin with Role Access "Open Trash Bin and restore" (2026-11-11).
    if (view === 'Trash-Archive') return isSuperAdminRole || (role === 'admin' && can('trash.restore'));
    const key = VIEW_PERMISSION[view];
    return key ? can(key) : false;
  };

  /* Settings expects a display-style role name and shows the Safety Stock
     section only for 'Super Admin'. Map the backend role to that label. */
  const roleLabel = { super_admin: 'Super Admin', admin: 'Admin', staff: 'Staff' }[role] || 'Staff';

  const [isSidebarOpen, setIsSidebarOpen] = useState(false); /* ===== SIDEBAR ===== */
  /* Desktop sidebar: icons only (default) or icons with names. The choice is
     saved in this browser. Phones keep their own slide-in menu. */
  const [sidebarExpanded, setSidebarExpanded] = useState(() => {
    try { return localStorage.getItem('ggg-sidebar-mode') === 'labels'; } catch { return false; }
  });
  const toggleSidebarMode = () => {
    setSidebarExpanded((expanded) => {
      const next = !expanded;
      try { localStorage.setItem('ggg-sidebar-mode', next ? 'labels' : 'icons'); } catch { /* storage blocked */ }
      return next;
    });
  };
  // Tables that fill the screen measure again once the sidebar has resized.
  useEffect(() => {
    const timer = window.setTimeout(() => window.dispatchEvent(new Event('resize')), 300);
    return () => window.clearTimeout(timer);
  }, [sidebarExpanded]);
  const [isLogoutConfirmOpen, setIsLogoutConfirmOpen] = useState(false);

  /* ===== SIDEBAR PICTURE =====
     Default: a profile icon. The Super Admin can choose a picture that every
     account then sees (saved on the server, see SystemLogoController). */
  const isSuperAdminUser = isSuperAdminRole;
  const [logoUrl, setLogoUrl] = useState(user?.logoUrl || null);
  // Own profile photo in the sidebar account row (null = initials).
  const [avatarUrl, setAvatarUrl] = useState(user?.avatarUrl || null);
  useEffect(() => {
    const onChange = (event) => setAvatarUrl(event.detail || null);
    window.addEventListener('ggg-avatar-changed', onChange);
    return () => window.removeEventListener('ggg-avatar-changed', onChange);
  }, []);
  const [isLogoModalOpen, setIsLogoModalOpen] = useState(false);
  const [logoBusy, setLogoBusy] = useState(false);
  const [logoError, setLogoError] = useState('');
  const logoFileRef = useRef(null);
  useEffect(() => { setLogoUrl(user?.logoUrl || null); }, [user?.logoUrl]);

  /* ===== SYSTEM NAME + TAB ICON (2026-11-06) =====
     The name the Super Admin chose (Settings → System name) is shown at the
     top of the sidebar and in the browser tab. The tab icon follows the
     system logo while signed in (the default icon otherwise). */
  const systemName = useSystemName();
  /* Sidebar name in two lines when long: the first words (up to 16
     characters) on top, the rest below as a smaller line. */
  const brandLines = useMemo(() => {
    const words = String(systemName || '').trim().split(/\s+/).filter(Boolean);
    if (words.join(' ').length <= 16 || words.length < 2) return [words.join(' '), ''];
    let top = words[0];
    let next = 1;
    while (next < words.length && `${top} ${words[next]}`.length <= 16) {
      top = `${top} ${words[next]}`;
      next += 1;
    }
    return [top, words.slice(next).join(' ')];
  }, [systemName]);
  useEffect(() => { if (user?.systemName) setSystemName(user.systemName); }, [user?.systemName]);
  useEffect(() => {
    const icon = document.querySelector('link[rel="icon"]');
    if (!icon) return undefined;
    const original = icon.getAttribute('data-default-href') || icon.getAttribute('href');
    icon.setAttribute('data-default-href', original);
    if (logoUrl) {
      icon.setAttribute('href', logoUrl);
      icon.removeAttribute('type');
    } else {
      icon.setAttribute('href', original);
    }
    return () => { icon.setAttribute('href', original); icon.setAttribute('type', 'image/svg+xml'); };
  }, [logoUrl]);

  /* ===== LOGO PREVIEW + "REMOVE PLAIN BACKGROUND" (2026-11-06) =====
     Choosing a picture shows a preview first (on a checkered background so
     see-through parts are visible). The switch removes one plain colour
     around the logo (src/utils/removePlainBackground.js); Strength sets how
     much. "Save logo" uploads what the preview shows. */
  const [logoDraft, setLogoDraft] = useState(null);        // { file, url }
  const [logoRemoveBg, setLogoRemoveBg] = useState(false);
  const [logoBgStrength, setLogoBgStrength] = useState(40);
  const [logoCleaned, setLogoCleaned] = useState(null);    // { blob, url, removed, alreadyClear }
  const [logoCleaning, setLogoCleaning] = useState(false);

  const clearLogoDraft = () => {
    setLogoDraft((draft) => { if (draft?.url) URL.revokeObjectURL(draft.url); return null; });
    setLogoCleaned((cleaned) => { if (cleaned?.url) URL.revokeObjectURL(cleaned.url); return null; });
    setLogoRemoveBg(false);
    setLogoBgStrength(40);
  };

  useEffect(() => {
    if (!logoDraft || !logoRemoveBg) return undefined;
    let cancelled = false;
    setLogoCleaning(true);
    const timer = window.setTimeout(async () => {
      try {
        const result = await removePlainBackground(logoDraft.file, { tolerance: logoBgStrength });
        if (cancelled) { URL.revokeObjectURL(result.url); return; }
        setLogoCleaned((previous) => { if (previous?.url) URL.revokeObjectURL(previous.url); return result; });
        setLogoError('');
      } catch (error) {
        if (!cancelled) setLogoError(error.message || 'The background could not be removed.');
      } finally {
        if (!cancelled) setLogoCleaning(false);
      }
    }, 150);   // wait until the Strength slider stops moving
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [logoDraft, logoRemoveBg, logoBgStrength]);

  const closeLogoModal = () => {
    if (logoBusy) return;
    setIsLogoModalOpen(false);
    setLogoError('');
    clearLogoDraft();
  };

  /* ===== LOGO SIZE LIMIT: 10 MB (2026-11-18, was 2 MB). Same limit on the server. ===== */
  const LOGO_MAX_BYTES = 10 * 1024 * 1024;

  // Step 1: a picture was chosen — check it and show the preview.
  const pickLogo = (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setLogoError('Please choose an image file (JPG, PNG, WEBP or GIF).');
      return;
    }
    if (file.size > LOGO_MAX_BYTES) {
      setLogoError('The picture must be 10 MB or smaller.');
      return;
    }
    setLogoError('');
    clearLogoDraft();
    setLogoDraft({ file, url: URL.createObjectURL(file) });
  };

  // Step 2: "Save logo" — upload the original, or the see-through PNG.
  const uploadLogo = async () => {
    if (!logoDraft) return;
    const useCleaned = logoRemoveBg && logoCleaned && !logoCleaned.alreadyClear;
    const file = useCleaned
      ? new File([logoCleaned.blob], 'logo.png', { type: 'image/png' })
      : logoDraft.file;
    if (file.size > LOGO_MAX_BYTES) {
      setLogoError('The picture must be 10 MB or smaller.');
      return;
    }
    setLogoBusy(true);
    setLogoError('');
    try {
      const form = new FormData();
      form.append('logo', file);
      const response = await apiFetch('/branding/logo', { method: 'POST', body: form });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(Object.values(body?.errors || {}).flat()[0] || body?.message || `Upload failed (${response.status}).`);
      }
      setLogoUrl(body.logoUrl || null);
      setIsLogoModalOpen(false);
      clearLogoDraft();
    } catch (error) {
      setLogoError(error.message || 'The picture could not be saved.');
    } finally {
      setLogoBusy(false);
    }
  };

  const removeLogo = async () => {
    setLogoBusy(true);
    setLogoError('');
    try {
      const response = await apiFetch('/branding/logo', { method: 'DELETE' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body?.message || `Remove failed (${response.status}).`);
      setLogoUrl(null);
      setIsLogoModalOpen(false);
    } catch (error) {
      setLogoError(error.message || 'The picture could not be removed.');
    } finally {
      setLogoBusy(false);
    }
  };

  const logoContent = logoUrl
    ? <img className="sidebar-logo-img" src={logoUrl} alt="" onError={() => setLogoUrl(null)} />
    : <CircleUserRound className="sidebar-logo-icon" aria-hidden="true" />;
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const logoutProcessingRef = useRef(false);
  const logoutCancelRef = useRef(null);
  /* ===== ACTIVE VIEW =====
     2026-12-03: opens the tab named in the address bar (e.g. after a page
     refresh), if this account may open it; otherwise the Dashboard. */
  const [activeView, setActiveView] = useState(() => {
    const fromAddress = viewFromAddress();
    return canAccess(fromAddress) ? fromAddress : 'Dashboard';
  });

  /* ===== PAGE ENTER WAVE (2026-12-08, team video) =====
     Cards of the newly opened tab sharpen in one after another. */
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      playPageEnter(document.querySelector('.app-view-panel:not([hidden])'));
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeView]);
  const [visitedViews, setVisitedViews] = useState(() => new Set(['Dashboard', activeView]));
  /* If the Super Admin switches off the page this account is on, go back to the Dashboard. */
  const activeViewAllowed = canAccess(activeView);
  useEffect(() => {
    if (!activeViewAllowed) setActiveView('Dashboard');
  }, [activeViewAllowed]);
  const mainContentRef = useRef(null);
  const viewScrollPositions = useRef({});
  const [handoff, setHandoff] = useState(() => readSavedEoqHandoff(user?.id)); /* ===== HANDOFF ===== */
  /* Economic Order Quantity pop-up (2026-12-05): { request, key } while open. */
  const [calculatorPopup, setCalculatorPopup] = useState(null);
  const [safetyStock, setSafetyStock] = useState(SAFETY_STOCK_DEFAULTS); /* ===== SAFETY STOCK ===== */
  const [policyLoading, setPolicyLoading] = useState(true);
  const [policyError, setPolicyError] = useState('');
  const [policyRefreshKey, setPolicyRefreshKey] = useState(0);
  /* Goes up whenever someone changes data on any computer (see AUTO-REFRESH). */
  const [dataRevision, setDataRevision] = useState(0);
  /* ===== AUTO-REFRESH ONLY THE OPEN PAGE (2026-12-05, Phase 10) =====
     When the data changes, only the page on screen reloads. A page opened
     earlier but now hidden keeps the revision it last saw, and catches up
     (one reload) when it is opened again. Before, every opened page reloaded
     its data on every change, even while hidden. */
  const seenRevisionRef = useRef({});
  const [notifications, setNotifications] = useState([]); /* ===== NOTIFICATION STATE ===== */
  const [reorderAlertCount, setReorderAlertCount] = useState(0); /* ===== SIDEBAR BADGE ===== */
  const notificationPreferenceKey = `ggg-inventory-notifications:${user?.id ?? user?.email ?? 'account'}`;
  const notificationPreferencesRef = useRef(null);
  const notificationPreferenceOwnerRef = useRef(notificationPreferenceKey);
  if (notificationPreferenceOwnerRef.current !== notificationPreferenceKey) {
    notificationPreferenceOwnerRef.current = notificationPreferenceKey;
    notificationPreferencesRef.current = null;
  }
  if (notificationPreferencesRef.current === null) {
    notificationPreferencesRef.current = loadNotificationPreference(notificationPreferenceKey);
  }
  const [notificationsLoading, setNotificationsLoading] = useState(true);
  const [notificationError, setNotificationError] = useState('');
  const [isNotifOpen, setIsNotifOpen] = useState(false); /* ===== NOTIFICATION MENU ===== */
  /* "Need help" tour of the page on screen (2026-12-05); closes when the tab changes. */
  const [tourView, setTourView] = useState(null);
  useEffect(() => { setTourView(null); }, [activeView]);
  const notifRef = useRef(null); /* ===== NOTIFICATION REF ===== */

  const unreadCount = notifications.filter((n) => !n.read).length;
  /* Red number on the bell = UNREAD notifications only (2026-11-06): stock
     alerts, restock requests and account requests not read yet. "Mark all
     read" clears it; a new alert or request brings it back. (How many
     products need restocking still shows on the Reorder List in the sidebar.) */
  const bellCount = unreadCount;

  useEffect(() => {
    if (!isLogoutConfirmOpen) return undefined;
    logoutCancelRef.current?.focus();
    const closeOnEscape = (event) => {
      if (event.key === 'Escape' && !logoutProcessingRef.current) {
        setIsLogoutConfirmOpen(false);
      }
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [isLogoutConfirmOpen]);

  const saveNotificationPreferences = (next) => {
    notificationPreferencesRef.current = next;
    try {
      localStorage.setItem(notificationPreferenceKey, JSON.stringify(next));
    } catch (error) {
      console.error('Could not save notification preferences:', error);
    }
  };

  /* ===== DASHBOARD SUMMARY (shared) =====
     The bell and the Dashboard both need /api/dashboard/summary. When they
     ask at the same moment (e.g. right after login), they share one request
     instead of loading it twice. */
  const summaryRequestRef = useRef({ promise: null, at: 0 });
  const fetchDashboardSummary = useCallback(() => {
    const shared = summaryRequestRef.current;
    if (shared.promise && Date.now() - shared.at < 3000) return shared.promise;
    const promise = fetch('/api/dashboard/summary', { headers: { Accept: 'application/json' }, cache: 'no-store' })
      .then((response) => {
        if (!response.ok) {
          const error = new Error(`Request failed (${response.status}).`);
          error.status = response.status;
          throw error;
        }
        return response.json();
      });
    summaryRequestRef.current = { promise, at: Date.now() };
    // A failed request is not shared: the next ask tries again.
    promise.catch(() => {
      if (summaryRequestRef.current.promise === promise) summaryRequestRef.current = { promise: null, at: 0 };
    });
    return promise;
  }, []);

  useEffect(() => {
    if (policyLoading) return undefined;
    let active = true;
    fetchDashboardSummary()
      .catch((error) => {
        throw new Error(`Could not load notifications (${error.status ?? 'network'}).`);
      })
      .then((summary) => {
        if (!active) return;
        const current = createNotifications(summary, safetyStock);
        setReorderAlertCount(current.filter((notification) => notification.id.startsWith('stock-')).length);
        const activeStockIds = new Set(current
          .filter((notification) => notification.id.startsWith('stock-'))
          .map((notification) => notification.id));
        const previous = notificationPreferencesRef.current;
        const next = {
          readIds: previous.readIds.filter((id) => !id.startsWith('stock-') || activeStockIds.has(id)),
          dismissedIds: previous.dismissedIds.filter((id) => !id.startsWith('stock-') || activeStockIds.has(id)),
        };
        if (
          next.readIds.length !== previous.readIds.length
          || next.dismissedIds.length !== previous.dismissedIds.length
        ) {
          saveNotificationPreferences(next);
        }
        const readIds = new Set(next.readIds);
        const dismissedIds = new Set(next.dismissedIds);
        const stockItems = current
          .filter((notification) => !dismissedIds.has(notification.id))
          .map((notification) => ({ ...notification, read: readIds.has(notification.id) }));
        // Keep restock requests (loaded separately below) at the top.
        setNotifications((previous) => [
          ...previous.filter((notification) => notification.id.startsWith('request-') || notification.id.startsWith('account-')),
          ...stockItems,
        ]);
      })
      .catch((error) => {
        if (active) setNotificationError(error.message || 'Could not load notifications.');
      })
      .finally(() => {
        if (active) setNotificationsLoading(false);
      });
    return () => { active = false; };
  // Reload when stock changes (auto-refresh or a change on this device), so
  // the bell and sidebar badge stay equal to the Dashboard card.
  }, [notificationPreferenceKey, policyLoading, safetyStock, dataRevision, policyRefreshKey]);

  /* ===== RESTOCK REQUESTS IN THE BELL =====
     Staff "Notify" requests (Reorder Alerts). Checked every 30 seconds while
     the system is open, for accounts allowed to see them (Role Access). */
  const canSeeRequests = can('reorder.requests') && can('notifications.view');
  const [requestsVersion, setRequestsVersion] = useState(0);
  useEffect(() => {
    if (!canSeeRequests) {
      setNotifications((previous) => previous.filter((notification) => !notification.id.startsWith('request-')));
      return undefined;
    }
    let active = true;
    const loadRequests = async () => {
      try {
        const response = await fetch('/api/restock-requests', { headers: { Accept: 'application/json' }, cache: 'no-store' });
        if (!response.ok || !active) return;
        const requests = await response.json();
        if (!active || !Array.isArray(requests)) return;
        const items = requests.map((request) => ({
          id: `request-${request.id}`,
          type: 'warning',
          title: `Restock request: ${request.productName}`,
          meta: `${request.requestedBy}${request.note ? `: “${request.note}”` : ''} · ${request.stock ?? 0} on hand`,
          time: formatNotificationTime(request.createdAt),
          view: 'Reorder-Alerts',
          read: false,
          kind: 'request',
          product: request.productName,
          requestedBy: request.requestedBy,
          note: request.note,
          stock: request.stock ?? 0,
        }));
        // Forget read/cleared marks of requests that are closed now.
        const activeIds = new Set(items.map((item) => item.id));
        const previousPrefs = notificationPreferencesRef.current;
        const nextPrefs = {
          readIds: previousPrefs.readIds.filter((id) => !id.startsWith('request-') || activeIds.has(id)),
          dismissedIds: previousPrefs.dismissedIds.filter((id) => !id.startsWith('request-') || activeIds.has(id)),
        };
        if (nextPrefs.readIds.length !== previousPrefs.readIds.length || nextPrefs.dismissedIds.length !== previousPrefs.dismissedIds.length) {
          saveNotificationPreferences(nextPrefs);
        }
        const readIds = new Set(nextPrefs.readIds);
        const dismissedIds = new Set(nextPrefs.dismissedIds);
        setNotifications((previous) => [
          ...items.filter((item) => !dismissedIds.has(item.id)).map((item) => ({ ...item, read: readIds.has(item.id) })),
          ...previous.filter((notification) => !notification.id.startsWith('request-')),
        ]);
      } catch {
        /* offline for a moment — try again on the next tick */
      }
    };
    loadRequests();
    // 2026-11-18: no 30-second timer any more. The 5-second data check below
    // reloads this list (requestsVersion) as soon as a request changes.
    return () => {
      active = false;
    };
  }, [canSeeRequests, requestsVersion, notificationPreferenceKey]); // saveNotificationPreferences/ref are stable for this key

  /* ===== ACCOUNT REQUESTS IN THE BELL (Super Admin, 2026-11-03) =====
     "Request Account Access" from the login page. Checked every 30 seconds,
     and right away when the Staffs page approves or rejects one. Clicking
     opens Staffs, where the request is approved or rejected. */
  // 2026-11-12: also an Admin with Role Access "Approve account requests".
  const canSeeAccountRequests = (isSuperAdminRole || (role === 'admin' && can('staff.requests'))) && can('notifications.view');
  /* 2026-11-11: how many access requests are waiting — shown as a number
     on the Staffs button in the sidebar (same look as the Reorder List). */
  const [accountRequestCount, setAccountRequestCount] = useState(0);

  /* ===== MAINTENANCE MODE PILL (2026-12-05, Super Admin) =====
     While maintenance mode is ON (Settings), the Super Admin sees a small
     "Maintenance mode is ON" pill in the top bar (click = Settings), so it
     isn't left on by mistake. Everyone else is signed out by the server.
     Loaded once, then updated by the Settings card ("ggg-maintenance-changed"). */
  const [maintenanceOn, setMaintenanceOn] = useState(false);
  useEffect(() => {
    if (!isSuperAdminRole) { setMaintenanceOn(false); return undefined; }
    let active = true;
    apiFetch('/api/settings/system', { headers: { Accept: 'application/json' }, cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => { if (active && data) setMaintenanceOn(Boolean(data.maintenanceMode)); })
      .catch(() => {});
    const onChange = (event) => setMaintenanceOn(Boolean(event.detail));
    window.addEventListener('ggg-maintenance-changed', onChange);
    return () => { active = false; window.removeEventListener('ggg-maintenance-changed', onChange); };
  }, [isSuperAdminRole]);
  useEffect(() => {
    if (!canSeeAccountRequests) {
      setAccountRequestCount(0);
      setNotifications((previous) => previous.filter((notification) => !notification.id.startsWith('account-')));
      return undefined;
    }
    let active = true;
    const loadAccountRequests = async () => {
      try {
        const response = await fetch('/staff/account-requests', { headers: { Accept: 'application/json' }, cache: 'no-store' });
        if (!response.ok || !active) return;
        const requests = await response.json();
        if (!active || !Array.isArray(requests)) return;
        const items = requests.filter((request) => request.status === 'pending').map((request) => ({
          id: `account-${request.id}`,
          type: 'info',
          title: `Account request: ${request.name}`,
          meta: `${request.email} · ${request.department || 'No department'} · Approve & Invite in Staffs`,
          time: formatNotificationTime(request.createdAt),
          view: 'Staffs',
          read: false,
          kind: 'account',
        }));
        setAccountRequestCount(items.length);
        const prefs = notificationPreferencesRef.current;
        const readIds = new Set(prefs.readIds);
        const dismissedIds = new Set(prefs.dismissedIds);
        setNotifications((previous) => [
          ...items.filter((item) => !dismissedIds.has(item.id)).map((item) => ({ ...item, read: readIds.has(item.id) })),
          ...previous.filter((notification) => !notification.id.startsWith('account-')),
        ]);
      } catch {
        /* offline for a moment — try again on the next tick */
      }
    };
    loadAccountRequests();
    // 2026-11-18: no 30-second timer; the 5-second data check sends
    // "ggg-account-requests-changed" when a request comes in.
    window.addEventListener('ggg-account-requests-changed', loadAccountRequests);
    return () => {
      active = false;
      window.removeEventListener('ggg-account-requests-changed', loadAccountRequests);
    };
  }, [canSeeAccountRequests, notificationPreferenceKey]); // the preferences ref is stable for this key

  /* ===== AUTO-REFRESH =====
     Every 5 seconds while the browser tab is visible, ask the server for a
     tiny "data version" (a few bytes, see DataVersionController). When it
     changes — someone added, edited or deleted something on any computer —
     the open pages reload their data quietly. Nothing is reloaded when
     nothing changed. */
  useEffect(() => {
    let stopped = false;
    let busy = false;
    let knownVersion = null;
    const check = async () => {
      if (busy || document.visibilityState !== 'visible') return;
      busy = true;
      try {
        const response = await fetch('/api/data-version', { headers: { Accept: 'application/json' }, cache: 'no-store' });
        // Refused (signed out or deactivated): let App check the session now.
        if (response.status === 401 || response.status === 403) {
          window.dispatchEvent(new Event('ggg-session-check'));
          return;
        }
        if (!response.ok) return;
        const { version } = await response.json();
        if (stopped || !version) return;
        if (knownVersion && knownVersion !== version) {
          setDataRevision((n) => n + 1);
          setPolicyRefreshKey((key) => key + 1);      // Stock Control, Reorder Alerts, calculator, Forecasting, Reports, bell
          setRequestsVersion((version) => version + 1); // restock requests in the bell
          refreshPermissions();                          // Role Access may have changed
          // 2026-11-12: a new account request appears in the Staffs badge,
          // the bell and the Account requests list within a few seconds.
          window.dispatchEvent(new Event('ggg-account-requests-changed'));
        }
        knownVersion = version;
      } catch {
        /* offline for a moment — try again on the next tick */
      } finally {
        busy = false;
      }
    };
    check();
    const timer = window.setInterval(check, 5000);
    const onVisible = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  useEffect(() => {
    let active = true;
    fetch('/api/safety-stock', { headers: { Accept: 'application/json' } })
      .then((response) => {
        if (!response.ok) throw new Error(`Could not load reorder policies (${response.status}).`);
        return response.json();
      })
      .then((records) => {
        if (!Array.isArray(records)) throw new Error('The reorder policy response was invalid.');
        if (active) {
          setSafetyStock(mapSafetyStockPolicies(records));
          setPolicyError('');
        }
      })
      .catch((error) => {
        if (active) setPolicyError(error.message || 'Could not load reorder policies.');
      })
      .finally(() => {
        if (active) setPolicyLoading(false);
      });
    return () => { active = false; };
  }, [policyRefreshKey]);

  const saveSafetyStock = async (draft, extra = {}) => {
    const policies = Object.entries(draft).map(([productId, values]) => ({
      productId,
      safetyStock: values.safetyStock,
      // Lead-time override only; blank = use the supplier's lead time.
      leadTimeDays: values.leadTimeDays === '' ? null : values.leadTimeDays,
      statusMode: values.statusMode === 'manual' ? 'manual' : 'auto',
      lowPoint: values.statusMode === 'manual' ? values.lowPoint : null,
      criticalPoint: values.statusMode === 'manual' ? values.criticalPoint : null,
      // Overstock (2026-12-04).
      maxMode: values.maxMode === 'manual' ? 'manual' : 'formula',
      maxPoint: values.maxMode === 'manual' ? values.maxPoint : null,
      orderCycleDays: values.orderCycleDays === '' || values.orderCycleDays == null ? null : values.orderCycleDays,
      // Phase 8 (2026-12-04).
      safetyMode: ['calculated', 'days'].includes(values.safetyMode) ? values.safetyMode : 'typed',
      safetyDays: values.safetyMode === 'days' ? values.safetyDays : null,
    }));
    const response = await apiFetch('/api/safety-stock', {
      method: 'PUT',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      // serviceLevel: one setting for every product (Phase 8), sent only when changed.
      body: JSON.stringify({ policies, ...(extra.serviceLevel ? { serviceLevel: extra.serviceLevel } : {}) }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      const validationMessage = Object.values(body?.errors || {}).flat()[0];
      throw new Error(validationMessage || body?.message || `Could not apply reorder policy (${response.status}).`);
    }
    const records = await response.json();
    setSafetyStock(mapSafetyStockPolicies(records));
    setPolicyError('');
  };

  /* ===== OUTSIDE CLICK ===== */
  useEffect(() => {
    if (!isNotifOpen) return;
    const handleClickOutside = (e) => {
      if (notifRef.current && !notifRef.current.contains(e.target)) {
        setIsNotifOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isNotifOpen]);

  /* 2026-11-11: on phones and tablets the panel closes when the page behind
     it is scrolled (scrolling inside the panel's own list keeps it open). */
  useEffect(() => {
    if (!isNotifOpen) return undefined;
    const narrow = window.matchMedia('(max-width: 820px)');
    const closeOnPageScroll = (event) => {
      if (!narrow.matches) return;
      if (notifRef.current && event.target instanceof Node && notifRef.current.contains(event.target)) return;
      setIsNotifOpen(false);
    };
    document.addEventListener('scroll', closeOnPageScroll, true);
    return () => document.removeEventListener('scroll', closeOnPageScroll, true);
  }, [isNotifOpen]);

  const markAllRead = () => {
    const readIds = new Set(notificationPreferencesRef.current.readIds);
    notifications.forEach((notification) => readIds.add(notification.id));
    saveNotificationPreferences({
      ...notificationPreferencesRef.current,
      readIds: [...readIds],
    });
    setNotifications((previous) => previous.map((notification) => ({ ...notification, read: true })));
  };
  const clearNotifications = () => {
    const dismissedIds = new Set(notificationPreferencesRef.current.dismissedIds);
    notifications.forEach((notification) => dismissedIds.add(notification.id));
    saveNotificationPreferences({
      ...notificationPreferencesRef.current,
      dismissedIds: [...dismissedIds],
    });
    setNotifications([]);
  };

  /* ===== OPEN NOTIFICATION ===== */
  const openNotification = (notif) => {
    const readIds = new Set(notificationPreferencesRef.current.readIds);
    readIds.add(notif.id);
    saveNotificationPreferences({
      ...notificationPreferencesRef.current,
      readIds: [...readIds],
    });
    setNotifications((prev) => prev.map((n) => (n.id === notif.id ? { ...n, read: true } : n)));
    if (notif.view) {
      handleNavigate(notif.view);
      setIsNotifOpen(false);
    }
  };

  const handleLogout = async () => {
    if (logoutProcessingRef.current) return;
    logoutProcessingRef.current = true;
    setIsLoggingOut(true);
    try {
      await onLogout?.();
      setIsLogoutConfirmOpen(false);
    } finally {
      logoutProcessingRef.current = false;
      setIsLoggingOut(false);
    }
  };

  /* ===== NAVIGATION ===== */
  const revisionFor = (view) => {
    if (view === activeView || seenRevisionRef.current[view] === undefined) {
      seenRevisionRef.current[view] = dataRevision;
    }
    return seenRevisionRef.current[view];
  };

  const handleNavigate = (requestedView, payload = null, { fromHistory = false } = {}) => {
    /* 2026-12-05 (team): 'Auto-Calculator' (Reorder List "Calculate Now", Stock
       Control's shortcut, Forecasting "Compute Order Quantity") opens the
       Economic Order Quantity pop-up on the page the user is on — no tab change. */
    if (requestedView === 'Auto-Calculator') {
      if (canAccess('Auto-Calculator')) {
        setCalculatorPopup((previous) => ({ request: payload || {}, key: (previous?.key || 0) + 1 }));
      }
      return;
    }
    // The calculator now lives inside Forecasting (Economic Order Quantity
    // tab). "Order Now" and the Stock Control shortcut still asks for
    // 'Auto-Calculator': open Forecasting with that product instead.
    const view = requestedView === 'Auto-Calculator' ? 'Forecasting' : requestedView;
    const allowed = canAccess(view) && (requestedView !== 'Auto-Calculator' || canAccess('Auto-Calculator'));
    if (!allowed) {
      // Browser/phone back landed on a tab this role may not open: keep the
      // current tab and put its address back.
      if (fromHistory) window.history.replaceState(window.history.state, '', addressForView(activeView));
      return; // role not permitted — ignore
    }
    if (mainContentRef.current) {
      viewScrollPositions.current[activeView] = mainContentRef.current.scrollTop;
    }
    setVisitedViews((previous) => {
      if (previous.has(view)) return previous;
      return new Set(previous).add(view);
    });
    if (payload) {
      setHandoff(payload);
      if (payload.type === 'forecast-eoq' && user?.id) {
        try {
          window.sessionStorage.setItem(eoqHandoffStorageKey(user.id), JSON.stringify(payload));
        } catch (storageError) {
          console.error('Could not persist the forecast EOQ handoff:', storageError);
        }
      }
    } else {
      setHandoff(null);
    }
    setActiveView(view);
    setIsSidebarOpen(false);
    // 2026-12-03: a new browser history step for each tab the user opens, so
    // the phone's back gesture and the Back button return to the previous
    // tab. Moves that came from Back/Forward themselves do not add a step.
    if (!fromHistory && window.location.hash !== hashForView(view)) {
      const step = historyStep() + 1;
      window.history.pushState({ gggView: view, gggIndex: step, gggSession: NAV_SESSION.id }, '', addressForView(view));
      tabTrail.current = [...tabTrail.current.slice(0, step), view];
    }
  };

  /* Back button: the tab of the previous history step, or the Dashboard. */
  // A new id for this sign-in / page load: the trail starts fresh (2026-12-05).
  const navSessionRef = useRef(null);
  if (navSessionRef.current === null) {
    navSessionRef.current = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    NAV_SESSION.id = navSessionRef.current;
    try { sessionStorage.removeItem(TRAIL_KEY); } catch { /* nothing to clear */ }
  }
  const tabTrail = useRef([]);
  const currentStep = historyStep();
  const backView = currentStep > 0 && tabTrail.current[currentStep - 1] && canAccess(tabTrail.current[currentStep - 1])
    ? tabTrail.current[currentStep - 1]
    : null;
  const VIEW_NAMES = {
    Dashboard: 'Dashboard',
    'Product-Supplier': 'Products & Suppliers',
    Stock: 'Stock Control',
    'Reorder-Alerts': 'Reorder List',
    Forecasting: 'Forecasting',
    'Stock-Policy': 'Stock Policy',
    Reports: 'Reports & Analytics',
    Staffs: 'Staffs',
    'Trash-Archive': isSuperAdminRole ? 'Trash & Archive' : 'Trash Bin',
    Setting: 'Settings',
    Profile: 'Profile',
  };
  const goBack = () => {
    if (backView) window.history.back();   // the browser history move opens that tab (see popstate below)
    else handleNavigate('Dashboard');
  };
  /* Forward (2026-12-05): the tab the user went back from, if any (like a browser). */
  const forwardView = tabTrail.current[currentStep + 1] && canAccess(tabTrail.current[currentStep + 1])
    ? tabTrail.current[currentStep + 1]
    : null;
  const goForward = () => { if (forwardView) window.history.forward(); };

  /* Browser Back / Forward and the phone's back gesture (2026-12-03). */
  const navigateRef = useRef(handleNavigate);
  navigateRef.current = handleNavigate;
  useEffect(() => {
    const onHistoryMove = () => {
      // A browser step from before this sign-in (2026-12-05): stay on this
      // sign-in's first tab instead of walking into the old trail.
      if (window.history.state?.gggSession !== NAV_SESSION.id) {
        const start = tabTrail.current[0] || 'Dashboard';
        window.history.replaceState({ gggView: start, gggIndex: 0, gggSession: NAV_SESSION.id }, '', addressForView(start));
        navigateRef.current(start, null, { fromHistory: true });
        return;
      }
      navigateRef.current(viewFromAddress(), null, { fromHistory: true });
    };
    window.addEventListener('popstate', onHistoryMove);
    return () => window.removeEventListener('popstate', onHistoryMove);
  }, []);

  /* Keep the address in step with the tab when the tab changes by itself
     (first load, or the Super Admin switching off this page). On sign-out the
     tab part is removed, so the next sign-in starts on the Dashboard. */
  useEffect(() => {
    const step = historyStep();
    if (window.location.hash !== hashForView(activeView)
      || window.history.state?.gggIndex !== step
      || window.history.state?.gggSession !== NAV_SESSION.id) {
      window.history.replaceState({ ...(window.history.state || {}), gggView: activeView, gggIndex: step, gggSession: NAV_SESSION.id }, '', addressForView(activeView));
    }
    if (tabTrail.current[step] !== activeView) {
      tabTrail.current = [...tabTrail.current.slice(0, step), activeView];
    }
  }, [activeView]);
  useEffect(() => () => {
    if (window.location.hash) window.history.replaceState(null, '', window.location.pathname + window.location.search);
    try { sessionStorage.removeItem(TRAIL_KEY); } catch { /* nothing to clear */ }
  }, []);

  /* ===== OPEN THE PAGE FROM AN EMAIL BUTTON (2026-11-18) =====
     Waits until this role's access is known; a role that may not open the
     page simply stays on the Dashboard. */
  useEffect(() => {
    const link = emailLink.current;
    if (!link || !canAccess(link.view)) return;
    emailLink.current = null;
    handleNavigate(link.view, link.payload);
  }, [permissions, role]); // eslint-disable-line react-hooks/exhaustive-deps

  const clearEoqHandoff = useCallback(() => {
    setHandoff(null);
    if (!user?.id) return;
    try {
      window.sessionStorage.removeItem(eoqHandoffStorageKey(user.id));
    } catch (storageError) {
      console.error('Could not clear the forecast EOQ handoff:', storageError);
    }
  }, [user?.id]);

  useLayoutEffect(() => {
    const mainContent = mainContentRef.current;
    if (!mainContent) return;
    mainContent.scrollTop = viewScrollPositions.current[activeView] ?? 0;
  }, [activeView]);
  return (

    <div className="dashboard-page-wrapper"> {/* ===== PAGE WRAPPER ===== */}
      <div className="dashboard-container-parent">
        {/* ===== SIDEBAR BACKDROP ===== */}
        {isSidebarOpen && (
          <div className="sidebar-backdrop" onClick={() => setIsSidebarOpen(false)} aria-hidden="true" />
        )}
        <aside className={`sidebar-body ${isSidebarOpen ? 'open' : ''}${sidebarExpanded ? ' is-expanded' : ''}`}>
{/* ===== SIDEBAR NAVIGATION ===== */}
  <ul className="sidebar-menu">
      <div className="sidebar-item sidebar-logo-row">
{/* ===== LOGO (profile icon, or the Super Admin's chosen picture) ===== */}
        {isSuperAdminUser ? (
          <button
            id="sidebar-logo"
            type="button"
            className="sidebar-logo-editable"
            onClick={() => setIsLogoModalOpen(true)}
            title="Change system logo"
            aria-label="Change system logo"
          >
            {logoContent}
            <span className="sidebar-logo-camera" aria-hidden="true"><Camera size={9} /></span>
          </button>
        ) : (
          <span id="sidebar-logo" aria-hidden="true">{logoContent}</span>
        )}
        {/* 2026-11-12: a long name continues on a second, smaller line
            (e.g. "GGG Inventory" / "Management System"). Hover shows it all. */}
        <span className="sidebar-brand" title={systemName} tabIndex={0}>
          <strong>{brandLines[0]}</strong>
          {brandLines[1] && <small>{brandLines[1]}</small>}
        </span>
        {/* ===== ICONS ONLY / ICONS WITH NAMES (desktop) ===== */}
        <button
          type="button"
          className="sidebar-mode-toggle"
          onClick={toggleSidebarMode}
          aria-pressed={sidebarExpanded}
          aria-label={sidebarExpanded ? 'Show icons only' : 'Show icons with names'}
          title={sidebarExpanded ? 'Show icons only' : 'Show icons with names'}
        >
          <PanelLeft size={16} strokeWidth={1.9} aria-hidden="true" />
        </button>
        {/* ===== CLOSE BUTTON ===== */}
        <button
          className="sidebar-close-btn"
          aria-label="Close menu"
          onClick={() => setIsSidebarOpen(false)}
        >
          <X size={18} />
        </button>
      </div>



{/* ===== MENUS ===== */}
          <li className="sidebar-section-label">Overview</li>
          <li className={`sidebar-item ${activeView === 'Dashboard' ? 'active' : ''}`}>
            <button onClick={() => handleNavigate('Dashboard')}>
              <LayoutDashboard className="sidebar-icon" />
              <span className="sidebar-label">Dashboard</span>
            </button>
          </li>
          {(canAccess('Product-Supplier') || canAccess('Stock') || canAccess('Reorder-Alerts')) && <li className="sidebar-section-label">Inventory</li>}
          {canAccess('Product-Supplier') && (
          <li className={`sidebar-item ${activeView === 'Product-Supplier' ? 'active' : ''}`}>
            <button onClick={() => handleNavigate('Product-Supplier')}>
              <Users className="sidebar-icon" />
              <span className="sidebar-label"> Management </span>
            </button>
          </li>
          )}
          {canAccess('Stock') && (
          <li className={`sidebar-item ${activeView === 'Stock' ? 'active' : ''}`}>
            <button onClick={() => handleNavigate('Stock')}>
              <Boxes className="sidebar-icon" />
              <span className="sidebar-label">Stock Control</span>
            </button>
          </li>
          )}
          {canAccess('Reorder-Alerts') && (
          <li className={`sidebar-item ${activeView === 'Reorder-Alerts' ? 'active' : ''}`}>
            <button onClick={() => handleNavigate('Reorder-Alerts')} title={reorderAlertCount ? `${reorderAlertCount} items need reorder` : 'Reorder List'}>
              <BellRing className="sidebar-icon" />
              <span className="sidebar-label">Reorder List</span>
              {reorderAlertCount > 0 && (
                <span className="sidebar-count-badge" aria-label={`${reorderAlertCount} items need reorder`}>
                  {reorderAlertCount > 99 ? '99+' : reorderAlertCount}
                </span>
              )}
            </button>
          </li>
          )}
          {(canAccess('Forecasting') || canAccess('Stock-Policy')) && <li className="sidebar-section-label">Planning</li>}
          {canAccess('Forecasting') && (
          <li className={`sidebar-item ${activeView === 'Forecasting' ? 'active' : ''}`}>
            <button onClick={() => handleNavigate('Forecasting')}>
              <TrendingUp className="sidebar-icon" />
              <span className="sidebar-label">Forecasting</span>
            </button>
          </li>
          )}
          {/* Stock Policy (2026-12-04, team): the Safety Stock Policy moved out of Settings. Super Admin only. */}
          {canAccess('Stock-Policy') && (
          <li className={`sidebar-item ${activeView === 'Stock-Policy' ? 'active' : ''}`}>
            <button onClick={() => handleNavigate('Stock-Policy')} title="Stock Policy: safety stock, lead time, status points and maximum">
              <ShieldCheck className="sidebar-icon" />
              <span className="sidebar-label">Stock Policy</span>
            </button>
          </li>
          )}
          {/* Economic Order Quantity Calculator: now a tab inside Forecasting. */}
          {canAccess('Reports') && <li className="sidebar-section-label">Analytics</li>}
          {canAccess('Reports') && (
          <li className={`sidebar-item ${activeView === 'Reports' ? 'active' : ''}`}>
            <button onClick={() => handleNavigate('Reports')}>
              <BarChart3 className="sidebar-icon" />
              <span className="sidebar-label">Reports</span>
            </button>
          </li>
          )}
        </ul>


 {/* ===== FOOTER ===== */}
        <div className="sidebar-footer-item">
            <div className = "sub-sidebar-footer-item">
              {/* Phone menu only (2026-11-16): a "System" heading above Staff. */}
              <span className="sidebar-section-label sidebar-section-system" aria-hidden="true">System</span>

              {canAccess('Staffs') && (
              <div className={`siderbar-item ${activeView === 'Staffs' ? 'active' : ''}`}>
                <button onClick={() => handleNavigate('Staffs')} title={accountRequestCount ? `${accountRequestCount} account request${accountRequestCount === 1 ? '' : 's'} waiting` : 'Staff-list'}>
                  <UsersRound className="sidebar-icon"/>
                  <span className="sidebar-label">Staff</span>
                  {accountRequestCount > 0 && (
                    <span className="sidebar-count-badge" aria-label={`${accountRequestCount} account request${accountRequestCount === 1 ? '' : 's'} waiting`}>
                      {accountRequestCount > 99 ? '99+' : accountRequestCount}
                    </span>
                  )}
                </button>
              </div>
              )}
              {canAccess('Trash-Archive') && (
              <div className={`siderbar-item ${activeView === 'Trash-Archive' ? 'active' : ''}`}>
                <button onClick={() => handleNavigate('Trash-Archive')} title={isSuperAdminRole ? 'Trash Bin and Archive' : 'Trash Bin'}>
                  <Trash2 className="sidebar-icon"/>
                  {/* 2026-12-03 (panel): Archive is Super Admin only, so an Admin sees "Trash Bin". */}
                  <span className="sidebar-label">{isSuperAdminRole ? 'Trash & Archive' : 'Trash Bin'}</span>
                </button>
              </div>
              )}
              <div className={`siderbar-item ${activeView === 'Profile' ? 'active' : ''}`}>
                <button onClick={() => handleNavigate('Profile')} title="User Profile">
                  <User className="sidebar-icon"/>
                  <span className="sidebar-label">Profile</span>
                </button>
              </div>
              <div className={`siderbar-item ${activeView === 'Setting' ? 'active' : ''}`}>
                <button onClick={() => handleNavigate('Setting')}>
                  <SettingsIcon className="sidebar-icon"/>
                  <span className="sidebar-label">Setting</span>
                </button>
              </div>
            </div>

            <div className = "sub-sidebar-footer-item-logout">
              {/* Signed-in person (open sidebar only); opens Profile. */}
              <button type="button" className="sidebar-user" onClick={() => handleNavigate('Profile')} title="Open your profile">
                <span className={`sidebar-user-avatar${avatarUrl ? ' has-photo' : ''}`} aria-hidden="true">
                  {avatarUrl ? <img src={avatarUrl} alt="" /> : String(user?.name || '?').trim().split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || '?'}
                </span>
                <span className="sidebar-user-text">
                  <strong>{user?.name || 'Account'}</strong>
                  <small>{roleLabel}</small>
                </span>
              </button>
              <div id="log-out" className="sidebar-item">
                <button onClick={() => setIsLogoutConfirmOpen(true)} aria-label="Logout" title="Logout">
                  <LogOut className="sidebar-icon" />
                  <span className="sidebar-label">Logout</span>
                </button>
              </div>
            </div>
        </div>
      </aside>




{/* ===== MAIN WRAPPER ===== */}
        <div className="main-wrapper">
          <header className="top-navbar">
            <div className="top-navbar-left-side">
              {/* ===== MENU BUTTON ===== */}
              <button
                className="navbar-menu-toggle"
                aria-label="Open menu"
                aria-expanded={isSidebarOpen}
                onClick={() => setIsSidebarOpen((open) => !open)}
              >
                <Menu size={18} />
              </button>

              {/* ===== BACK / FORWARD (2026-12-03 panel; 2026-12-05 redesign) =====
                  ‹ goes back to the tab the user came from (or the Dashboard);
                  › goes forward again after Back. On the Dashboard, ‹ works only
                  when there is an earlier tab. */}
              <BackButton
                onBack={goBack}
                targetName={VIEW_NAMES[backView] || 'Dashboard'}
                canBack={activeView !== 'Dashboard' || Boolean(backView)}
                onForward={goForward}
                forwardName={forwardView ? VIEW_NAMES[forwardView] || forwardView : null}
              />

              <div className="page-title-row">
                {/* key = the tab, so the title plays its reveal on every tab change (2026-12-08). */}
                <p key={activeView} className="page-title-reveal">
                  {activeView === 'Dashboard' && 'Dashboard Overview'}
                  {activeView === 'Product-Supplier' && 'Product & Supplier'}
                  {activeView === 'Stock' && 'Stock Control'}
                  {activeView === 'Reorder-Alerts' && 'Reorder List'}
                  {activeView === 'Auto-Calculator' && 'Economic Order Quantity Calculator'}
                  {activeView === 'Forecasting' && 'Sales Forecasting'}
                  {activeView === 'Stock-Policy' && 'Stock Policy'}
                  {activeView === 'Reports' && 'Reports & Analytics'}

                  {activeView === 'Staffs' && 'Staffs'}
                  {activeView === 'Trash-Archive' && (isSuperAdminRole ? 'Trash Bin & Archive' : 'Trash Bin')}
                  {activeView === 'Setting' && 'Settings'}
                  {activeView === 'Profile' && 'User Profile'}
                </p>

                <p className= "sub-title">
                  {activeView === 'Dashboard' && 'Detailed Information about your store'}
                  {activeView === 'Product-Supplier' && 'Item specifications and supplier information'}
                  {activeView === 'Stock' && 'Product details and assigned supplier tracking'}
                  {activeView === 'Reorder-Alerts' && 'Products that have reached their reorder point'}
                  {activeView === 'Auto-Calculator' && 'Optimize product order sizes and minimize supplier carrying costs'}
                  {activeView === 'Forecasting' && 'Analyze historical trends to project future inventory demand'}
                  {activeView === 'Stock-Policy' && 'Safety stock, lead time, status points and maximum level for every product'}
                  {activeView === 'Reports' && 'Review inventory performance, optimization metrics, and forecasting trends'}

                  {activeView === 'Staffs' && 'Manage staffs'}
                  {activeView === 'Trash-Archive' && (isSuperAdminRole ? 'Restore, archive, or permanently delete records' : 'Restore deleted records')}
                  {activeView === 'Setting' && 'Manage your workspace preferences'}
                  {activeView === 'Profile' && 'View and manage your accounts details'}
                </p>
              </div>
            </div>

            {/* ===== NOTIFICATION BUTTON ===== */}
            <div className = "top-navbar-right-side">
              {/* ===== PAGE HEADER BUTTONS (2026-12-04) =====
                  Empty spot a page can fill with its own header buttons, beside
                  the title (Reports & Analytics: period chip + Export report). */}
              <div id="page-header-actions" className="page-header-actions" />
              {TOUR_STEPS[activeView] && (
                <button
                  type="button"
                  className="help-tour-btn"
                  onClick={() => { setIsNotifOpen(false); setTourView(activeView); }}
                  aria-haspopup="dialog"
                  title="A short guided tour of this page"
                >
                  <HelpCircle size={14} aria-hidden="true" />
                  <span>Need help</span>
                </button>
              )}
              {tourView && <PageTour view={tourView} onClose={() => setTourView(null)} />}
              {isSuperAdminRole && maintenanceOn && (
                <button
                  type="button"
                  className="maintenance-pill"
                  title="Only you can use the system right now. Open Settings to turn it off."
                  onClick={() => handleNavigate('Setting')}
                >
                  <Wrench size={13} aria-hidden="true" />
                  <span>Maintenance mode is ON</span>
                </button>
              )}
              {/* ===== NIGHT / LIGHT TOGGLE (2026-12-08, team video) =====
                  Moon = go dark, Sun = go light. The new theme grows in a circle
                  from this button. It remembers the last light and dark theme
                  picked in Settings (first time: Soft White / Dark). */}
              {onThemeChange && (() => {
                const isLight = LIGHT_THEME_VALUES.includes(theme);
                const toggleNightLight = () => {
                  let next = isLight ? 'noir' : 'soft-white';
                  try {
                    window.localStorage.setItem(isLight ? 'ggg-last-light-theme' : 'ggg-last-dark-theme', theme);
                    const saved = window.localStorage.getItem(isLight ? 'ggg-last-dark-theme' : 'ggg-last-light-theme');
                    if (saved && LIGHT_THEME_VALUES.includes(saved) !== isLight) next = saved;
                  } catch { /* storage blocked: use the defaults */ }
                  revealTheme(() => {
                    document.documentElement.setAttribute('data-theme', next);
                    onThemeChange(next);
                  });
                };
                return (
                  <button
                    type="button"
                    className="navbar-bell-icon navbar-theme-toggle"
                    onClick={toggleNightLight}
                    aria-label={isLight ? 'Switch to night mode' : 'Switch to light mode'}
                    title={isLight ? 'Night mode' : 'Light mode'}
                  >
                    <span key={isLight ? 'moon' : 'sun'} className="navbar-theme-icon">
                      {isLight ? <Moon size={16} /> : <Sun size={16} />}
                    </span>
                  </button>
                );
              })()}
              {can('notifications.view') && (
              <div className="notif-wrapper" ref={notifRef}>
                <button
                  className="navbar-bell-icon"
                  aria-label="Notifications"
                  aria-expanded={isNotifOpen}
                  onClick={() => setIsNotifOpen((open) => !open)}
                >
                  <Bell size={16} />
                  {bellCount > 0 && (
                    <span className="notif-bell-badge">{bellCount > 9 ? '9+' : bellCount}</span>
                  )}
                </button>

                {isNotifOpen && (
                  <div className="notif-box" role="menu">
                    <div className="notif-box-header">
                      <div className="notif-box-title">
                        <span>Notifications</span>
                        {unreadCount > 0 && <span className="notif-box-count">{unreadCount} new</span>}
                      </div>
                      {notifications.length > 0 && (
                        <button
                          className="notif-box-action"
                          type="button"
                          onClick={markAllRead}
                          disabled={unreadCount === 0}
                        >
                          <Check size={12} /> Mark all read
                        </button>
                      )}
                    </div>

                    {notifications.length > 0 && (() => {
                      const counts = notifications.reduce((total, n) => {
                        const key = n.kind === 'request' || n.kind === 'account' ? n.kind : n.level === 'low' ? 'low' : 'out';
                        total[key] = (total[key] || 0) + 1;
                        return total;
                      }, {});
                      return (
                        <div className="notif-summary" aria-label="Summary">
                          {counts.out > 0 && <span className="notif-chip is-out"><i />{counts.out} Out / critical</span>}
                          {counts.low > 0 && <span className="notif-chip is-low"><i />{counts.low} Low</span>}
                          {counts.request > 0 && <span className="notif-chip is-request"><i />{counts.request} Request{counts.request === 1 ? '' : 's'}</span>}
                          {counts.account > 0 && <span className="notif-chip is-request"><i />{counts.account} Account request{counts.account === 1 ? '' : 's'}</span>}
                        </div>
                      );
                    })()}

                    <div className="notif-box-list">
                      {notificationsLoading ? (
                        <div className="notif-empty" role="status">Loading notifications…</div>
                      ) : notificationError ? (
                        <div className="notif-empty" role="alert">{notificationError}</div>
                      ) : notifications.length === 0 ? (
                        <div className="notif-empty">
                          <span className="notif-empty-icon"><BellOff size={20} /></span>
                          <strong>You’re all caught up</strong>
                          <span>Stock alerts and restock requests show here.</span>
                        </div>
                      ) : (
                        notifications.map((notif) => {
                          const { Icon, cls } = NOTIF_ICONS[notif.type] || NOTIF_ICONS.info;
                          if (notif.kind === 'stock' || notif.kind === 'request') {
                            const isRequest = notif.kind === 'request';
                            const level = isRequest ? 'request' : notif.level;
                            const fill = !isRequest && notif.reorderPoint > 0
                              ? Math.min(100, (notif.stock / notif.reorderPoint) * 100)
                              : 0;
                            return (
                              <button
                                key={notif.id}
                                type="button"
                                className={`notif-item notif-row is-${level} ${notif.read ? '' : 'is-unread'}`}
                                onClick={() => openNotification(notif)}
                                title={notif.meta}
                              >
                                <span className={`notif-item-icon ${isRequest ? 'notif-ic-request' : cls}`}>
                                  {isRequest ? <BellRing size={15} /> : <Icon size={15} />}
                                </span>
                                <span className="notif-item-body">
                                  <span className="notif-row-top">
                                    <span className="notif-row-name">{notif.product}</span>
                                    <span className={`notif-pill is-${level}`}>
                                      {isRequest ? 'Request' : { out: 'Out of stock', critical: 'Critical', low: 'Low' }[level]}
                                    </span>
                                  </span>
                                  {isRequest ? (
                                    <span className="notif-row-sub">
                                      {notif.requestedBy}{notif.note ? ` · “${notif.note}”` : ''} · {notif.stock} on hand
                                    </span>
                                  ) : (
                                    <span className="notif-stock" aria-label={`${notif.stock} on hand, reorder point ${notif.reorderPoint}`}>
                                      <span className="notif-stock-track"><span className="notif-stock-fill" style={{ width: `${fill}%` }} /></span>
                                      <span className="notif-stock-text"><strong>{notif.stock}</strong> / {notif.reorderPoint}</span>
                                    </span>
                                  )}
                                  {isRequest && <span className="notif-item-time">{notif.time}</span>}
                                </span>
                                {!notif.read && <span className="notif-item-dot" aria-hidden="true" />}
                              </button>
                            );
                          }
                          return (
                            <button
                              key={notif.id}
                              type="button"
                              className={`notif-item ${notif.read ? '' : 'is-unread'}`}
                              onClick={() => openNotification(notif)}
                            >
                              <span className={`notif-item-icon ${cls}`}><Icon size={15} /></span>
                              <span className="notif-item-body">
                                <span className="notif-item-title">{notif.title}</span>
                                <span className="notif-item-meta">{notif.meta}</span>
                                <span className="notif-item-time">{notif.time}</span>
                              </span>
                              {!notif.read && <span className="notif-item-dot" aria-hidden="true" />}
                            </button>
                          );
                        })
                      )}
                    </div>

                    {notifications.length > 0 && (
                      <div className="notif-box-footer">
                        <button className="notif-box-clear" type="button" onClick={clearNotifications}>
                          Clear all
                        </button>
                        <button
                          className="notif-box-open"
                          type="button"
                          onClick={() => { setIsNotifOpen(false); handleNavigate('Reorder-Alerts'); }}
                        >
                          Open Reorder List →
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
              )}
            </div>
          </header>
            <main
              ref={mainContentRef}
              className={`main-content-window ${activeView === 'Auto-Calculator' ? 'no-fade' : ''}`}
            >
              {/* ===== CONTENT VIEWS (each also guarded by role) ===== */}
              {visitedViews.has('Dashboard') && canAccess('Dashboard') && (
                <div className="app-view-panel" hidden={activeView !== 'Dashboard'}>
                  <Dashboard
                    onNavigate={handleNavigate}
                    canOpen={canAccess}
                    fetchSummary={fetchDashboardSummary}
                    dataRevision={revisionFor('Dashboard')}
                    isSuperAdmin={role === 'super_admin'}
                    safetyStock={safetyStock}
                    isActive={activeView === 'Dashboard'}
                  />
                </div>
              )}
              {visitedViews.has('Product-Supplier') && canAccess('Product-Supplier') && (
                <div className="app-view-panel" hidden={activeView !== 'Product-Supplier'}>
                  <ProductSupplier
                    handoff={handoff}
                    dataRevision={revisionFor('Product-Supplier')}
                    onCatalogChange={() => setPolicyRefreshKey((key) => key + 1)}
                    canAddProduct={can('products.create')}
                    canEditProduct={can('products.edit')}
                    canDeleteProduct={can('products.delete')}
                    canExportProducts={can('products.export')}
                    canViewSuppliers={can('suppliers.view')}
                    canManageSuppliers={can('suppliers.manage')}
                    canMarkReplaced={isSuperAdminRole}
                    canImportProducts={isSuperAdminRole}
                  />
                </div>
              )}
              {visitedViews.has('Stock') && canAccess('Stock') && (
                <div className="app-view-panel" hidden={activeView !== 'Stock'}>
                  <StockManagement
                    onNavigate={handleNavigate}
                    safetyStock={safetyStock}
                    handoff={handoff}
                    catalogRevision={policyRefreshKey}
                    onInventoryChanged={() => setPolicyRefreshKey((key) => key + 1)}
                    currentUserName={user?.name || ''}
                    canComputeEoq={canAccess('Auto-Calculator')}
                    canClearStock={can('stock.clear')}
                    canAddStock={can('stock.create')}
                    canEditStock={can('stock.edit')}
                    canDeleteStock={can('stock.delete')}
                    canExportStock={can('stock.export')}
                    canViewActivity={can('stock.history')}
                  />
                </div>
              )}
              {visitedViews.has('Reorder-Alerts') && canAccess('Reorder-Alerts') && (
                <div className="app-view-panel reorder-alerts-panel" hidden={activeView !== 'Reorder-Alerts'}>
                  <ReorderAlerts
                    onNavigate={handleNavigate}
                    handoff={activeView === 'Reorder-Alerts' ? handoff : null}
                    safetyStock={safetyStock}
                    catalogRevision={policyRefreshKey}
                    canComputeEoq={canAccess('Auto-Calculator')}
                    /* 2026-12-05: "Calculate Now" opens the calculator pop-up on this
                       page, so only the calculator box is needed (was + Forecasting). */
                    canOpenCalculator={canAccess('Auto-Calculator')}
                    canNotify={can('reorder.notify')}
                    canManageRequests={can('reorder.requests')}
                    canReceive={can('reorder.receive')}
                    onRequestsChanged={() => setRequestsVersion((version) => version + 1)}
                    onStockChanged={() => setPolicyRefreshKey((key) => key + 1)}
                  />
                </div>
              )}
              {visitedViews.has('Forecasting') && canAccess('Forecasting') && (
                <div className="app-view-panel" hidden={activeView !== 'Forecasting'}>
                  <SalesForecasting
                    onNavigate={handleNavigate}
                    onClearEoqHandoff={clearEoqHandoff}
                    catalogRevision={policyRefreshKey}
                    isActive={activeView === 'Forecasting'}
                    canExport={can('forecast.export')}
                    canEditPastSales={can('forecast.past_sales')}
                    canManageEvents={can('forecast.events')}
                    canChooseMethod={isSuperAdminRole || role === 'admin'}
                    canComputeEoq={canAccess('Auto-Calculator')}
                    handoff={activeView === 'Forecasting' ? handoff : null}
                    currentUser={user?.name || ''}
                    currentUserId={user?.id || ''}
                    safetyStock={safetyStock}
                    canSaveEoqCosts={can('calculator.save_costs')}
                    canViewEoqHistory={can('calculator.history')}
                    canExportEoq={can('calculator.export')}
                  />
                </div>
              )}
              {visitedViews.has('Staffs') && canAccess('Staffs') && (
                <div className="app-view-panel" hidden={activeView !== 'Staffs'}>
                  <Staffs handoff={handoff} isSuperAdmin={user?.isSuperAdmin === true} canManageStaff={role === 'admin' && can('staff.manage')} canReviewRequests={role === 'admin' && can('staff.requests')} onSessionRevoked={onSessionRevoked} />
                </div>
              )}
              {visitedViews.has('Reports') && canAccess('Reports') && (
                <div className="app-view-panel" hidden={activeView !== 'Reports'}>
                  <ReportAnalytics
                    safetyStock={safetyStock}
                    refreshKey={`${policyRefreshKey}-${revisionFor('Reports')}`}
                    isActive={activeView === 'Reports'}
                    canTab={(key) => can(`reports.tab.${key}`)}
                    canExport={can('reports.export')}
                    handoff={activeView === 'Reports' ? handoff : null}
                  />
                </div>
              )}
              {visitedViews.has('Trash-Archive') && canAccess('Trash-Archive') && (
                <div className="app-view-panel" hidden={activeView !== 'Trash-Archive'}>
                  <TrashBin
                    isActive={activeView === 'Trash-Archive'}
                    refreshKey={`${policyRefreshKey}-${revisionFor('Trash-Archive')}`}
                    onRestored={() => setPolicyRefreshKey((key) => key + 1)}
                    restoreOnly={!isSuperAdminRole}
                  />
                </div>
              )}
              {visitedViews.has('Setting') && canAccess('Setting') && (
                <div className="app-view-panel" hidden={activeView !== 'Setting'}>
                  <Settings
                    theme={theme}
                    onThemeChange={onThemeChange}
                    role={roleLabel}
                    safetyStock={safetyStock}
                    onUpdateSafetyStock={saveSafetyStock}
                    policyLoading={policyLoading}
                    policyError={policyError}
                    canChangeCurrency={can('settings.currency')}
                    isSuperAdmin={isSuperAdminRole}
                  />
                </div>
              )}
              {/* ===== STOCK POLICY (2026-12-04, team: own tab, Super Admin) =====
                  The same Safety Stock Policy as before, full width. */}
              {visitedViews.has('Stock-Policy') && canAccess('Stock-Policy') && (
                <div className="app-view-panel" hidden={activeView !== 'Stock-Policy'}>
                  <Settings
                    mode="policy"
                    theme={theme}
                    onThemeChange={onThemeChange}
                    role={roleLabel}
                    safetyStock={safetyStock}
                    onUpdateSafetyStock={saveSafetyStock}
                    policyLoading={policyLoading}
                    policyError={policyError}
                    canChangeCurrency={can('settings.currency')}
                    isSuperAdmin={isSuperAdminRole}
                  />
                </div>
              )}
              {visitedViews.has('Profile') && canAccess('Profile') && (
                <div className="app-view-panel" hidden={activeView !== 'Profile'}>
                  <Profile />
                </div>
              )}
            </main>
        </div>
      </div>
      {calculatorPopup && canAccess('Auto-Calculator') && (
        <CalculatorModal
          key={calculatorPopup.key}
          request={calculatorPopup.request}
          onClose={() => setCalculatorPopup(null)}
          currentUser={user?.name || ''}
          currentUserId={user?.id || ''}
          safetyStock={safetyStock}
          catalogRevision={policyRefreshKey}
          allowSaveCosts={can('calculator.save_costs')}
          canViewHistory={can('calculator.history')}
          canExport={can('calculator.export')}
        />
      )}

      {isLogoModalOpen && isSuperAdminUser && createPortal(
        <div className="logout-confirm-overlay" onClick={closeLogoModal}>
          <section
            className="logout-confirm-modal logo-picker-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="logo-picker-title"
            onClick={(event) => event.stopPropagation()}
          >
            <span className={`logo-picker-preview${logoDraft ? ' is-checker' : ''}`} aria-hidden="true">
              {logoDraft
                ? <img src={logoRemoveBg && logoCleaned ? logoCleaned.url : logoDraft.url} alt="" />
                : logoUrl ? <img src={logoUrl} alt="" /> : <CircleUserRound size={40} />}
            </span>
            <h2 id="logo-picker-title">{logoDraft ? 'Preview your logo' : 'System logo'}</h2>
            {logoDraft ? (
              <>
                <p className="hint-text">The checkered squares show the see-through parts. If the logo sits on one plain colour (like white), turn on the switch to remove it.</p>
                <label className="logo-bg-switch">
                  <input type="checkbox" checked={logoRemoveBg} onChange={(event) => setLogoRemoveBg(event.target.checked)} disabled={logoBusy} />
                  <span>Remove plain background</span>
                </label>
                {logoRemoveBg && (
                  <label className="logo-bg-strength">
                    <span>Strength</span>
                    <input
                      type="range"
                      min="10"
                      max="120"
                      step="5"
                      value={logoBgStrength}
                      onChange={(event) => setLogoBgStrength(Number(event.target.value))}
                      disabled={logoBusy}
                      aria-label="How much of the background colour to remove"
                    />
                  </label>
                )}
                {logoRemoveBg && (
                  <p className="logo-bg-note" role="status">
                    {logoCleaning
                      ? 'Removing the background…'
                      : logoCleaned?.alreadyClear
                        ? 'This picture already has a see-through background.'
                        : logoCleaned
                          ? `${Math.round(logoCleaned.removed * 100)}% of the picture is now see-through. Move Strength if too much or too little was removed.`
                          : ''}
                  </p>
                )}
              </>
            ) : (
              <p>The system’s logo at the top of the sidebar, shown to every account. JPG, PNG, WEBP or GIF, up to 10 MB.</p>
            )}
            <PageToast message={logoError} type="error" onShown={() => setLogoError('')} />
            <input
              ref={logoFileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              onChange={pickLogo}
              hidden
            />
            {logoDraft ? (
              <div className="logout-confirm-actions">
                <button type="button" className="logout-confirm-cancel" onClick={clearLogoDraft} disabled={logoBusy}>
                  Back
                </button>
                <button type="button" className="logout-confirm-cancel" onClick={() => logoFileRef.current?.click()} disabled={logoBusy}>
                  Other picture
                </button>
                <button
                  type="button"
                  className="logout-confirm-submit logo-picker-choose"
                  onClick={uploadLogo}
                  disabled={logoBusy || (logoRemoveBg && logoCleaning)}
                >
                  {logoBusy ? 'Saving…' : 'Save logo'}
                </button>
              </div>
            ) : (
            <div className="logout-confirm-actions">
              {logoUrl && (
                <button type="button" className="logout-confirm-cancel" onClick={removeLogo} disabled={logoBusy}>
                  <Trash2 size={13} /> Remove
                </button>
              )}
              <button type="button" className="logout-confirm-cancel" onClick={closeLogoModal} disabled={logoBusy}>
                Cancel
              </button>
              <button
                type="button"
                className="logout-confirm-submit logo-picker-choose"
                onClick={() => logoFileRef.current?.click()}
                disabled={logoBusy}
              >
                {logoBusy ? 'Saving…' : logoUrl ? 'Change logo' : 'Choose logo'}
              </button>
            </div>
            )}
          </section>
        </div>,
        document.body
      )}

      {isLogoutConfirmOpen && createPortal(
        <div
          className="logout-confirm-overlay"
          onClick={() => {
            if (!logoutProcessingRef.current) setIsLogoutConfirmOpen(false);
          }}
        >
          <section
            className="logout-confirm-modal"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="logout-confirm-title"
            aria-describedby="logout-confirm-description"
            onClick={(event) => event.stopPropagation()}
          >
            <span className="logout-confirm-icon" aria-hidden="true"><LogOut size={20} /></span>
            <h2 id="logout-confirm-title">Are you sure you want to log out?</h2>
            <p id="logout-confirm-description">You will need to log in again to access your account.</p>
            <div className="logout-confirm-actions">
              <button
                ref={logoutCancelRef}
                type="button"
                className="logout-confirm-cancel"
                onClick={() => setIsLogoutConfirmOpen(false)}
                disabled={isLoggingOut}
              >
                Cancel
              </button>
              <button
                type="button"
                className="logout-confirm-submit"
                onClick={handleLogout}
                disabled={isLoggingOut}
              >
                {isLoggingOut ? 'Logging Out…' : 'Yes, Log Out'}
              </button>
            </div>
          </section>
        </div>,
        document.body
      )}
    </div>
  );
}

export default LandingPage;
