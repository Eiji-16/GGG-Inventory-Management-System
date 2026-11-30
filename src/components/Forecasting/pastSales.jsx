import React, { useEffect, useMemo, useRef, useState } from 'react';
import { PageToast } from '../../utils/toast';
import apiFetch from '../../apiFetch';
import { readSalesFile, downloadTemplate, monthLabel } from '../../utils/pastSalesImport';
import CustomSelect from './CustomSelect';
import ProductSearchPicker from './ProductSearchPicker';


/* ==========================================================================
   PAST SALES
   Monthly or weekly sales from BEFORE a product's Stock Control records begin (e.g.
   from the owner's old Excel sheets). Used only as forecasting history —
   it never changes stock on hand. Two ways in:
     1. Import from Excel (many products at once, with a preview first)
     2. Enter manually (one product: 12-month grid, or the weeks of a month)
   Monthly entries feed the month/year forecasts; weekly entries feed the
   weekly forecast. A month with no monthly entry also uses its weeks, once
   every week of it is entered (border weeks split by days). A month can't be
   split into weeks, so monthly entries never feed the weekly forecast.
   ========================================================================== */

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MAX_IMPORT_ROWS = 60000;
const MAX_MANUAL_SALES_UNITS = 9999;

const formatUnits = (value) => Number(value).toLocaleString(undefined, { maximumFractionDigits: 11 });

async function requestJson(url, options = {}) {
  const response = await apiFetch(url, {
    ...options,
    headers: {
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const validationMessage = data.errors ? Object.values(data.errors).flat()[0] : null;
    throw new Error(validationMessage || data.message || `Request failed (${response.status}).`);
  }
  return data;
}

const loadXlsx = async () => (await import('xlsx-js-style')).default;
const currentMonthKey = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
};

/* ===== WEEK HELPERS (local dates, Monday-start weeks like the forecast) ===== */
const pad2 = (n) => String(n).padStart(2, '0');
const dateKey = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const parseKey = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); };
const currentWeekKey = () => {
  const d = new Date();
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));   // back to Monday
  return dateKey(d);
};
/* The weeks whose Monday falls in the given month (4 or 5 weeks). */
const weeksOfMonth = (year, monthIndex) => {
  const d = new Date(year, monthIndex, 1);
  d.setDate(d.getDate() + ((8 - d.getDay()) % 7));   // first Monday on/after the 1st
  const weeks = [];
  while (d.getMonth() === monthIndex) {
    const end = new Date(d); end.setDate(end.getDate() + 6);
    weeks.push({ key: dateKey(d), start: new Date(d), end });
    d.setDate(d.getDate() + 7);
  }
  return weeks;
};
const shortDate = (d) => `${MONTH_SHORT[d.getMonth()]} ${d.getDate()}`;

