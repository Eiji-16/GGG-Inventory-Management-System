import React, { useEffect, useMemo, useState } from 'react';
import { PageToast } from '../../utils/toast';
import { createPortal } from 'react-dom';
import { Info, Save, Settings, X } from 'lucide-react';
import apiFetch from '../../apiFetch';
import { buildTablePdf, downloadBlob } from '../../utils/simplePdf';
import exportReportWorkbook from '../../utils/exportReportWorkbook';
import ExportMenu from '../ExportMenu/ExportMenu';
import { buildForecastHandoff } from '../../utils/forecastHandoff';
import { useCurrency } from '../../CurrencyContext';
import { orderPresets, PRESET_LABELS } from '../../utils/orderPresets';
// Same digit limits + commas as the Economic Order Quantity calculator (2026-11-08).
import { CommaNumberInput } from '../AutoCalculator/autoCal';

/* Up to the supplier minimum, then up to whole packs (Phase 8). Empty = no change. */
const roundToPack = (qty, packSize, minimum) => {
  let value = Number(qty);
  if (Number(minimum) > 0) value = Math.max(value, Number(minimum));
  if (Number(packSize) > 1) value = Math.ceil(value / Number(packSize)) * Number(packSize);
  return value;
};

/* ===== RESTOCK REPORT (Reorder List; was "Bulk order") =====
   The system does not buy anything. This window works out how many units to
   restock for the ticked products and produces a report (PDF) to give
   to the person who does the buying outside the system.

   Each product shows two numbers:
     System suggested = Economic Order Quantity (below); when the costs are
                        missing, "Back above reorder point" instead.
     Owner's quantity = starts at the suggestion; the owner can type more or
                        fewer (e.g. suggested 3, owner wants 5).
   A product can be taken off the report with ×.

   The suggestion uses the SAME method as "Order Now" + the calculator, one
   product at a time:

     order quantity = √(2 × annual demand × ordering cost ÷ holding cost)

   Annual demand  = next month's base forecast × 12, each seasonal event
                    counted only for its own dates (server, 2026-12-04), or
                    the last 12 months of sales when there isn't enough
                    history to forecast.
   Ordering cost  = cost of placing one order       } from the product's saved
   Holding cost   = cost of keeping 1 unit for 1 yr } costs, or typed here.

   "Save Report" (one button) keeps each product's final quantity for the
   Received window, stores each row as a normal calculation (so it appears
   in Reports → Economic Order Quantity Calculator Summary). Export ▾ downloads
   the report as Excel or PDF. Nothing here changes
   stock or marks anything as ordered: stock changes only when the delivery
   arrives and a Stock In is recorded. */

const toNumber = (value) => (String(value ?? '').trim() === '' ? NaN : Number(value));
const positive = (value) => Number.isFinite(toNumber(value)) && toNumber(value) > 0;
export const orderQuantityFor = (row) => (
  positive(row.annualDemand) && positive(row.orderingCost) && positive(row.holdingCost)
    ? Math.sqrt((2 * toNumber(row.annualDemand) * toNumber(row.orderingCost)) / toNumber(row.holdingCost))
    : null
);

