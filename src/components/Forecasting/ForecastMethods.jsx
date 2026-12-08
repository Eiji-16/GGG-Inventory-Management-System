import React, { useEffect, useRef, useState } from 'react';
import apiFetch from '../../apiFetch';
import { PageToast } from '../../utils/toast';
import PageTour from '../PageTour/PageTour';

/* ===== FORMULA DROPDOWN (2026-12-04, Phase 9 — professor's PDF) =====
   Sits beside the product search (team: "a drop down beside the search bar
   on what formula it is using"). The button shows the method in use; the
   menu lists the client's PDF approaches with their next forecast, the
   demand profile and the Suggested method, and lets an Admin / Super Admin
   switch. Everything is worked out on the server
   (SalesForecastService::methodComparison); this only shows it.
   Weighted Moving Average stays the default for every product.
   2026-12-05 (team: "stick to the client's formulas"): Exponential Smoothing
   and the average-error / Most accurate comparison were removed.
   2026-12-05 (team: automatic): with no hand choice the product's demand
   profile picks the formula (PDF "What Demand Data to Use"). A formula
   picked by hand always wins; "Automatic" gives the choice back to the
   profile. "How profiles are decided" lists the server's rules.
   2026-12-08 (team): fewer small texts — the explanations moved into a
   "?" guided tour (PageTour, steps "Forecast-Formula" in pageTourSteps.js).
   Each formula shows its own number; Weighted Moving Average and Trend
   show a small tag when a no-sales step made it (tech critic: last 6
   months → same months last year → start over). */

const LABELS = {
  steady: { text: 'Steady', tone: 'good', tip: 'Variability under 25%: sales stay close to their average.' },
  jumpy: { text: 'Jumpy', tone: 'info', tip: 'Variability 25% or more: sales jump around their average.' },
  trending_up: { text: 'Trending up', tone: 'good', tip: 'Each of the last 3 months sold more than the month before.' },
  trending_down: { text: 'Trending down', tone: 'warn', tip: 'Each of the last 3 months sold less than the month before.' },
  seasonal: { text: 'Seasonal', tone: 'info', tip: 'Some calendar months sell at least 25% above or below the average month.' },
  new: { text: 'New', tone: 'muted', tip: 'Under 3 months of sales.' },
};
const HOW = {
  average: 'every completed month on record — as much data as possible',
  wma: 'last 3 months, weights 1-2-3',
  regression: 'trend line through the last 6 months (recent data)',
  seasonal: 'last 12 months × that month’s season factor',
  similar: 'a similar product’s forecast × %',
};
/* Tag on Weighted Moving Average / Trend when the last 3 months sold nothing. */
const STEP_TAG = {
  six_months: { text: 'last 6 months', tip: 'No sales in the last 3 months — used the average of the last 6 months.' },
  last_year: { text: 'last year', tip: 'No sales in the last 6 months — used the same months last year.' },
  start_over: { text: 'start over', tip: 'No sales in 6 months or last year — 0 until it sells again.' },
};