/* ===== IMPORT FROM EXCEL ===== */
function ImportCard({ products, onImported }) {
  const fileRef = useRef(null);
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState(null);
  const [preview, setPreview] = useState(null);
  const [status, setStatus] = useState('idle'); // idle | reading | previewing | ready | importing
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [issueFilter, setIssueFilter] = useState('error');
  const [dragging, setDragging] = useState(false);

  const reset = () => {
    setParsed(null);
    setPreview(null);
    setFileName('');
    setStatus('idle');
    setError('');
    if (fileRef.current) fileRef.current.value = '';
  };

  const handleTemplate = async () => {
    setError('');
    try {
      downloadTemplate(await loadXlsx(), products);
    } catch (templateError) {
      console.error('Could not create the template:', templateError);
      setError('The template could not be created. Please refresh the page and try again.');
    }
  };

  const handleFile = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    reset();
    setSuccess('');
    setFileName(file.name);
    setStatus('reading');
    let result;
    try {
      result = await readSalesFile(await loadXlsx(), file);
    } catch (readError) {
      console.error('Could not read the sales file:', readError);
      setStatus('idle');
      setError('This file could not be read. Open it in Excel, save it as .xlsx (or .csv), and try again.');
      return;
    }
    setParsed(result);
    if (!result.rows.length) {
      setStatus('idle');
      setError(result.notes[0] || 'No sales rows were found in this file.');
      return;
    }
    if (result.rows.length > MAX_IMPORT_ROWS) {
      setStatus('idle');
      setError(`This file has ${result.rows.length.toLocaleString()} rows. Split it into files of up to ${MAX_IMPORT_ROWS.toLocaleString()} rows.`);
      return;
    }
    setStatus('previewing');
    try {
      const data = await requestJson('/api/past-sales/import', {
        method: 'POST',
        body: JSON.stringify({ rows: result.rows, commit: false }),
      });
      setPreview(data);
      setIssueFilter(data.summary.errors ? 'error' : 'skipped');
      setStatus('ready');
    } catch (previewError) {
      setStatus('idle');
      setError(previewError.message || 'The rows could not be checked. Please try again.');
    }
  };

  /* Drop area (2026-11-07): a file dragged onto the box is read the same
     way as one picked with "Choose Excel file". */
  const handleDrop = (event) => {
    event.preventDefault();
    setDragging(false);
    if (busy) return;
    const file = event.dataTransfer?.files?.[0];
    if (!file) return;
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) {
      setError('Drop an Excel file (.xlsx or .xls) or a .csv file.');
      return;
    }
    handleFile({ target: { files: [file] } });
  };

  const handleImport = async () => {
    if (!parsed?.rows?.length) return;
    setStatus('importing');
    setError('');
    try {
      const data = await requestJson('/api/past-sales/import', {
        method: 'POST',
        body: JSON.stringify({ rows: parsed.rows, commit: true }),
      });
      const message = `Imported ${data.saved.toLocaleString()} month${data.saved === 1 ? '' : 's'} of past sales for ${data.summary.products.toLocaleString()} product${data.summary.products === 1 ? '' : 's'} from ${fileName}.`;
      reset();
      setSuccess(message);
      onImported?.();
    } catch (importError) {
      setStatus('ready');
      setError(importError.message || 'The import failed. Nothing was saved.');
    }
  };

  const issues = (preview?.issues || []).filter((issue) => issue.type === issueFilter);
  const busy = status === 'reading' || status === 'previewing' || status === 'importing';

  return (
    <section className="fx-card ps-card">
      <header className="fx-card-head">
        <div className="fx-title">
          <h2>Import from Excel</h2>
          <p className="hint-text">For many products at once.</p>
        </div>
      </header>

      {/* Short steps + a drop area (2026-11-07). */}
      <ol className="ps-steps">
        <li>
          <strong>Get the sheet ready.</strong> <button type="button" className="ps-link" onClick={handleTemplate}>Download the template</button> or
          use the owner's own sheet <span className="hint-text">(columns like <em>Product · Month · Units Sold</em> or <em>Product · Jan 2026 · Feb 2026 …</em>)</span>.
        </li>
        <li><strong>Upload it.</strong> You'll see a preview first. Nothing is saved yet.</li>
        <li><strong>Check, then import.</strong></li>
      </ol>

      <div
        className={`ps-drop${dragging ? ' is-dragging' : ''}${busy ? ' is-busy' : ''}`}
        onDragOver={(event) => { event.preventDefault(); if (!busy) setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
      >
        <svg className="ps-drop-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M14 3v4a1 1 0 0 0 1 1h4" /><path d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z" /><path d="M9 12l2 2 4-4" />
        </svg>
        <span className="ps-drop-text">
          {status === 'reading' ? 'Reading file…' : status === 'previewing' ? 'Checking rows…' : 'Drop an Excel file here'}
        </span>
        <label className={`f-btn f-btn-primary ps-upload${busy ? ' is-disabled' : ''}`}>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            onChange={handleFile}
            disabled={busy}
            aria-label="Choose an Excel or CSV file"
          />
          Choose Excel file
        </label>
        {fileName && <span className="ps-file-name">{fileName}</span>}
      </div>
      <p className="ps-muted ps-drop-note hint-text">Monthly sales only. Enter weekly sales on the right.</p>

      <PageToast message={error} type="error" onShown={() => setError('')} />
      <PageToast message={success} type="success" onShown={() => setSuccess('')} />

      {preview && parsed && (
        <div className="ps-preview">
          {parsed.notes?.[0] && <p className="ps-detected">{parsed.notes[0]}</p>}
          <div className="ps-stats">
            <div><span>Rows read</span><strong>{preview.summary.rowsRead.toLocaleString()}</strong></div>
            <div className="is-good"><span>Months ready</span><strong>{preview.summary.readyMonths.toLocaleString()}</strong></div>
            <div><span>Products</span><strong>{preview.summary.products.toLocaleString()}</strong></div>
            <div><span>Units</span><strong>{formatUnits(preview.summary.totalUnits)}</strong></div>
            <div className={preview.summary.skipped ? 'is-warn' : ''}><span>Skipped</span><strong>{preview.summary.skipped.toLocaleString()}</strong></div>
            <div className={preview.summary.errors ? 'is-bad' : ''}><span>Errors</span><strong>{preview.summary.errors.toLocaleString()}</strong></div>
          </div>

          {(preview.summary.errors > 0 || preview.summary.skipped > 0) && (
            <div className="ps-issues">
              <div className="fx-segmented" role="tablist" aria-label="Problem type">
                <button type="button" role="tab" aria-selected={issueFilter === 'error'} className={issueFilter === 'error' ? 'is-active' : ''} onClick={() => setIssueFilter('error')}>
                  Errors ({preview.summary.errors})
                </button>
                <button type="button" role="tab" aria-selected={issueFilter === 'skipped'} className={issueFilter === 'skipped' ? 'is-active' : ''} onClick={() => setIssueFilter('skipped')}>
                  Skipped ({preview.summary.skipped})
                </button>
              </div>
              <p className="ps-issue-help">
                {issueFilter === 'error'
                  ? 'These rows will not be imported. Fix them in Excel and upload again, or import the rest now.'
                  : 'These months are left out on purpose so nothing is counted twice.'}
              </p>
              <div className="fx-table-wrap ps-scroll">
                <table className="fx-table">
                  <thead><tr><th>Excel row</th><th>Product</th><th>Month</th><th>Reason</th></tr></thead>
                  <tbody>
                    {issues.length === 0
                      ? <tr><td colSpan={4} className="fx-empty">None.</td></tr>
                      : issues.map((issue, index) => (
                        <tr key={`${issue.row}-${issue.month}-${index}`}>
                          <td>{issue.row ?? '—'}</td>
                          <td>{issue.product || '—'}</td>
                          <td>{/^\d{4}-\d{2}$/.test(issue.month) ? monthLabel(issue.month) : (issue.month || '—')}</td>
                          <td>{issue.message}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {preview.ready.length > 0 && (
            <details className="ps-ready" open={preview.summary.errors === 0}>
              <summary>Preview of what will be saved ({preview.summary.readyMonths.toLocaleString()} months)</summary>
              <div className="fx-table-wrap ps-scroll">
                <table className="fx-table">
                  <thead><tr><th>Product</th><th>Month</th><th className="fx-num">Units Sold</th></tr></thead>
                  <tbody>
                    {preview.ready.map((row) => (
                      <tr key={`${row.productId}-${row.month}`}>
                        <td>{row.product} <small className="ps-muted">{row.productId}</small></td>
                        <td>{monthLabel(row.month)}</td>
                        <td className="fx-num">
                          {formatUnits(row.unitsSold)}
                          {row.rows > 1 && <small className="ps-muted"> ({row.rows} rows added)</small>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {preview.summary.readyMonths > preview.ready.length && (
                <p className="ps-muted">Showing the first {preview.ready.length} of {preview.summary.readyMonths.toLocaleString()}.</p>
              )}
            </details>
          )}

          <div className="fx-actions">
            <button type="button" className="f-btn f-btn-primary" onClick={handleImport} disabled={status !== 'ready' || preview.summary.readyMonths === 0}>
              {status === 'importing' ? 'Importing…' : `Import ${preview.summary.readyMonths.toLocaleString()} month${preview.summary.readyMonths === 1 ? '' : 's'}`}
            </button>
            <button type="button" className="f-btn f-btn-ghost" onClick={reset} disabled={status === 'importing'}>Cancel</button>
          </div>
        </div>
      )}
    </section>
  );
}

/* ===== ENTER MANUALLY (one product, 12-month grid) ===== */
function ManualCard({ products, productId, onProductChange, onSaved }) {
  const [periodType, setPeriodType] = useState('month'); // 'month' | 'week'
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [year, setYear] = useState(null);
  const [monthIndex, setMonthIndex] = useState(0);        // weekly mode: which month's weeks
  const [drafts, setDrafts] = useState({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');


  useEffect(() => {
    setData(null);
    setDrafts({});
    setError('');
    setNotice('');
    if (!productId) return undefined;
    let active = true;
    setLoading(true);
    requestJson(`/api/past-sales?product=${encodeURIComponent(productId)}&periodType=${periodType}`, { cache: 'no-store' })
      .then((result) => {
        if (!active) return;
        setData(result);
        if (periodType === 'week') {
          // Open on the month of the last week that can still be entered.
          const lastAllowed = parseKey(result.cutoff);
          lastAllowed.setDate(lastAllowed.getDate() - 7);
          setYear(lastAllowed.getFullYear());
          setMonthIndex(lastAllowed.getMonth());
        } else {
          const cutoffYear = Number(result.cutoff.slice(0, 4));
          const cutoffMonth = Number(result.cutoff.slice(5, 7));
          setYear(cutoffMonth === 1 ? cutoffYear - 1 : cutoffYear);
        }
      })
      .catch((loadError) => { if (active) setError(loadError.message || 'Could not load past sales.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [productId, periodType]);

  const isWeekly = periodType === 'week';
  const saved = useMemo(
    () => Object.fromEntries((data?.rows || []).map((row) => [isWeekly ? row.week : row.month, row.unitsSold])),
    [data, isWeekly],
  );
  // Data loaded for the other mode while switching: wait for the right one.
  const dataReady = data && (data.periodType || 'month') === periodType;
  const cutoff = data?.cutoff || (isWeekly ? currentWeekKey() : currentMonthKey());
  const cutoffYear = Number(cutoff.slice(0, 4));
  const years = Array.from({ length: 6 }, (_, i) => cutoffYear - i);
  /* The boxes to show: 12 months of the year, or the weeks of one month. */
  const cells = !year || !dataReady ? [] : isWeekly
    ? weeksOfMonth(year, monthIndex).map(({ key, start, end }) => ({
        key,
        label: `${shortDate(start)} – ${shortDate(end)}`,
        title: `Week of ${shortDate(start)}, ${start.getFullYear()}`,
        locked: key >= cutoff,
        unfinished: key >= currentWeekKey(),
      }))
    : MONTH_SHORT.map((label, i) => {
        const key = `${year}-${String(i + 1).padStart(2, '0')}`;
        return { key, label: `${label} ${year}`, title: `${label} ${year}`, locked: key >= cutoff, unfinished: key >= currentMonthKey() };
      });
  const unitWord = isWeekly ? 'week' : 'month';
  const valueFor = (key) => (key in drafts ? drafts[key] : (saved[key] ?? ''));
  const handleUnitsChange = (key, value) => {
    if (value !== '' && Number(value) > MAX_MANUAL_SALES_UNITS) {
      setError(`Enter a quantity from 0 to ${MAX_MANUAL_SALES_UNITS.toLocaleString()}.`);
      return;
    }
    setError('');
    setDrafts((current) => ({ ...current, [key]: value }));
  };
  /* Monthly totals worked out from the weekly entries, including weeks that
     cross the start or end of the selected month. */
  const weekTotals = useMemo(
    () => Object.fromEntries((data?.fromWeeks || []).map((row) => [row.month, row])),
    [data],
  );
  const stockSales = data?.stockSales || {};
  const monthKey = year ? `${year}-${pad2(monthIndex + 1)}` : '';
  const monthlyRows = data?.monthlyRows || {};
  const monthStockSales = data?.monthStockSales || {};
  const weeklyMonthTotal = (() => {
    if (!isWeekly || !dataReady || !monthKey || monthKey > currentMonthKey()) return null;
    if (monthKey >= data.monthCutoff) return Number(monthStockSales[monthKey] || 0);
    if (monthlyRows[monthKey] !== undefined) return Number(monthlyRows[monthKey]);
    const weeks = weekTotals[monthKey];
    return weeks?.complete ? Number(weeks.unitsSold) : null;
  })();
  const needsMoreWeeklyEntries = isWeekly
    && Boolean(monthKey)
    && monthKey < (data?.monthCutoff || currentMonthKey())
    && monthlyRows[monthKey] === undefined
    && !weekTotals[monthKey]?.complete;
  const dirty = cells.some(({ key, locked }) => !locked && key in drafts && String(drafts[key]) !== String(saved[key] ?? ''));
  /* Monthly totals include Stock Control sales; the weekly panel shows the
     corresponding calendar-month total rather than summing whole weeks. */
  const shownTotal = isWeekly ? weeklyMonthTotal : cells.reduce((sum, { key, locked, unfinished }) => {
    if (locked) return unfinished ? sum : sum + Number(stockSales[key] || 0);
    const typed = String(valueFor(key)).trim();
    if (typed !== '' && Number.isFinite(Number(typed))) return sum + Number(typed);
    const weeks = weekTotals[key];
    return weeks && weeks.complete ? sum + Number(weeks.unitsSold) : sum;
  }, 0);
  const usesWeekTotals = !isWeekly && cells.some(({ key, locked }) => !locked && weekTotals[key]);

  /* Locked weeks/months show what Stock Control recorded (2026-11-08), so a
     locked box is not a mystery. Display only — nothing here is saved.
     Example: first entry Oct 24 → the week Oct 19–25 shows "3 sold" and
     "(Oct 24–25)", the days Stock Control actually covers. */
  const firstEntry = isWeekly ? data?.recordingStart : data?.firstEntryDate;
  const coveredDays = (key) => {
    if (!firstEntry) return '';
    const first = parseKey(firstEntry);
    const start = isWeekly ? parseKey(key) : new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, 1);
    const end = isWeekly
      ? new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6)
      : new Date(start.getFullYear(), start.getMonth() + 1, 0);
    // Only the period where Stock Control started part-way through.
    return first > start && first <= end ? ` (${shortDate(first)}–${first.getMonth() === end.getMonth() ? end.getDate() : shortDate(end)})` : '';
  };

  const save = async () => {
    const records = [];
    for (const { key, title, locked } of cells) {
      if (locked || !(key in drafts)) continue;
      const text = String(drafts[key]).trim();
      if (text === String(saved[key] ?? '')) continue;
      const units = text === '' ? null : text;
      if (units !== null && (!/^\d+(?:\.\d{1,11})?$/.test(units) || Number(units) > MAX_MANUAL_SALES_UNITS)) {
        setError(`${title}: enter a quantity from 0 to ${MAX_MANUAL_SALES_UNITS.toLocaleString()} with up to 11 decimal places, or leave it blank.`);
        return;
      }
      records.push(isWeekly ? { week: key, unitsSold: units } : { month: key, unitsSold: units });
    }
    if (!records.length) return;
    setSaving(true);
    setError('');
    try {
      const result = await requestJson('/api/past-sales', {
        method: 'PUT',
        body: JSON.stringify(isWeekly ? { productId, periodType: 'week', records } : { productId, records }),
      });
      setData(result);
      setDrafts({});
      setNotice(`Saved ${records.length} ${unitWord}${records.length === 1 ? '' : 's'} for ${result.productName}. The ${isWeekly ? 'weekly' : 'monthly and yearly'} forecast now includes them.`);
      onSaved?.();
    } catch (saveError) {
      setError(saveError.message || 'Could not save past sales.');
    } finally {
      setSaving(false);
    }
  };

  const product = products.find((p) => p.id === productId);
  const cutoffText = isWeekly ? `the week of ${shortDate(parseKey(cutoff))}, ${cutoff.slice(0, 4)}` : monthLabel(cutoff);

  return (
    <section className="fx-card ps-card">
      <header className="fx-card-head">
        <div className="fx-title">
          <h2>Enter manually</h2>
          <p className="hint-text">For one product — type the units sold per {isWeekly ? 'week' : 'month'}.</p>
        </div>
        {/* Monthly entries feed the month/year forecast; weekly entries feed the weekly forecast. */}
        <div className="fx-segmented ps-period-toggle" role="tablist" aria-label="Enter sales per">
          {[['month', 'Monthly'], ['week', 'Weekly']].map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={periodType === value}
              className={periodType === value ? 'is-active' : ''}
              disabled={saving}
              onClick={() => { if (value !== periodType) { setPeriodType(value); setDrafts({}); setNotice(''); setError(''); } }}
            >
              {label}
            </button>
          ))}
        </div>
      </header>

      <div className={`ps-manual-controls${isWeekly ? ' is-weekly' : ''}`}>
        {/* Product search on the right (2026-11-10), same as Sales Forecasting. */}
        <ProductSearchPicker
          id="ps-product"
          label="Search"
          products={products}
          value={productId || ''}
          onChange={(value) => onProductChange(value)}
        />
        <div className="f-field ps-year-field">
          <label htmlFor="ps-year">Year</label>
          <CustomSelect
            id="ps-year"
            className={isWeekly ? '' : 'cs-align-right'}
            value={year ?? ''}
            disabled={!dataReady}
            options={years.map((y) => ({ value: y, label: String(y) }))}
            onChange={(value) => { setYear(Number(value)); setDrafts({}); }}
          />
        </div>
        {isWeekly && (
          <div className="f-field ps-month-field">
            <label htmlFor="ps-month">Month</label>
            <CustomSelect
              id="ps-month"
              className="cs-align-right"
              value={monthIndex}
              disabled={!dataReady}
              options={MONTH_SHORT.map((label, i) => ({ value: i, label }))}
              onChange={(value) => { setMonthIndex(Number(value)); setDrafts({}); }}
            />
          </div>
        )}
      </div>

      {dataReady && (
        <p className="ps-detected">
          {data.recordingStart
            ? <>Stock Control records for <strong>{product?.name || data.productName}</strong> begin {isWeekly ? <>on <strong>{shortDate(parseKey(data.recordingStart))}, {data.recordingStart.slice(0, 4)}</strong></> : <>in <strong>{monthLabel(data.recordingStart)}</strong></>}, so past sales can be entered up to the {unitWord} before.</>
            : <>No Stock Control records for <strong>{product?.name || data.productName}</strong> yet — any finished {unitWord} before {cutoffText} can be entered.</>}
          {isWeekly && ' Weeks run Monday to Sunday, the same as the weekly forecast.'}
        </p>
      )}

      {loading ? <p className="ps-muted">Loading…</p> : dataReady && (
        <div className={`ps-grid${isWeekly ? ' ps-grid-weeks' : ''}`}>
          {cells.map(({ key, label, title, locked, unfinished }) => {
            const weeks = !locked ? weekTotals[key] : null;
            const typed = String(valueFor(key)).trim();
            // Auto: no monthly number, and every week of this month is entered.
            const auto = weeks && weeks.complete && typed === '';
            const mismatch = weeks && weeks.complete && typed !== '' && Number(typed) !== weeks.unitsSold;
            return (
              <label key={key} className={`ps-month${locked ? ' is-locked' : ''}${locked && !unfinished ? ' has-stock' : ''}${saved[key] !== undefined ? ' has-value' : ''}${auto ? ' is-auto' : ''}${mismatch ? ' is-mismatch' : ''}`} title={title}>
                <span>{label}</span>
                {locked ? (
                  unfinished ? <em>Not finished</em> : (
                    <>
                      <strong className="ps-stock-sold">{formatUnits(stockSales[key] ?? 0)} sold</strong>
                      <em>From Stock Control{coveredDays(key)}</em>
                    </>
                  )
                ) : (
                  <input
                    type="number"
                    min="0"
                    max={MAX_MANUAL_SALES_UNITS}
                    step="any"
                    inputMode="decimal"
                    placeholder={auto ? String(weeks.unitsSold) : '—'}
                    value={valueFor(key)}
                    onChange={(e) => handleUnitsChange(key, e.target.value)}
                    aria-label={`${title} units sold`}
                  />
                )}
                {weeks && (
                  <small
                    className="ps-week-note"
                    title={weeks.complete
                      ? `Total of the weekly entries for ${title}. Weeks that cross into another month are split by days.`
                      : `${weeks.weeksEntered} of the ${weeks.weeksNeeded} weeks of ${title} have weekly entries — enter all of them to use the weekly total.`}
                  >
                    {auto ? <><i className="ps-dot" aria-hidden="true" />weeks</>
                      : mismatch ? `⚠ Weeks: ${formatUnits(weeks.unitsSold)}`
                      : weeks.complete ? 'Matches weeks ✓'
                      : `${weeks.weeksEntered} of ${weeks.weeksNeeded} weeks`}
                  </small>
                )}
              </label>
            );
          })}
        </div>
      )}

      <PageToast message={error} type="error" onShown={() => setError('')} />
      <PageToast message={notice} type="success" onShown={() => setNotice('')} />

      <div className="fx-actions ps-manual-actions">
        {dataReady && (
          <span className="ps-legend">
            {usesWeekTotals && <><i className="ps-dot" aria-hidden="true" /> = total from the weekly entries · </>}
            {isWeekly ? 'Month' : 'Year'} total:{' '}
            <strong>{shownTotal === null ? '—' : formatUnits(shownTotal)}</strong>
            {needsMoreWeeklyEntries && <span className="ps-muted"> (enter all weeks touching this month)</span>}
          </span>
        )}
        {dirty && <button type="button" className="f-btn f-btn-ghost" onClick={() => setDrafts({})} disabled={saving}>Undo changes</button>}
        <button type="button" className="f-btn f-btn-primary" onClick={save} disabled={!dirty || saving}>
          {saving ? 'Saving…' : `Save ${unitWord}s`}
        </button>
      </div>
      <p className="ps-muted hint-text">Leave a {unitWord} blank if there is no record. Clearing a saved {unitWord} and saving removes it.{isWeekly
        ? ' Weekly entries are used by the weekly forecast. Once every week of a month is entered, its total is also used for that month (if it has no monthly entry).'
        : ' A blank month whose weeks are all entered uses the total of its weeks; a typed monthly number always takes priority.'}</p>
    </section>
  );
}

export default function PastSalesPanel({ products, productId, onProductChange, onChanged }) {
  return (
    <div className="fx-layout">
      <section className="fx-card ps-intro">
        <div className="fx-title">
          <h2>Past Sales</h2>
          <p>Sales from <strong>before</strong> Stock Control, used only for forecasting. They never change stock on hand.</p>
        </div>
        {/* The full explanation, one click away (2026-11-07). */}
        <details className="ps-how hint-text">
          <summary>How it works</summary>
          <p>
            Enter sales from <strong>before</strong> a product was recorded in Stock Control — for example from the owner’s old Excel sheets.
            They give the forecast history to work with right away.
            From the month (or week) a product’s Stock Control records begin, its sales come from Stock Out transactions instead, so nothing is counted twice.
            Monthly entries are used by the monthly and yearly forecast; weekly entries by the weekly forecast — and by a month with no monthly entry once all its weeks are entered.
          </p>
        </details>
      </section>
      <ImportCard products={products} onImported={onChanged} />
      <ManualCard products={products} productId={productId} onProductChange={onProductChange} onSaved={onChanged} />
    </div>
  );
}
