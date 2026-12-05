import React, { useEffect, useRef, useState } from 'react';
import apiFetch from '../../apiFetch';
import { PageToast } from '../../utils/toast';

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
   profile. "How profiles are decided" lists the server's rules. */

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
  const isAuto = data?.chosen === 'auto';
  const inUseKey = data?.inUse || 'wma';
  const inUseName = data?.inUseName || methods.find((m) => m.key === inUseKey)?.name || 'Weighted Moving Average';
  const profile = data?.profile || {};
  const isNew = data ? data.dataPoints < 3 : false;
  const [showRules, setShowRules] = useState(false);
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
          {data.fallback && <p className="fm-note"><b>{data.fallback.note}</b></p>}
          <div className="fm-profile">
            {(profile.labels || []).map((key) => (
              <span key={key} className={`fm-pill is-${LABELS[key]?.tone || 'muted'}`} title={LABELS[key]?.tip}>
                {LABELS[key]?.text || key}
                {(key === 'steady' || key === 'jumpy') && profile.variability != null && ` · variability ${profile.variability}%`}
              </span>
            ))}
            <span className="fm-why" title="Variability = average distance of each month from the average, as a % of the average (client's PDF: MADP).">{profile.reason}</span>
          </div>

          {/* Automatic: the profile decides (2026-12-05, team). */}
          {data.autoOn && (
            <button
              type="button"
              role="option"
              aria-selected={isAuto}
              className={`fm-option fm-option-auto${isAuto ? ' is-on' : ''}`}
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
                onClick={() => selectable && choose(m.key)}
                disabled={!selectable || Boolean(busy)}
                title={m.available ? HOW[m.key] : m.reason}
              >
                <span className="fm-option-name">
                  {m.name}
                  {handOn && <em>In use · by hand</em>}
                  {autoOn && <em>In use · automatic</em>}
                  {!autoOn && !handOn && profile.suggested === m.key && <em className="is-suggested">Profile pick</em>}
                </span>
                <span className="fm-option-how">{m.available ? HOW[m.key] : m.reason}</span>
                <span className="fm-option-nums">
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
          <button type="button" className="fm-rules-toggle" onClick={() => setShowRules((v) => !v)} aria-expanded={showRules}>
            {showRules ? '▾' : '▸'} How profiles are decided
          </button>
          {showRules && (
            <ul className="fm-rules">
              {(data.rules || []).map((rule) => (
                <li key={rule.label}><b>{rule.label}</b> — {rule.rule} <span>→ {rule.formula}</span></li>
              ))}
              <li className="fm-rules-note">Checked in this order: New → Seasonal → Trending → Steady / Jumpy. Variability = average distance of each month from the average, as a % of the average. Seasonal events are added on top of every formula.</li>
            </ul>
          )}
          <p className="fm-cap">
            {canChoose ? 'The formula in use is saved for this product and used everywhere (Calculate Now, annual demand, Dashboard, Reports).' : 'An Admin or the Super Admin can pick a formula by hand.'}
          </p>
        </div>
      )}
      <PageToast message={error} type="error" onShown={() => setError('')} />
    </div>
  );
}
