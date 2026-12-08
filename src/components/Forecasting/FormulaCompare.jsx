import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

/* ===== COMPARE FORMULAS (2026-12-08, team) =====
   Pop-up from the chart card: pick 2 to 4 formulas and see their next-month
   forecast side by side, plus the system's suggestion (the formula the
   product's sales pattern points to — client's PDF "What Demand Data to
   Use"). Numbers come from the server (/api/forecasts/methods, the same
   list as the Formula dropdown); "with seasonal events" and "per year" use
   the open forecast's event % so they match the forecast box. Screen only. */

const READS = {
  average: (n) => `all ${n} months`,
  wma: () => 'last 3 months (×1 ×2 ×3)',
  regression: () => 'last 6 months (trend line)',
  seasonal: () => 'last 12 months × same month',
  similar: () => 'another product × %',
};
const STEP = {
  six_months: 'No sales in the last 3 months → used the last 6 months',
  last_year: 'No sales in 6 months → used the same months last year',
  start_over: 'No sales in 6 months or last year → starts over at 0',
};
const MIN = 2;
const MAX = 4;
const one = (value) => (value == null ? '—' : Number(value).toLocaleString(undefined, { maximumFractionDigits: 1 }));

export default function FormulaCompare({ productId, productName, forecast, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState([]);

  useEffect(() => {
    let active = true;
    fetch(`/api/forecasts/methods?product=${encodeURIComponent(productId)}`, { headers: { Accept: 'application/json' }, cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`Could not load the formulas (${response.status}).`))))
      .then((body) => {
        if (!active) return;
        setData(body);
        // Start with every available formula (up to 4), the suggested one first.
        const keys = (body.methods || []).filter((m) => m.available).map((m) => m.key);
        const first = body.profile?.suggested;
        setPicked([...(keys.includes(first) ? [first] : []), ...keys.filter((k) => k !== first)].slice(0, MAX));
      })
      .catch((loadError) => { if (active) setError(loadError.message); });
    return () => { active = false; };
  }, [productId]);

  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const methods = data?.methods || [];
  const rows = methods.map((m) => (m.key === 'similar' ? { ...m, nextForecast: data?.similar?.forecast ?? m.nextForecast } : m));
  const shown = picked.map((key) => rows.find((m) => m.key === key)).filter(Boolean);
  const eventPct = Number(forecast?.adjustmentPct || 0);
  const yearly = forecast?.annualDemandDetail;
  const withEvents = (base) => (base == null ? null : Math.round(base * (1 + eventPct / 100) * 10) / 10);
  const perYear = (base) => (base == null || !yearly ? null : Math.round(base * (yearly.periodsPerYear || 12) * (1 + Number(yearly.yearlyAdjustmentPct || 0) / 100)));
  const suggested = rows.find((m) => m.key === data?.profile?.suggested);
  const inUse = data?.inUse;

  const toggle = (key) => setPicked((list) => (list.includes(key)
    ? (list.length > MIN ? list.filter((k) => k !== key) : list)
    : (list.length < MAX ? [...list, key] : list)));

  return createPortal(
    <div className="f-event-modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <section className="fx-card fx-table-modal fc-modal" role="dialog" aria-modal="true" aria-labelledby="fc-title">
        <header className="fx-card-head">
          <div className="fx-title">
            <h2 id="fc-title">Compare formulas — {productName || productId}</h2>
            <p>Next month{forecast?.forecastPeriod ? ` (${new Date(`${forecast.forecastPeriod}T00:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })})` : ''} · pick {MIN} to {MAX} formulas</p>
          </div>
          <button type="button" className="fx-modal-close fx-table-close" onClick={onClose} aria-label="Close comparison">
            <X size={15} aria-hidden="true" />
          </button>
        </header>

        {error && <p className="fx-empty">{error}</p>}
        {!data && !error && <p className="fx-empty ui-loading">Loading formulas…</p>}

        {data && (
          <>
            {suggested && (
              <div className="fc-suggest">
                <span className="fc-suggest-label">System suggestion</span>
                <strong>{suggested.name} · {one(suggested.nextForecast)}{eventPct ? ` → ${one(withEvents(suggested.nextForecast))} with events` : ''}</strong>
                <span className="fc-suggest-why">{data.profile?.reason}</span>
              </div>
            )}

            <div className="fc-chips" role="group" aria-label="Formulas to compare">
              {rows.filter((m) => m.available).map((m) => {
                const on = picked.includes(m.key);
                const locked = (on && picked.length <= MIN) || (!on && picked.length >= MAX);
                return (
                  <button
                    key={m.key}
                    type="button"
                    className={`fc-chip${on ? ' is-on' : ''}`}
                    aria-pressed={on}
                    onClick={() => toggle(m.key)}
                    disabled={locked}
                    title={locked ? (on ? `Keep at least ${MIN}` : `Up to ${MAX} at a time`) : undefined}
                  >
                    {m.name}
                  </button>
                );
              })}
            </div>

            <div className="fx-table-wrap">
              <table className="fx-table fc-table">
                <thead>
                  <tr>
                    <th />
                    {shown.map((m) => (
                      <th key={m.key} className="fx-num">
                        {m.name}
                        {m.key === data.profile?.suggested && <em className="fc-tag">Suggested</em>}
                        {m.key === inUse && <em className="fc-tag is-use">In use</em>}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Months it reads</td>
                    {shown.map((m) => <td key={m.key} className="fx-num">{READS[m.key]?.(data.dataPoints) || '—'}</td>)}
                  </tr>
                  <tr className="fc-main">
                    <td>Next month (base)</td>
                    {shown.map((m) => <td key={m.key} className="fx-num"><strong>{one(m.nextForecast)}</strong></td>)}
                  </tr>
                  {eventPct !== 0 && (
                    <tr>
                      <td>With seasonal events ({eventPct > 0 ? '+' : ''}{one(eventPct)}%)</td>
                      {shown.map((m) => <td key={m.key} className="fx-num">{one(withEvents(m.nextForecast))}</td>)}
                    </tr>
                  )}
                  {yearly && (
                    <tr>
                      <td>Per year (estimate)</td>
                      {shown.map((m) => <td key={m.key} className="fx-num">{one(perYear(m.nextForecast))}</td>)}
                    </tr>
                  )}
                  <tr>
                    <td>Note</td>
                    {shown.map((m) => <td key={m.key} className="fx-num fc-note">{m.step ? STEP[m.step] : '—'}</td>)}
                  </tr>
                </tbody>
              </table>
            </div>
            {/* Phones (2026-12-08, team): one card per formula instead of the wide table. */}
            <div className="fc-cards">
              {shown.map((m) => (
                <div key={m.key} className={`fc-card${m.key === inUse ? ' is-use' : ''}`}>
                  <div className="fc-card-head">
                    <strong>{m.name}</strong>
                    <span>
                      {m.key === data.profile?.suggested && <em className="fc-tag">Suggested</em>}
                      {m.key === inUse && <em className="fc-tag is-use">In use</em>}
                    </span>
                  </div>
                  <div className="fc-card-main">
                    <b>{one(m.nextForecast)}</b>
                    <small>next month (base){eventPct !== 0 ? ` · ${one(withEvents(m.nextForecast))} with events` : ''}</small>
                  </div>
                  <dl>
                    <div><dt>Reads</dt><dd>{READS[m.key]?.(data.dataPoints) || '—'}</dd></div>
                    {yearly && <div><dt>Per year</dt><dd>{one(perYear(m.nextForecast))}</dd></div>}
                    {m.step && <div><dt>Note</dt><dd>{STEP[m.step]}</dd></div>}
                  </dl>
                </div>
              ))}
            </div>
            <p className="fx-note">Each formula reads a different part of the sales history, so the numbers differ. The suggestion follows the product’s sales pattern (client’s PDF). To use another formula, pick it in the Formula dropdown.</p>
          </>
        )}
      </section>
    </div>,
    document.body,
  );
}
