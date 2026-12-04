import React, { useEffect, useRef, useState } from 'react';
import apiFetch from '../../apiFetch';
import { PageToast } from '../../utils/toast';

/* ===== FORMULA DROPDOWN (2026-12-04, Phase 9 — professor's PDF) =====
   Sits beside the product search (team: "a drop down beside the search bar
   on what formula it is using"). The button shows the method in use; the
   menu compares every method on the last months (average error, next
   forecast, Most accurate, Suggested from the demand profile) and lets an
   Admin / Super Admin switch. Everything is worked out on the server
   (SalesForecastService::methodComparison); this only shows it.
   Weighted Moving Average stays the default for every product. */

const LABELS = {
  steady: { text: 'Steady', tone: 'good', tip: 'Variability under 25%: sales stay close to their average.' },
  jumpy: { text: 'Jumpy', tone: 'info', tip: 'Variability 25% or more: sales jump around their average.' },
  trending_up: { text: 'Trending up', tone: 'good', tip: 'Each of the last 3 months sold more than the month before.' },
  trending_down: { text: 'Trending down', tone: 'warn', tip: 'Each of the last 3 months sold less than the month before.' },
  seasonal: { text: 'Seasonal', tone: 'info', tip: 'Some calendar months sell at least 25% above or below the average month.' },
  new: { text: 'New', tone: 'muted', tip: 'Under 3 months of sales.' },
};
const HOW = {
  wma: 'last 3 months, weights 1-2-3',
  smoothing: '0.3 × latest month + 0.7 × previous forecast',
  regression: 'straight trend line through all months',
  seasonal: 'last 12 months × that month’s season factor',
  similar: 'a similar product’s forecast × %',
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
    const onDown = (event) => { if (boxRef.current && !boxRef.current.contains(event.target)) setOpen(false); };
    const onKey = (event) => { if (event.key === 'Escape') setOpen(false); };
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
  const inUse = methods.find((m) => m.key === data?.chosen) || methods[0];
  const profile = data?.profile || {};
  const isNew = data ? data.dataPoints < 3 : false;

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
        title={data ? `Forecast formula in use for this product${data.mostAccurate && data.mostAccurate !== data.chosen ? ' — another formula is more accurate, open to compare' : ''}` : 'Loading…'}
      >
        <span>{data ? inUse?.name : 'Loading…'}</span>
        {data?.mostAccurate && data.mostAccurate !== data.chosen && <i className="fm-dot" aria-label="A more accurate formula is available" />}
        <span className="fm-caret" aria-hidden="true">▾</span>
      </button>

      {open && data && (
        <div className="fm-menu" role="listbox" aria-label="Forecast formulas">
          {data.fallback && <p className="fm-note"><b>{data.fallback.note}</b></p>}
          <div className="fm-profile">
            {(profile.labels || []).map((key) => (
              <span key={key} className={`fm-pill is-${LABELS[key]?.tone || 'muted'}`} title={LABELS[key]?.tip}>
                {LABELS[key]?.text || key}
                {(key === 'steady' || key === 'jumpy') && profile.variability != null && ` · variability ${profile.variability}%`}
              </span>
            ))}
            <span className="fm-why" title="Variability = average distance of each month from the average, as a % of the average (professor's PDF).">{profile.reason}</span>
          </div>

          {methods.filter((m) => m.key !== 'similar').map((m) => {
            const selectable = canChoose && m.available && m.key !== data.chosen;
            return (
              <button
                key={m.key}
                type="button"
                role="option"
                aria-selected={m.key === data.chosen}
                className={`fm-option${m.key === data.chosen ? ' is-on' : ''}${m.available ? '' : ' is-off'}`}
                onClick={() => selectable && choose(m.key)}
                disabled={!selectable || Boolean(busy)}
                title={m.available ? HOW[m.key] : m.reason}
              >
                <span className="fm-option-name">
                  {m.name}
                  {m.key === data.chosen && <em>In use</em>}
                  {data.mostAccurate === m.key && <em className="is-best">Most accurate</em>}
                  {profile.suggested === m.key && <em className="is-suggested">Suggested</em>}
                  {m.key === 'wma' && <em className="is-muted">default</em>}
                </span>
                <span className="fm-option-how">{m.available ? HOW[m.key] : m.reason}</span>
                <span className="fm-option-nums">
                  <span>{m.averageError != null ? `${m.averageError}% error` : '— error'}</span>
                  <b>{m.nextForecast != null ? Number(m.nextForecast).toLocaleString() : '—'}</b>
                </span>
                {busy === m.key && <span className="fm-option-how">Saving…</span>}
              </button>
            );
          })}

          {(isNew || data.chosen === 'similar') && (
            <div className="fm-similar">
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
          <p className="fm-cap">
            Average error = average of |actual − forecast| ÷ actual, testing each formula on the last months. {canChoose ? 'The formula you pick is saved for this product and used everywhere (Calculate Now, annual demand, Dashboard, Reports).' : 'An Admin or the Super Admin can change the formula.'}
          </p>
        </div>
      )}
      <PageToast message={error} type="error" onShown={() => setError('')} />
    </div>
  );
}
