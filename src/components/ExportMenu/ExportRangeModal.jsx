import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CalendarDays, FileSpreadsheet, FileText, X } from 'lucide-react';
import EventRangeCalendar from '../Forecasting/EventRangeCalendar';
import {
  PERIOD_CHOICES,
  formatPeriodDate,
  loadPeriodChoice,
  periodLabel,
  periodProblem,
  rangeForChoice,
  savePeriodChoice,
  shopTodayKey,
} from '../../utils/exportPeriod';

/* ===== "CHOOSE THE TIME PERIOD" WINDOW (2026-12-03, panel revision 1.4) =====
   Opens after the user picks Excel or PDF in the Export menu.
   - Quick choices: This month … All records, or Custom dates.
   - Custom dates use the system's own calendar (like Seasonal Adjustments);
     days after today (shop time) cannot be picked.
   - The last choice is remembered for this report in this browser.
   Download sends { from, to, choice } to the Export menu. */
export default function ExportRangeModal({ format, reportName, periodKey, note, busy, error, onCancel, onDownload }) {
  const today = shopTodayKey();
  const [choice, setChoice] = useState(() => loadPeriodChoice(periodKey).choice);
  const [custom, setCustom] = useState(() => {
    const saved = loadPeriodChoice(periodKey);
    return saved.choice === 'custom' && saved.to ? { from: saved.from || '', to: saved.to } : rangeForChoice('this-month', today);
  });
  const [picking, setPicking] = useState(null);   // 'start' | 'end' while the calendar is open
  const dateRowRef = useRef(null);
  const downloadRef = useRef(null);

  const range = choice === 'custom' ? custom : rangeForChoice(choice, today);
  const problem = choice === 'custom' ? (custom.from ? periodProblem(custom, today) : 'Choose the first day of the period.') : '';
  const FormatIcon = format === 'pdf' ? FileText : FileSpreadsheet;

  useEffect(() => { downloadRef.current?.focus(); }, []);
  // Esc closes only this window (the calendar closes itself first), not the
  // report pop-up behind it.
  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== 'Escape' || picking) return;
      event.stopPropagation();
      onCancel();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [onCancel, picking]);

  const pickChoice = (key) => {
    if (key === 'custom' && choice !== 'custom') {
      // Start the custom dates from the period that was showing.
      setCustom(range.from ? range : { from: rangeForChoice('this-month', today).from, to: range.to });
    }
    setChoice(key);
    setPicking(null);
  };

  const pickDates = ({ startDate, endDate, next }) => {
    setCustom({ from: startDate, to: endDate || '' });
    setPicking(next);
  };

  const download = () => {
    if (problem || busy) return;
    savePeriodChoice(periodKey, { choice, from: range.from, to: range.to });
    onDownload({ choice, from: range.from, to: range.to });
  };

  return createPortal(
    <div className="xr-overlay" onClick={onCancel}>
      <div
        className="xr-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="xr-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="xr-head">
          <div>
            <h3 id="xr-title">Choose the time period</h3>
            <p className="xr-what">
              <span className={`xr-format is-${format}`}><FormatIcon size={13} aria-hidden="true" /> {format === 'pdf' ? 'PDF file' : 'Excel file'}</span>
              {reportName && <span className="xr-report">{reportName}</span>}
            </p>
          </div>
          <button type="button" className="xr-close" onClick={onCancel} disabled={busy} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        {note && <p className="xr-note">{note}</p>}

        <div className="xr-choices" role="radiogroup" aria-label="Time period">
          {PERIOD_CHOICES.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={choice === key}
              className={`xr-choice${choice === key ? ' is-active' : ''}`}
              onClick={() => pickChoice(key)}
              disabled={busy}
            >
              {label}
            </button>
          ))}
        </div>

        {choice === 'custom' && (
          <div className="xr-dates" ref={dateRowRef}>
            <div className="xr-date-field">
              <span>From</span>
              <button
                type="button"
                className={`f-date-trigger xr-date-btn${picking === 'start' ? ' is-active' : ''}${custom.from ? '' : ' is-empty'}`}
                onClick={() => setPicking(picking === 'start' ? null : 'start')}
                disabled={busy}
              >
                <span>{custom.from ? formatPeriodDate(custom.from) : 'First day'}</span>
                <CalendarDays size={15} aria-hidden="true" />
              </button>
            </div>
            <div className="xr-date-field">
              <span>To</span>
              <button
                type="button"
                className={`f-date-trigger xr-date-btn${picking === 'end' ? ' is-active' : ''}${custom.to ? '' : ' is-empty'}`}
                onClick={() => setPicking(picking === 'end' ? null : 'end')}
                disabled={busy || !custom.from}
              >
                <span>{custom.to ? formatPeriodDate(custom.to) : 'Last day'}</span>
                <CalendarDays size={15} aria-hidden="true" />
              </button>
            </div>
            {picking && (
              <EventRangeCalendar
                startDate={custom.from}
                endDate={custom.to}
                picking={picking}
                maxDate={today}
                onPick={pickDates}
                onClose={() => setPicking(null)}
                anchorRef={dateRowRef}
              />
            )}
          </div>
        )}

        <div className="xr-summary" aria-live="polite">
          <span>Period</span>
          <strong>{problem ? '—' : periodLabel(range)}</strong>
        </div>

        {(problem && choice === 'custom' && custom.from) || error ? (
          <p className="xr-error" role="alert">{error || problem}</p>
        ) : null}

        <div className="xr-actions">
          <button type="button" className="xr-btn xr-btn-ghost" onClick={onCancel} disabled={busy}>Cancel</button>
          <button ref={downloadRef} type="button" className="xr-btn xr-btn-primary" onClick={download} disabled={busy || Boolean(problem)}>
            {busy ? 'Preparing…' : 'Download'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
