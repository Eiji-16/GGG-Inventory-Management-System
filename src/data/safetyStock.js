/* Safety Stock Policy */
/* Owned by the Super Admin. Editable only from Settings → Advanced. */

/* Defaults for products without an explicitly saved safety-stock policy. */
export const DEFAULT_SAFETY_STOCK = 3;
export const DEFAULT_LOW_POINT = 10;
export const DEFAULT_CRITICAL_POINT = 5;

/* Empty until the saved per-product policies load from the server. (The old
   sample entries from a demo store were removed.) */
export const SAFETY_STOCK_DEFAULTS = {};

export const policyFor = (row, policy = SAFETY_STOCK_DEFAULTS) => (
  policy?.[row?.productId] || policy?.[row?.productName] || {}
);

/* Safety Point */
export const safetyPointFor = (row, policy = SAFETY_STOCK_DEFAULTS) => {
  // Phase 8 (2026-12-04): the server's safety stock (Typed, Calculated or Days) when loaded.
  const fromServer = policyFor(row, policy).serverSafetyStock;
  if (fromServer !== null && fromServer !== undefined && fromServer !== '' && Number.isFinite(Number(fromServer))) {
    return Number(fromServer);
  }
  const configuredValue = policyFor(row, policy).safetyStock;
  if (configuredValue !== null && configuredValue !== undefined && configuredValue !== '') {
    const configuredSafetyStock = Number(configuredValue);
    if (Number.isFinite(configuredSafetyStock)) return configuredSafetyStock;
  }
  const productSafetyStock = Number(row?.safetyStock);
  return Number.isFinite(productSafetyStock) ? productSafetyStock : DEFAULT_SAFETY_STOCK;
};

/* ===== ONE PLACE FOR COMPUTATIONS (2026-12-04, Phase 5 — IT experts) =====
   The server (ReorderPointService) works out every product's reorder point and
   its Low / Critical levels and sends them with /api/safety-stock (reloaded
   after every stock change). When they are here the screen shows them as they
   are. The formulas below are only a fallback for the moment before that list
   loads (or a brand-new product not in it yet) — same rules as the server. */
const serverNumber = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

export const reorderPointFor = (row, policy = SAFETY_STOCK_DEFAULTS) => {
  const fromServer = serverNumber(policyFor(row, policy).serverReorderPoint);
  if (fromServer !== null) return fromServer;
  const safetyStock = safetyPointFor(row, policy);
  const configured = policyFor(row, policy);
  // Annual demand = real sales (last 12 months), never a typed policy value.
  const annualDemandValue = row?.annualDemand !== null && row?.annualDemand !== undefined
    ? row.annualDemand
    : row?.demandFromHistory;
  const annualDemand = Number(annualDemandValue);
  const configuredLeadTime = configured.leadTimeDays;
  const leadTimeValue = configuredLeadTime !== '' && configuredLeadTime !== null && configuredLeadTime !== undefined
    ? configuredLeadTime
    : row?.leadTimeDays;
  const leadTimeDays = Number(leadTimeValue);

  if (
    !Number.isFinite(annualDemand) || annualDemand <= 0 ||
    leadTimeValue === '' || leadTimeValue === null || leadTimeValue === undefined ||
    !Number.isFinite(leadTimeDays) || leadTimeDays < 0
  ) {
    return safetyStock;
  }

  return Math.ceil(safetyStock + (annualDemand / 365) * leadTimeDays);
};

/* Annual demand from the policy was removed (demand comes from real sales).
   Kept so older callers still work; always empty now. */
export const annualDemandFor = () => '';

/* Stock Status */
export const stockStatusFor = (row, policy = SAFETY_STOCK_DEFAULTS) => {
  const remaining = Number(row?.remainingStock);
  if (!Number.isFinite(remaining)) return null;
  // Same rule as the server (ReorderPointService::statusFor).
  const { low, critical } = statusPointsFor(row, policy);
  if (remaining <= 0) return 'outofstock';
  if (remaining <= critical) return 'critical';
  if (remaining <= low) return 'low';
  return 'healthy';
};

/* Where a product turns Low and Critical (Settings → Advanced Options):
   auto   → Low at the reorder point, Critical at safety stock
   manual → the owner's own Low / Critical points */