export default function ForecastMethods({ productId, products = [], canChoose = false, onChanged }) {
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [similarId, setSimilarId] = useState('');
  const [factor, setFactor] = useState('100');
  const [similarQuery, setSimilarQuery] = useState('');   // polish 2026-12-04: filter the long product list
  const boxRef = useRef(null);
  const [tour, setTour] = useState(false);
  const tourRef = useRef(false);
  tourRef.current = tour;

  useEffect(() => {
    let active = true;
    setData(null);
    if (!productId) return undefined;
    fetch(`/api/forecasts/methods?product=${encodeURIComponent(productId)}`, { headers: { Accept: 'application/json' }, cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`Could not load the formulas (${response.status}).`))))
      .then((body) => {
        if (!active) return;
        setData(body);
        setSimilarId(body.similar?.productId || '');
        setFactor(String(body.similarFactorPct ?? body.similar?.factorPct ?? 100));
      })
      .catch((loadError) => { if (active) setError(loadError.message); });
    return () => { active = false; };
  }, [productId]);

  /* Close on a click outside or Escape. */
  useEffect(() => {
    if (!open) return undefined;
    // While the "?" tour runs, its clicks and Esc belong to the tour (the menu stays open).
    const onDown = (event) => { if (!tourRef.current && boxRef.current && !boxRef.current.contains(event.target)) setOpen(false); };
    const onKey = (event) => { if (event.key === 'Escape' && !tourRef.current) setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const choose = async (method) => {
    setBusy(method);
    setError('');
    try {
      const response = await apiFetch(`/api/forecasts/methods/${encodeURIComponent(productId)}`, {
        method: 'PUT',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          method,
          ...(method === 'similar' ? { similarProductId: similarId || null, similarFactorPct: Number(factor) || 100 } : {}),
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(Object.values(body.errors || {}).flat()[0] || body.message || `Could not save (${response.status}).`);
      setData(body);
      setOpen(false);
      onChanged?.();
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setBusy('');
    }
  };

  const methods = data?.methods || [];
  const isAuto = data?.chosen === 'auto';
  const inUseKey = data?.inUse || 'wma';
  const inUseName = data?.inUseName || methods.find((m) => m.key === inUseKey)?.name || 'Weighted Moving Average';
  const profile = data?.profile || {};
  const isNew = data ? data.dataPoints < 3 : false;
  const triggerText = !data ? 'Loading…'
    : isAuto ? (data.autoOn ? `Automatic · ${inUseName}` : inUseName)
      : `${inUseName} · by hand`;

  return (
    <div className="f-field fm-field" ref={boxRef}>
      <label htmlFor="fm-formula-button">Formula</label>
      <button
        id="fm-formula-button"
        type="button"
        className="fm-trigger"
        onClick={() => setOpen((value) => !value)}
        disabled={!data}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={data ? (isAuto ? `Picked from the demand profile. ${profile.reason || ''}` : 'Chosen by hand for this product (wins over the automatic pick).') : 'Loading…'}
      >
        <span>{triggerText}</span>
        <span className="fm-caret" aria-hidden="true">▾</span>
      </button>

      {open && data && (
        <div className="fm-menu" role="listbox" aria-label="Forecast formulas">
          <div className="fm-profile" data-fm="profile" title={profile.reason || undefined}>
            {(profile.labels || []).map((key) => (
              <span key={key} className={`fm-pill is-${LABELS[key]?.tone || 'muted'}`} title={LABELS[key]?.tip}>
                {LABELS[key]?.text || key}
                {(key === 'steady' || key === 'jumpy') && profile.variability != null && ` · variability ${profile.variability}%`}
              </span>
            ))}
            <button type="button" className="fm-help" onClick={() => setTour(true)} aria-label="How the formulas work (guided tour)" title="How the formulas work">?</button>
          </div>

          {/* Automatic: the profile decides (2026-12-05, team). */}
          {data.autoOn && (
            <button
              type="button"
              role="option"
              aria-selected={isAuto}
              className={`fm-option fm-option-auto${isAuto ? ' is-on' : ''}`}
              data-fm="auto"
              onClick={() => canChoose && !isAuto && choose('auto')}
              disabled={!canChoose || isAuto || Boolean(busy)}
              title="Let the demand profile pick the formula (client's PDF)."
            >
              <span className="fm-option-name">
                Automatic (demand profile)
                {isAuto && <em>In use</em>}
              </span>
              <span className="fm-option-how">Uses: {profile.suggestedName || inUseName}</span>
              <span className="fm-option-nums" />
              {busy === 'auto' && <span className="fm-option-how">Saving…</span>}
            </button>
          )}
          <span className="fm-section-label">{canChoose ? 'Or pick a formula by hand (always wins)' : 'Formulas'}</span>

          {methods.filter((m) => m.key !== 'similar').map((m) => {
            const handOn = m.key === data.chosen;
            const autoOn = isAuto && m.key === inUseKey;
            const selectable = canChoose && m.available && !handOn;
            return (
              <button
                key={m.key}
                type="button"
                role="option"
                aria-selected={handOn}
                className={`fm-option${handOn || autoOn ? ' is-on' : ''}${m.available ? '' : ' is-off'}`}
                data-fm={m.key}
                onClick={() => selectable && choose(m.key)}
                disabled={!selectable || Boolean(busy)}
                title={m.available ? HOW[m.key] : m.reason}
              >
                <span className="fm-option-name">
                  {m.name}
                  {handOn && <em>In use · by hand</em>}
                  {autoOn && <em>In use · automatic</em>}
                  {!autoOn && !handOn && profile.suggested === m.key && <em className="is-suggested">Profile pick</em>}
                  {m.step && STEP_TAG[m.step] && <em className="is-muted" title={STEP_TAG[m.step].tip}>{STEP_TAG[m.step].text}</em>}
                </span>
                {!m.available && <span className="fm-option-how">{m.reason}</span>}
                <span className="fm-option-nums">
                  <b>{m.nextForecast != null ? Number(m.nextForecast).toLocaleString() : '—'}</b>
                </span>
                {busy === m.key && <span className="fm-option-how">Saving…</span>}
              </button>
            );
          })}

          {(isNew || data.chosen === 'similar') && (
            <div className="fm-similar" data-fm="similar">
              <span className="fm-option-name">Similar product × % <em className="is-muted">new products</em>{data.chosen === 'similar' && <em>In use</em>}</span>
              <div className="fm-similar-row">
                <input
                  type="search"
                  className="fm-similar-search"
                  value={similarQuery}
                  onChange={(e) => setSimilarQuery(e.target.value)}
                  placeholder="Search products…"
                  aria-label="Search the similar product list"
                  disabled={!canChoose}
                />
                <select value={similarId} onChange={(e) => setSimilarId(e.target.value)} disabled={!canChoose} aria-label="Similar product">
                  <option value="">Choose a similar product…</option>
                  {products
                    .filter((p) => p.id !== productId)
                    .filter((p) => !similarQuery.trim() || `${p.name} ${p.id} ${p.category || ''}`.toLowerCase().includes(similarQuery.trim().toLowerCase()) || p.id === similarId)
                    .slice(0, 200)
                    .map((p) => <option key={p.id} value={p.id}>{p.name} ({p.id})</option>)}
                </select>
                <span>×</span>
                <input type="number" min="1" max="1000" step="1" value={factor} onChange={(e) => setFactor(e.target.value)} disabled={!canChoose} aria-label="Factor in percent" />
                <span>%</span>
                {canChoose && (
                  <button type="button" className="fm-btn" onClick={() => choose('similar')} disabled={!similarId || Boolean(busy)}>
                    {busy === 'similar' ? 'Saving…' : 'Use this'}
                  </button>
                )}
              </div>
              {data.similar && <span className="fm-option-how">{data.similar.productName}’s forecast {Number(data.similar.base).toLocaleString()} × {data.similar.factorPct}% = <b>{Number(data.similar.forecast).toLocaleString()}</b></span>}
            </div>
          )}
        </div>
      )}
      {tour && <PageTour view="Forecast-Formula" onClose={() => setTour(false)} />}
      <PageToast message={error} type="error" onShown={() => setError('')} />
    </div>
  );
}