export default function BulkOrder({ items, onClose, onSaved }) {
  const { formatCurrency, currencySymbol } = useCurrency();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [sameCosts, setSameCosts] = useState({ orderingCost: '', holdingCost: '' });
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState({ type: '', text: '' });
  const [savedIds, setSavedIds] = useState(new Set());

  /* Load each product's demand (same as Order Now) and its last Stock In
     price (for the estimated cost) once, when the window opens. */
  useEffect(() => {
    let active = true;
    (async () => {
      const lastInPrice = new Map();
      try {
        const response = await fetch('/api/stock-movements', { headers: { Accept: 'application/json' }, cache: 'no-store' });
        const movements = response.ok ? await response.json() : [];
        // The list is newest first, so the first Stock In seen is the latest.
        (Array.isArray(movements) ? movements : []).forEach((movement) => {
          if (movement.type === 'Stock In' && movement.unitPrice != null && !lastInPrice.has(movement.productId)) {
            lastInPrice.set(movement.productId, Number(movement.unitPrice));
          }
        });
      } catch {
        /* the estimate is optional */
      }

      const loaded = await Promise.all(items.map(async (item) => {
        const { handoff } = await buildForecastHandoff(item.id, item.name);
        const history = Number(item.annualDemand || item.demandFromHistory) || 0;
        return {
          id: item.id,
          name: item.name,
          ownerQty: '',            // '' = same as the system suggestion
          supplierName: item.supplierName,
          stock: item.stock,
          reorderPoint: item.reorderPoint,
          forecast: handoff,                     // null = no forecast yet
          demandSource: handoff ? 'forecast' : (history > 0 ? 'history' : 'none'),
          annualDemand: handoff ? String(handoff.annualDemand) : (history > 0 ? String(history) : ''),
          orderingCost: item.orderingCost != null ? String(item.orderingCost) : '',
          holdingCost: item.holdingCost != null ? String(item.holdingCost) : '',
          unitPrice: lastInPrice.get(item.id) ?? null,
          // Pack size / supplier minimum from the product (Phase 8; null = none).
          packSize: item.packSize ?? null,
          // Phase 6 maximum level (server) for the PDF's "Order = Maximum − Balance".
          maximumLevel: item.maximumLevel ?? null,
          minOrderQty: item.minOrderQty ?? null,
          // Phase 7 incoming stock still on the way (a saved Restock Report).
          incoming: Number(item.incoming) || 0,
          // 2026-12-08 (Sir Lester, PDF "Obsolescence"): marked as being replaced → suggest 0.
          replacedBy: item.replacedBy ?? null,
        };
      }));
      if (active) {
        setRows(loaded);
        setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [items]);

  /* Close check (2026-11-08): closing asks "Yes / No" unless the report was
     just saved with nothing changed since. */
  const [reportSaved, setReportSaved] = useState(false);
  const [askClose, setAskClose] = useState(false);
  // "Bulk Edit Costs" (2026-12-05): the same-costs bar opens only when asked.
  const [showSameCosts, setShowSameCosts] = useState(false);
  const requestClose = () => {
    if (saving) return;
    if (reportSaved) { onClose(); return; }
    setAskClose(true);
  };

  const updateRow = (id, field, value) => {
    setReportSaved(false);
    setRows((prev) => prev.map((row) => (row.id === id ? { ...row, [field]: value } : row)));
    // The owner's quantity is not part of the saved calculation.
    if (field !== 'ownerQty') setSavedIds((prev) => { const next = new Set(prev); next.delete(id); return next; });
  };

  /* Take a product off this report (the Reorder List itself is not changed). */
  const removeRow = (id) => { setReportSaved(false); setRows((prev) => prev.filter((row) => row.id !== id)); };

  const applySameCosts = () => {
    setReportSaved(false);
    setRows((prev) => prev.map((row) => ({
      ...row,
      orderingCost: positive(sameCosts.orderingCost) ? sameCosts.orderingCost : row.orderingCost,
      holdingCost: positive(sameCosts.holdingCost) ? sameCosts.holdingCost : row.holdingCost,
    })));
    setSavedIds(new Set());
  };

  const computed = useMemo(() => rows.map((row) => {
    const exact = orderQuantityFor(row);
    const quantity = exact === null ? null : Math.round(exact);
    const monthly = row.forecast
      ? Number(row.forecast.adjustedForecast)
      : (positive(row.annualDemand) ? Number(row.annualDemand) / 12 : null);
    const presets = orderPresets({ eoq: quantity, stock: row.stock, reorderPoint: row.reorderPoint, monthlyDemand: monthly });
    // System suggested: Economic Order Quantity, else back above the reorder point.
    const suggestion = presets.find((option) => option.key === 'eoq') || presets.find((option) => option.key === 'reorder') || null;
    /* Pack size rounding (2026-12-04, Phase 8 — PDF "Case / MOQ"): up to the
       supplier minimum, then up to whole packs. Same rule as the server
       (ReorderPointService::roundToPack). */
    /* Being replaced by a newer model (2026-12-08, Sir Lester — client's PDF
       "Obsolescence"): the system suggests 0; the owner can still type a quantity. */
    const replaced = Boolean(row.replacedBy);
    const rawSuggested = replaced ? 0 : (suggestion ? suggestion.qty : null);
    const suggestedQty = rawSuggested === null ? null : (replaced ? 0 : roundToPack(rawSuggested, row.packSize, row.minOrderQty));
    const packNote = !replaced && rawSuggested !== null && suggestedQty !== rawSuggested
      ? `${rawSuggested.toLocaleString('en-PH')} rounded to ${suggestedQty.toLocaleString('en-PH')}${Number(row.packSize) > 1 ? ` (packs of ${row.packSize})` : ''}${Number(row.minOrderQty) > 0 ? ` · supplier minimum ${row.minOrderQty}` : ''}`
      : '';
    // Owner's quantity: typed, else the suggestion.
    const typed = String(row.ownerQty ?? '').trim();
    const ownerValid = typed === '' || (/^\d+$/.test(typed) && Number(typed) >= 1 && Number(typed) <= 9999);
    // A suggestion of 0 (being replaced) is not listed unless the owner types a quantity.
    const listQty = typed === '' ? (suggestedQty ? suggestedQty : null) : (ownerValid ? Number(typed) : null);
    /* PDF "Order = Maximum − Balance", Balance = on hand + incoming
       (2026-12-04, polish): rounded to packs / supplier minimum like the
       suggestion. Shown beside it, never used as the suggestion. */
    const balance = (Number(row.stock) || 0) + (Number(row.incoming) || 0);
    const rawUpToMax = row.maximumLevel != null ? Math.max(0, Number(row.maximumLevel) - balance) : null;
    const upToMax = rawUpToMax ? roundToPack(rawUpToMax, row.packSize, row.minOrderQty) : rawUpToMax;
    return {
      ...row,
      replaced,
      balance,
      upToMax,
      rawUpToMax,
      exact,
      quantity,
      presets,
      suggestion,
      suggestedQty,
      packNote,
      ownerValid,
      custom: typed !== '' && listQty !== suggestedQty,
      listQty,
      estimatedCost: listQty !== null && row.unitPrice != null ? listQty * row.unitPrice : null,
    };
  }), [rows]);

  // "ready" = has an Economic Order Quantity (these can be saved to Reports);
  // "listed" = has an owner's quantity (report and totals).
  const ready = computed.filter((row) => row.quantity !== null);
  const listed = computed.filter((row) => row.listQty !== null);
  // Products being replaced with no quantity typed are skipped on purpose, not "missing".
  const skipped = computed.filter((row) => row.replaced && row.listQty === null).length;
  const missing = computed.length - listed.length - skipped;
  const totalUnits = listed.reduce((sum, row) => sum + row.listQty, 0);
  const totalSuggested = listed.reduce((sum, row) => sum + (row.suggestedQty || 0), 0);
  const totalCost = listed.reduce((sum, row) => sum + (row.estimatedCost || 0), 0);
  const anyWithoutPrice = listed.some((row) => row.estimatedCost === null);

  /* Save each ready row exactly like the calculator does (POST /calculations),
     so it shows in Reports → Economic Order Quantity Calculator Summary.
     Returns the list of problems (empty = all saved). */
  const saveCalculations = async () => {
    const failed = [];
    const saved = new Set(savedIds);
    for (const row of ready) {
      if (saved.has(row.id)) continue;
      const useForecast = row.demandSource === 'forecast' && row.forecast
        && Number(row.annualDemand) === Number(row.forecast.annualDemand);
      try {
        const response = await apiFetch('/calculations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            formula: 'EOQ',
            unit: 'units',
            productId: row.id,
            demandSource: useForecast ? 'forecast' : 'historical',
            inputs: {
              annualDemand: Number(row.annualDemand),
              orderingCost: Number(row.orderingCost),
              holdingCost: Number(row.holdingCost),
            },
            ...(useForecast ? {
              forecast: {
                productId: row.forecast.productId,
                periodType: row.forecast.periodType,
                forecastPeriod: row.forecast.forecastPeriod,
                baseForecast: row.forecast.baseForecast,
                seasonalEnabled: row.forecast.seasonalEnabled,
                seasonalEvent: row.forecast.seasonalEvent,
                adjustmentPct: row.forecast.adjustmentPct,
                adjustedForecast: row.forecast.adjustedForecast,
              },
            } : {}),
          }),
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok || body.saved !== true) {
          throw new Error((body.errors ? Object.values(body.errors).flat()[0] : body.message) || `Error ${response.status}`);
        }
        saved.add(row.id);
      } catch (error) {
        failed.push(`${row.name}: ${error.message}`);
      }
    }
    setSavedIds(saved);
    return failed;
  };

  /* ===== SAVE REPORT (one button, 2026-11-03) =====
     1. keeps each product's final quantity (owner's number) so the
        "Received" window can offer it later,
     2. saves the Economic Order Quantity results to Reports,
     (2026-12-05: no automatic PDF any more — Export ▾ downloads a file.) */
  const saveReport = async () => {
    if (!listed.length || saving) return;
    setSaving(true);
    setMessage({ type: '', text: '' });
    const problems = [];
    try {
      const response = await apiFetch('/api/restock-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: listed.map((row) => ({ productId: row.id, qty: row.listQty, suggested: row.suggestedQty })),
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error((body.errors ? Object.values(body.errors).flat()[0] : body.message) || `Error ${response.status}`);
      }
    } catch (error) {
      problems.push(`Quantities not kept for Received: ${error.message}`);
    }
    problems.push(...await saveCalculations());

    /* 2026-12-05 (team): Save Report no longer downloads the PDF by itself —
       use Export ▾ (Excel / PDF) beside it when a file is needed. */
    setSaving(false);
    setReportSaved(problems.length === 0);
    setMessage(problems.length
      ? { type: 'error', text: `Some parts were not saved — ${problems.join(' · ')}` }
      : { type: 'ok', text: `Report saved. The quantities are ready in “Received”, and ${ready.length} Economic Order Quantity result${ready.length === 1 ? ' is' : 's are'} in Reports.` });
    onSaved?.();
  };

  const sourceLabel = (row) => ({
    forecast: 'Forecast × 12',
    history: 'Last 12 months',
    none: 'No sales — type it',
  }[row.demandSource]);

  const preparedOn = () => new Date().toLocaleString('en-PH', { dateStyle: 'long', timeStyle: 'short' });

  /* The Restock Report as a PDF file (src/utils/simplePdf.js). */
  const buildReportPdf = () => buildTablePdf(restockReportContent());

  /* 2026-12-03 (panel: Excel and PDF everywhere): the same report as an
     Excel file — same summary, columns, totals and notes as the PDF. */
  const downloadReportExcel = async () => {
    const content = restockReportContent();
    await exportReportWorkbook({
      title: content.title,
      subtitle: content.subtitle,
      fileName: 'restock-report',
      summary: content.summary,
      sections: [{ title: 'Restock quantities', headers: content.headers, rows: [...content.rows, content.totals] }],
      scope: content.notes[0],
      note: content.notes[1],
    });
  };
  /* Export ▾ (without saving): download the report as it is now. */
  const exportReport = async (format) => {
    if (format === 'pdf') downloadBlob(buildReportPdf(), `restock-report-${new Date().toISOString().slice(0, 10)}.pdf`);
    else await downloadReportExcel();
  };

  /* What the Restock Report file holds (one place for the PDF and the Excel file). */
  const restockReportContent = () => ({
    title: 'Restock Report',
    subtitle: `Restock quantities for ${listed.length} product${listed.length === 1 ? '' : 's'} · prepared ${preparedOn()}`,
    summary: [
      { label: 'Date prepared', value: new Date().toLocaleDateString('en-PH', { dateStyle: 'long' }) },
      { label: 'Products', value: String(listed.length) },
      { label: 'System suggested (units)', value: totalSuggested.toLocaleString('en-PH') },
      { label: 'Owner\u2019s total (units)', value: totalUnits.toLocaleString('en-PH') },
      { label: 'Estimated total cost', value: formatCurrency(totalCost) },
    ],
    headers: ['Product', 'Supplier', 'Stock', 'Annual demand', 'Demand from', `Ordering cost (${currencySymbol})`, `Holding cost (${currencySymbol})`, 'System suggested', 'Owner\u2019s quantity', 'Estimated cost'],
    widths: [2.8, 1.8, 0.8, 1.1, 2, 1.3, 1.3, 1.2, 1.2, 1.4],
    align: ['left', 'left', 'right', 'right', 'left', 'right', 'right', 'right', 'right', 'right'],
    rows: listed.map((row) => [
      row.name,
      row.supplierName || '\u2014',
      String(row.stock),
      Number(row.annualDemand || 0).toLocaleString('en-PH'),
      sourceLabel(row),
      positive(row.orderingCost) ? formatCurrency(Number(row.orderingCost)) : '\u2014',
      positive(row.holdingCost) ? formatCurrency(Number(row.holdingCost)) : '\u2014',
      row.suggestedQty !== null ? row.suggestedQty.toLocaleString('en-PH') : '\u2014',
      row.listQty.toLocaleString('en-PH'),
      row.estimatedCost !== null ? formatCurrency(row.estimatedCost) : '\u2014',
    ]),
    totals: ['Total', '', '', '', '', '', '', totalSuggested.toLocaleString('en-PH'), totalUnits.toLocaleString('en-PH'), formatCurrency(totalCost)],
    notes: [
      `System suggested = ${PRESET_LABELS.eoq}, \u221a(2 \u00d7 annual demand \u00d7 ordering cost \u00f7 holding cost); without costs it is ${PRESET_LABELS.reorder.toLowerCase()} (reorder point + 1 \u2212 stock). Owner\u2019s quantity = the amount the owner decided.`,
      'Estimated cost uses each product\u2019s last Stock In price. The system does not place orders: give this report to the person responsible for buying. Stock only changes when the delivery is marked as Received.',
    ],
  });

  return createPortal(
    <div className="ra-modal-overlay" onClick={requestClose}>
      <div className="ra-modal ra-bulk-modal rb-modal" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="ra-bulk-title">
        {/* ===== LAYOUT (2026-12-05, team reference picture) =====
            Title + "Bulk Edit Costs" on top; one tidy row per product:
            Product · Inventory · Costs (Order / Hold) · Suggested · Order Qty ·
            Est. Cost; summary on the left and the total on the right. The
            extra notes (formula, up to maximum, packs) sit in the ⓘ tip. */}
        <div className="ra-bulk-head rb-head">
          <h3 id="ra-bulk-title">Restock Report — {computed.length} product{computed.length === 1 ? '' : 's'}</h3>
          <div className="rb-head-actions">
            <button
              type="button"
              className={`ra-order-btn rb-bulk-costs-btn${showSameCosts ? ' is-open' : ''}`}
              onClick={() => setShowSameCosts((open) => !open)}
              aria-expanded={showSameCosts}
              disabled={saving}
              title="Use the same ordering and holding costs for every product"
            >
              <Settings size={14} aria-hidden="true" /> Bulk Edit Costs
            </button>
            <button type="button" className="ra-bulk-close" onClick={requestClose} disabled={saving} aria-label="Close"><X size={16} /></button>
          </div>
        </div>

        {showSameCosts && (
        <div className="ra-bulk-same">
          <span>Use the same costs for all:</span>
          <label>
            Ordering cost ({currencySymbol})
            <CommaNumberInput maxWholeDigits={5} value={sameCosts.orderingCost}
              onChange={(e) => setSameCosts((prev) => ({ ...prev, orderingCost: e.target.value }))} placeholder="per order" />
          </label>
          <label>
            Holding cost ({currencySymbol})
            <CommaNumberInput maxWholeDigits={5} value={sameCosts.holdingCost}
              onChange={(e) => setSameCosts((prev) => ({ ...prev, holdingCost: e.target.value }))} placeholder="per unit / year" />
          </label>
          <button type="button" className="ra-order-btn" onClick={applySameCosts}
            disabled={!positive(sameCosts.orderingCost) && !positive(sameCosts.holdingCost)}>Apply to all</button>
        </div>
        )}

        <div className="ra-table-scroll ra-bulk-scroll rb-scroll">
          <table className="ra-table ra-bulk-table rb-table">
            <thead>
              <tr>
                <th className="ra-left">Product</th>
                <th>Inventory</th>
                <th>Costs (Order / Hold)</th>
                <th>Suggested</th>
                <th>Order Qty</th>
                <th>Est. Cost</th>
                <th><span className="ra-sr-only">Remove</span></th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={7} className="ra-empty">Getting each product’s forecast…</td></tr>
              ) : computed.length === 0 ? (
                <tr><td colSpan={7} className="ra-empty">Every product was removed. Close this window and tick products again.</td></tr>
              ) : computed.map((row) => {
                const tip = [
                  row.replaced ? `Being replaced by ${row.replacedBy.productName} — not suggested. Type a quantity only if you still want to buy some.` : null,
                  row.quantity !== null
                    ? `Economic Order Quantity: √(2 × ${row.annualDemand} × ${row.orderingCost} ÷ ${row.holdingCost}) = ${row.exact.toFixed(2)}`
                    : row.suggestion?.hint,
                  row.upToMax != null ? `Up to maximum: ${row.upToMax.toLocaleString('en-PH')} (maximum ${row.maximumLevel} − ${row.balance} ${row.incoming ? 'on hand + incoming' : 'on hand'})` : null,
                  row.packNote || null,
                  row.incoming > 0 ? `Already incoming: ${row.incoming.toLocaleString('en-PH')} — saving replaces that line.` : null,
                  savedIds.has(row.id) ? 'Saved to Reports.' : null,
                ].filter(Boolean).join('\n');
                return (
                <tr key={row.id} className={row.listQty === null && !row.replaced ? 'is-incomplete' : ''}>
                  <td data-label="Product" className="ra-left">
                    <span className="ra-product rb-product">
                      <strong title={row.name}>{row.name}</strong>
                      <small>{row.supplierName || 'No supplier'}</small>
                      {row.demandSource === 'forecast' ? (
                        <small className="rb-demand" title={`Annual demand · ${sourceLabel(row)}`}>{Number(row.annualDemand).toLocaleString('en-PH')} per year · {sourceLabel(row)}</small>
                      ) : (
                        <label className="rb-demand rb-demand-input">
                          <span>Per year</span>
                          <CommaNumberInput className="ra-bulk-input" maxWholeDigits={5} value={row.annualDemand}
                            onChange={(e) => updateRow(row.id, 'annualDemand', e.target.value)} aria-label={`Annual demand for ${row.name}`} />
                          <small>{sourceLabel(row)}</small>
                        </label>
                      )}
                    </span>
                  </td>
                  <td data-label="Inventory" className="ra-num">
                    <span className="rb-inventory" title={`Reorder point ${row.reorderPoint}`}>
                      <strong>{row.stock}</strong>
                      {row.incoming > 0 && <span className="rb-chip">+{row.incoming.toLocaleString('en-PH')} incoming</span>}
                    </span>
                  </td>
                  <td data-label="Costs">
                    <span className="rb-costs">
                      <label className="rb-float">
                        <span>Order</span>
                        <CommaNumberInput className="ra-bulk-input" maxWholeDigits={5} value={row.orderingCost} placeholder="Required"
                          onChange={(e) => updateRow(row.id, 'orderingCost', e.target.value)} aria-label={`Ordering cost for ${row.name}`} />
                      </label>
                      <label className="rb-float">
                        <span>Hold</span>
                        <CommaNumberInput className="ra-bulk-input" maxWholeDigits={5} value={row.holdingCost} placeholder="Required"
                          onChange={(e) => updateRow(row.id, 'holdingCost', e.target.value)} aria-label={`Holding cost for ${row.name}`} />
                      </label>
                    </span>
                  </td>
                  <td data-label="Suggested" className="ra-num">
                    {row.suggestedQty !== null ? (
                      <span className="rb-suggest">
                        <strong className="ra-bulk-qty">{row.suggestedQty.toLocaleString('en-PH')}</strong>
                        <span className="rb-info" title={tip} aria-label={tip} role="img"><Info size={13} aria-hidden="true" /></span>
                        {row.replaced
                          ? <small className="rb-sub">Being replaced</small>
                          : row.quantity === null && <small className="rb-sub">No costs yet</small>}
                      </span>
                    ) : <span className="ra-muted">Fill in the costs</span>}
                  </td>
                  <td data-label="Order Qty" className="ra-num">
                    <span className="rb-owner">
                      <CommaNumberInput
                        className={`ra-bulk-input ra-bulk-owner${row.ownerValid ? '' : ' is-invalid'}`}
                        maxWholeDigits={4}
                        allowDecimals={false}
                        value={row.ownerQty}
                        placeholder={row.suggestedQty !== null ? String(row.suggestedQty) : 'Type it'}
                        onChange={(e) => updateRow(row.id, 'ownerQty', e.target.value)}
                        aria-label={`Order quantity for ${row.name}`}
                      />
                      {!row.ownerValid ? <small className="rb-sub is-error">1 to 9,999</small> : row.custom ? <small className="rb-sub">Your own</small> : null}
                    </span>
                  </td>
                  <td data-label="Est. Cost" className="ra-num rb-cost">
                    {row.estimatedCost !== null ? formatCurrency(row.estimatedCost) : <span className="ra-muted">—</span>}
                  </td>
                  <td data-label="Remove">
                    <button type="button" className="ra-bulk-remove" onClick={() => removeRow(row.id)} disabled={saving} title="Take this product off the report" aria-label={`Remove ${row.name} from the report`}>
                      <X size={14} aria-hidden="true" />
                    </button>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {!loading && (
          <div className="ra-bulk-totals rb-footer">
            <span className="rb-summary">
              {listed.length}{listed.length !== computed.length ? ` of ${computed.length}` : ''} product{listed.length === 1 ? '' : 's'}
              {' · '}System suggested: {totalSuggested.toLocaleString('en-PH')} units
              {' · '}Owner’s total: {totalUnits.toLocaleString('en-PH')} units
              {missing > 0 && <span className="ra-muted"> · {missing} still need a quantity</span>}
              {skipped > 0 && <span className="ra-muted"> · {skipped} being replaced (not suggested)</span>}
            </span>
            <span className="rb-total" title={anyWithoutPrice ? 'Some items have no Stock In price yet' : 'Uses each product’s last Stock In price'}>
              Total Estimated Cost: <b>{formatCurrency(totalCost)}</b>{anyWithoutPrice ? ' *' : ''}
            </span>
          </div>
        )}

        <PageToast message={message.text} type={message.type === 'error' ? 'error' : 'success'} onShown={() => setMessage({ type: '', text: '' })} />

        <div className="ra-modal-actions ra-save-report">
          <button type="button" className="ra-order-btn" onClick={requestClose} disabled={saving}>Close</button>
          {/* 2026-12-03 (panel): download the report as Excel or PDF without saving. */}
          <ExportMenu
            className="ra-order-btn"
            disabled={!listed.length || loading || saving}
            title="Download this report as an Excel or PDF file (does not save it)"
            onExport={exportReport}
          />
          <button
            type="button"
            className="ra-order-btn is-urgent ra-save-report-btn"
            onClick={saveReport}
            disabled={!listed.length || loading || saving}
            title="Save Report: saves the result (quantities for Received + Economic Order Quantity results in Reports). Use Export for a file."
            aria-label="Save Report: saves the result"
          >
            <Save size={14} aria-hidden="true" />
            <span className="ra-save-report-text">{saving ? 'Saving…' : 'Save Report'}</span>
          </button>
        </div>
        <p className="ra-help">“Save Report” saves the result (use Export for an Excel or PDF file). Report only: this does not change stock or place any order. Buying happens outside the system; when the delivery arrives, press “Received” on the product and enter what actually arrived.</p>

        {askClose && (
          <div className="ra-close-confirm" role="alertdialog" aria-modal="true" aria-labelledby="ra-close-title" aria-describedby="ra-close-text">
            <div className="ra-close-card">
              <h4 id="ra-close-title">Close the Restock Report?</h4>
              <p id="ra-close-text">It is not saved yet. The quantities and costs you typed here will be lost.</p>
              <div className="ra-close-actions">
                <button type="button" className="ra-order-btn" onClick={() => setAskClose(false)} autoFocus>No, keep editing</button>
                <button type="button" className="ra-order-btn is-urgent" onClick={onClose}>Yes, close</button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