export const statusPointsFor = (row, policy = SAFETY_STOCK_DEFAULTS) => {
  const configured = policyFor(row, policy);
  const serverLow = serverNumber(configured.serverLowPoint);
  const serverCritical = serverNumber(configured.serverCriticalPoint);
  if (serverLow !== null && serverCritical !== null) {
    return { mode: configured.serverStatusMode || 'auto', low: serverLow, critical: serverCritical };
  }
  const low = Number(configured.lowPoint);
  const critical = Number(configured.criticalPoint);
  if (configured.statusMode === 'manual'
    && configured.lowPoint !== '' && configured.lowPoint != null && Number.isFinite(low)
    && configured.criticalPoint !== '' && configured.criticalPoint != null && Number.isFinite(critical)) {
    return { mode: 'manual', low, critical };
  }
  if (configured.statusMode == null && configured.lowPoint == null && configured.criticalPoint == null) {
    return { mode: 'manual', low: DEFAULT_LOW_POINT, critical: DEFAULT_CRITICAL_POINT };
  }
  return { mode: 'auto', low: reorderPointFor(row, policy), critical: safetyPointFor(row, policy) };
};

/* Does this sale leave the product at or below its safety stock (the units
   kept in reserve)? Used for the "proceed with this sale?" confirmation. */
export const safetyReachedFor = (row, before, after, policy = SAFETY_STOCK_DEFAULTS) => {
  if (!Number.isFinite(Number(before)) || !Number.isFinite(Number(after)) || Number(after) >= Number(before)) return null;
  const safety = safetyPointFor(row, policy);
  if (Number(after) > safety) return null;
  return { level: Number(after) <= 0 ? 'out' : 'critical', safety, after: Number(after), before: Number(before) };
};

/* Did this change take the product into Critical (or to zero)? Used by the
   safety-stock handler: warn before saving, banner after. Never blocks. */
export const safetyCrossingFor = (row, before, after, policy = SAFETY_STOCK_DEFAULTS) => {
  if (!Number.isFinite(Number(before)) || !Number.isFinite(Number(after)) || Number(after) >= Number(before)) return null;
  const safety = safetyPointFor(row, policy);
  if (Number(after) <= 0 && Number(before) > 0) return { level: 'out', safety, after: Number(after) };
  if (Number(after) <= safety && Number(before) > safety) return { level: 'critical', safety, after: Number(after) };
  return null;
};

export const STATUS_LABEL = { outofstock: 'Out of Stock', critical: 'Critical', low: 'Low', healthy: 'Healthy', overstock: 'Overstock' };

/* ===== OVERSTOCK (2026-12-04, panel revision 3.1) =====
   The server works out each product's maximum level (ReorderPointService:
   safety stock + daily sales × (lead time + days between purchases)) and
   sends maximumLevel / overstock with /api/products. The screen only
   compares. Overstock only replaces "Healthy" on screen; the status rules
   (Low / Critical / Out) and every count of reorder alerts stay the same. */
export const overstockAt = (product, stock) => {
  const maximum = Number(product?.maximumLevel);
  return product?.maximumLevel != null && Number.isFinite(maximum) && Number(stock) > maximum;
};
export const shownStatusFor = (status, product, stock) => {
  if (status !== 'healthy' || !product) return status;
  const over = stock === undefined ? Boolean(product.overstock) : overstockAt(product, stock);
  return over ? 'overstock' : status;
};
/* "Maximum 42 · forecast 29 a month · about 50 days of stock" — days of stock =
   stock on hand ÷ daily sales (next month's forecast ÷ days, else the 12-month
   average; 2026-12-08, Sir Lester). */
export const overstockTip = (product) => {
  if (!product || product.maximumLevel == null) return '';
  const forecast = product.forecastMonthly != null ? ` · forecast ${Number(product.forecastMonthly).toLocaleString()} a month` : '';
  const days = product.daysOfStock != null ? ` · about ${Math.round(product.daysOfStock).toLocaleString()} days of stock` : '';
  return `Maximum ${Number(product.maximumLevel).toLocaleString()}${product.maximumMode === 'manual' ? ' (typed)' : ''}${forecast}${days}`;
};
