import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CircleCheck, FileSpreadsheet, Upload, X } from 'lucide-react';
import apiFetch from '../../apiFetch';
import { showToast } from '../../utils/toast';
import { downloadProductTemplate, readProductFile } from '../../utils/productImport';

/* ===== OVERALL PRODUCT IMPORT (2026-12-05, Phase 13, Super Admin) =====
   Import ▸ window: 1) download the template, 2) choose / drop the Excel
   file, 3) the server checks every row and shows a preview (nothing saved),
   4) "Import N products" → confirm → saved in one go (all or nothing).
   Rules (team defaults): only Product Name required; an unknown supplier is
   a problem (add it in Suppliers first, never created automatically);
   duplicates are skipped; opening stock = a Stock In dated today.
   Server: POST /api/products/import (ProductImportController). */

const MAX_ROWS = 5000;
const SHOWN_ISSUES = 200;
const loadXlsx = async () => (await import('xlsx-js-style')).default;

async function requestJson(url, body) {
  const response = await apiFetch(url, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const validationMessage = data.errors ? Object.values(data.errors).flat()[0] : null;
    throw new Error(validationMessage || data.message || `Request failed (${response.status}).`);
  }
  return data;
}

const plural = (n, word) => `${Number(n).toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

export default function ProductImport({ suppliers = [], onImported }) {
  const [open, setOpen] = useState(false);
  const fileRef = useRef(null);
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState(null);
  const [preview, setPreview] = useState(null);
  const [status, setStatus] = useState('idle');   // idle | reading | previewing | ready | confirming | importing
  const [error, setError] = useState('');
  const [issueFilter, setIssueFilter] = useState('error');
  const [dragging, setDragging] = useState(false);

  const busy = status === 'reading' || status === 'previewing' || status === 'importing';

  const reset = () => {
    setParsed(null);
    setPreview(null);
    setFileName('');
    setStatus('idle');
    setError('');
    if (fileRef.current) fileRef.current.value = '';
  };

  const close = () => {
    if (busy) return;
    reset();
    setOpen(false);
  };

  const handleTemplate = async () => {
    setError('');
    try {
      const names = suppliers.map((s) => s?.name).filter(Boolean).sort((a, b) => a.localeCompare(b));
      downloadProductTemplate(await loadXlsx(), names);
    } catch (templateError) {
      console.error('Could not create the template:', templateError);
      setError('The template could not be created. Refresh the page and try again.');
    }
  };

  const handleFile = async (file) => {
    if (!file) return;
    reset();
    setFileName(file.name);
    setStatus('reading');
    let result;
    try {
      result = await readProductFile(await loadXlsx(), file);
    } catch (readError) {
      console.error('Could not read the product file:', readError);
      setStatus('idle');
      setError('This file could not be read. Open it in Excel, save it as .xlsx (or .csv), and try again.');
      return;
    }
    setParsed(result);
    if (!result.rows.length) {
      setStatus('idle');
      setError(result.notes[0] || 'No product rows were found in this file.');
      return;
    }
    if (result.rows.length > MAX_ROWS) {
      setStatus('idle');
      setError(`This file has ${result.rows.length.toLocaleString()} rows. Split it into files of up to ${MAX_ROWS.toLocaleString()} rows.`);
      return;
    }
    setStatus('previewing');
    try {
      const data = await requestJson('/api/products/import', { rows: result.rows, commit: false });
      setPreview(data);
      setIssueFilter(data.summary.errors ? 'error' : 'skipped');
      setStatus('ready');
    } catch (previewError) {
      setStatus('idle');
      setError(previewError.message || 'The rows could not be checked. Please try again.');
    }
  };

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
    handleFile(file);
  };

  const handleImport = async () => {
    if (!parsed?.rows?.length) return;
    setStatus('importing');
    setError('');
    try {
      const data = await requestJson('/api/products/import', { rows: parsed.rows, commit: true });
      const notImported = (data.summary?.errors || 0) + (data.summary?.skipped || 0);
      showToast(
        `Imported ${plural(data.saved, 'product')} from ${fileName}.${notImported ? ` ${plural(notImported, 'row')} not imported (see the preview reasons).` : ''}`,
        { type: 'success', title: 'Products imported' },
      );
      reset();
      setOpen(false);
      onImported?.();
    } catch (importError) {
      setStatus('ready');
      setError(importError.message || 'The import failed. Nothing was saved.');
    }
  };

  const summary = preview?.summary;
  const issues = (preview?.issues || []).filter((issue) => issue.type === issueFilter);

  return (
    <>
      <button
        type="button"
        className="ps-add-btn ps-icon-only"
        title="Import many products at once from an Excel file"
        aria-label="Import products"
        onClick={() => setOpen(true)}
      >
        <Upload size={14} />
      </button>

      {open && createPortal(
        <div className="ps-modal-overlay" onClick={close}>
          <div
            className="ps-modal pi-modal"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="pi-title"
          >
            <div className="ps-modal-header">
              <div className="ps-modal-heading">
                <span className="ps-modal-icon" aria-hidden="true"><FileSpreadsheet size={18} /></span>
                <div className="ps-modal-titles">
                  <h3 id="pi-title">Import Products</h3>
                  <p className="ps-modal-subtitle">Add many products at once from an Excel file. Nothing is saved before you confirm.</p>
                </div>
              </div>
              <button className="ps-modal-close-btn" onClick={close} type="button" aria-label="Close" disabled={busy}>
                <X size={16} />
              </button>
            </div>

            <div className="ps-modal-body pi-body">
              <ol className="pi-steps">
                <li>
                  <strong>Get the sheet ready.</strong>{' '}
                  <button type="button" className="pi-link" onClick={handleTemplate}>Download the template</button>
                  <span className="hint-text"> — only Product Name is required. Suppliers must already be saved.</span>
                </li>
                <li><strong>Choose the file.</strong> You'll see a preview first.</li>
                <li><strong>Check, then import.</strong></li>
              </ol>

              <div
                className={`pi-drop${dragging ? ' is-dragging' : ''}`}
                onDragOver={(event) => { event.preventDefault(); if (!busy) setDragging(true); }}
                onDragLeave={() => setDragging(false)}
                onDrop={handleDrop}
              >
                <Upload size={18} aria-hidden="true" />
                <span>
                  {status === 'reading' && 'Reading the file…'}
                  {status === 'previewing' && 'Checking every row…'}
                  {status === 'importing' && 'Importing…'}
                  {!busy && (fileName ? fileName : 'Drop the Excel file here, or')}
                </span>
                {!busy && (
                  <button type="button" className="pi-link" onClick={() => fileRef.current?.click()}>
                    {fileName ? 'choose another file' : 'choose a file'}
                  </button>
                )}
                <input
                  ref={fileRef}
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  hidden
                  onChange={(event) => handleFile(event.target.files?.[0])}
                />
              </div>

              {error && <p className="pi-error" role="alert"><AlertTriangle size={14} aria-hidden="true" /> {error}</p>}

              {summary && (
                <div className="pi-preview">
                  {parsed?.columns?.length > 0 && <p className="hint-text pi-columns">Columns found: {parsed.columns.join(', ')}.</p>}
                  <div className="pi-summary">
                    <span className="pi-chip is-ready"><CircleCheck size={13} aria-hidden="true" /> {plural(summary.ready, 'product')} ready</span>
                    {summary.errors > 0 && <span className="pi-chip is-error">{plural(summary.errors, 'row')} with a problem</span>}
                    {summary.skipped > 0 && <span className="pi-chip is-skipped">{plural(summary.skipped, 'row')} skipped (already saved)</span>}
                  </div>
                  <p className="hint-text">
                    {summary.openingStock > 0 ? `${Number(summary.openingStock).toLocaleString()} units of opening stock will be recorded as a Stock In dated today. ` : ''}
                    {summary.withSupplier > 0 ? `${plural(summary.withSupplier, 'product')} linked to a supplier.` : ''}
                  </p>

                  {(summary.errors > 0 || summary.skipped > 0) && (
                    <>
                      <div className="pi-tabs" role="tablist">
                        {summary.errors > 0 && (
                          <button type="button" role="tab" aria-selected={issueFilter === 'error'} className={issueFilter === 'error' ? 'is-active' : ''} onClick={() => setIssueFilter('error')}>
                            Problems ({summary.errors.toLocaleString()})
                          </button>
                        )}
                        {summary.skipped > 0 && (
                          <button type="button" role="tab" aria-selected={issueFilter === 'skipped'} className={issueFilter === 'skipped' ? 'is-active' : ''} onClick={() => setIssueFilter('skipped')}>
                            Skipped ({summary.skipped.toLocaleString()})
                          </button>
                        )}
                      </div>
                      <ul className="pi-issues">
                        {issues.slice(0, SHOWN_ISSUES).map((issue) => (
                          <li key={`${issue.type}-${issue.row}`}>
                            <span className="pi-issue-row">Row {issue.row}</span>
                            <span className="pi-issue-name">{issue.product || '(no name)'}</span>
                            <span className="pi-issue-text">{issue.message}</span>
                          </li>
                        ))}
                        {issues.length > SHOWN_ISSUES && <li className="hint-text">+{(issues.length - SHOWN_ISSUES).toLocaleString()} more — fix these first, then choose the file again.</li>}
                      </ul>
                      <p className="hint-text">Rows with a problem or skipped are not imported. You can fix them in Excel and import the file again later (saved products are skipped then).</p>
                    </>
                  )}

                  {status === 'confirming' && (
                    <p className="pi-confirm" role="alert">
                      Import {plural(summary.ready, 'product')}? They are saved all at once. Each one can be edited or deleted later in Products & Suppliers.
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="ps-modal-actions">
              {status === 'confirming' ? (
                <>
                  <button type="button" className="ps-modal-cancel-btn" onClick={() => setStatus('ready')}>Back</button>
                  <button type="button" className="ps-modal-save-btn" onClick={handleImport}>Yes, import</button>
                </>
              ) : (
                <>
                  <button type="button" className="ps-modal-cancel-btn" onClick={close} disabled={busy}>Cancel</button>
                  <button
                    type="button"
                    className="ps-modal-save-btn"
                    disabled={status !== 'ready' || !summary?.ready}
                    onClick={() => setStatus('confirming')}
                  >
                    {status === 'importing' ? 'Importing…' : summary?.ready ? `Import ${plural(summary.ready, 'product')}` : 'Import'}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
