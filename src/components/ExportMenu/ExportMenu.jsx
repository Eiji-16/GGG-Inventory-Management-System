import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Download, FileSpreadsheet, FileText } from 'lucide-react';
import ExportRangeModal from './ExportRangeModal';
import { showToast } from '../../utils/toast';
import './exportMenu.css';

/* ===== EXPORT MENU (2026-12-03, panel revisions 1.2 / 1.4) =====
   One "Export ▾" button for every section of the system:
     1. Click Export → choose "Excel file" or "PDF file".
     2. If the section has dated records (periodKey is set), the
        "Choose the time period" window opens; Download makes the file.
        Otherwise the file is made right away from what is on screen.
   onExport(format, period, printTab) does the actual work:
     format   'excel' | 'pdf'
     period   { from, to, choice } or null (from '' = all records)
     printTab a tab opened for PDFs shown with the browser's print window
              (pdfInNewTab), opened during the click so pop-up blockers
              allow it; null otherwise.
   Errors thrown by onExport show inside the period window, or as a
   bottom-right pop-up when there is no window.
   periodChoices / periodFallback (2026-12-04): a page can give the window
   its own quick choices and first choice (Reports & Analytics: "Last 8
   weeks" first, the period its screen shows). Others keep the defaults. */

const FORMATS = [
  { key: 'excel', label: 'Excel file', hint: 'Spreadsheet (.xlsx)', Icon: FileSpreadsheet },
  { key: 'pdf', label: 'PDF file', hint: 'Ready to print or share', Icon: FileText },
];

function openPrintTab() {
  const tab = window.open('', '_blank');
  if (tab) {
    tab.document.write('<!doctype html><title>Preparing the PDF…</title><body style="margin:0;padding:32px;color:#1f2937;font:14px \'Segoe UI\',Arial,sans-serif">Preparing the PDF…</body>');
    tab.document.close();
  }
  return tab;
}

export default function ExportMenu({
  onExport,
  periodKey = '',
  reportName = '',
  periodNote = '',
  pdfInNewTab = false,
  disabled = false,
  label = 'Export',
  className = '',
  title = 'Export as an Excel or PDF file',
  children = null,
  periodChoices = undefined,
  periodFallback = undefined,
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [rangeFormat, setRangeFormat] = useState(null);   // the period window is open for this format
  const [rangeError, setRangeError] = useState('');
  const [place, setPlace] = useState(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);

  /* The menu floats above everything (drawn on the page body) under the
     button, or above it when there is no room below. Positions are divided
     by the page zoom (Settings → font size zooms the page). */
  useLayoutEffect(() => {
    if (!open) return undefined;
    const update = () => {
      const trigger = triggerRef.current;
      const menu = menuRef.current;
      if (!trigger || !menu) return;
      const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
      const rect = trigger.getBoundingClientRect();
      const width = menu.offsetWidth * zoom;
      const height = menu.offsetHeight * zoom;
      const gap = 6 * zoom;
      let top = rect.bottom + gap;
      if (top + height > window.innerHeight - 8 && rect.top - gap - height > 8) top = rect.top - gap - height;
      const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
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

  // Click outside or Esc closes the menu.
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event) => {
      if (menuRef.current?.contains(event.target) || triggerRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  useEffect(() => {
    if (open && place) menuRef.current?.querySelector('button')?.focus();
  }, [open, place]);

  /* Make the file. Must start inside the click, so the PDF tab can open. */
  const run = async (format, period) => {
    const printTab = format === 'pdf' && pdfInNewTab ? openPrintTab() : null;
    if (format === 'pdf' && pdfInNewTab && !printTab) {
      throw new Error('Allow pop-ups for this site to export the PDF.');
    }
    setBusy(true);
    try {
      await onExport(format, period, printTab);
    } catch (error) {
      if (printTab && !printTab.closed) printTab.close();
      throw error;
    } finally {
      setBusy(false);
    }
  };

  const choose = (format) => {
    setOpen(false);
    if (periodKey) {
      setRangeError('');
      setRangeFormat(format);
      return;
    }
    run(format, null).catch((error) => {
      console.error('Export failed:', error);
      showToast(error.message || 'Export failed. Please try again.', { type: 'error' });
    });
  };

  const download = (period) => {
    setRangeError('');
    run(rangeFormat, period)
      .then(() => setRangeFormat(null))
      .catch((error) => {
        console.error('Export failed:', error);
        setRangeError(error.message || 'Export failed. Please try again.');
      });
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={className || 'xm-trigger'}
        onClick={() => setOpen((value) => !value)}
        disabled={disabled || busy}
        aria-haspopup="menu"
        aria-expanded={open}
        title={title}
      >
        {children || (
          <>
            <Download size={13} aria-hidden="true" />
            <span>{busy && !rangeFormat ? 'Exporting…' : label}</span>
            <ChevronDown size={13} className="xm-caret" aria-hidden="true" />
          </>
        )}
      </button>

      {open && createPortal(
        <div
          ref={menuRef}
          className="xm-menu"
          role="menu"
          aria-label="Choose the file type"
          style={place ? { top: place.top, left: place.left } : { visibility: 'hidden' }}
        >
          {FORMATS.map(({ key, label: itemLabel, hint, Icon }) => (
            <button key={key} type="button" role="menuitem" className="xm-item" onClick={() => choose(key)}>
              <span className={`xm-item-icon is-${key}`} aria-hidden="true"><Icon size={15} strokeWidth={1.9} /></span>
              <span className="xm-item-text">
                <strong>{itemLabel}</strong>
                <small>{hint}</small>
              </span>
            </button>
          ))}
        </div>,
        document.body,
      )}

      {rangeFormat && (
        <ExportRangeModal
          format={rangeFormat}
          reportName={reportName}
          periodKey={periodKey}
          note={periodNote}
          choices={periodChoices}
          fallbackChoice={periodFallback}
          busy={busy}
          error={rangeError}
          onCancel={() => { if (!busy) setRangeFormat(null); }}
          onDownload={download}
        />
      )}
    </>
  );
}
