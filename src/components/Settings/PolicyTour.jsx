import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, ChevronLeft, ChevronRight } from 'lucide-react';

/* ==========================================================================
   STOCK POLICY — PRODUCT TOUR (2026-12-05, team: "make it an interactive
   product tour when clicking Need help, remove the guide text")
   Opened from the "Need help" button. Each step lights up one part of the
   page (the rest is dimmed) and a small card explains it. Next / Back /
   arrow keys move, Esc or Skip closes. A step whose part is not on the page
   (e.g. Service level when no product uses Formula) is skipped.
   Screen only — nothing is saved.
   ========================================================================== */

const firstRow = (root) => root.querySelector('.s-policy-row');
const column = (headKey, cellSelector) => (root) => {
  const row = firstRow(root);
  return [root.querySelector(`[data-tour="${headKey}"]`), row?.querySelector(cellSelector)];
};

const STEPS = [
  {
    key: 'search',
    title: 'Find a product',
    body: 'Click the search icon and type a product name, brand, model, category or supplier.',
    targets: (root) => [root.querySelector('[data-tour="search"]')],
  },
  {
    key: 'filter',
    title: 'Filter and sort',
    body: 'Show only some products (edited, manual levels, no lead time, no sales…) and sort by name or by reorder point. The number on the right of each choice is how many products match.',
    targets: (root) => [root.querySelector('[data-tour="filter"]')],
  },
  {
    key: 'safety',
    title: 'Safety stock',
    body: 'Extra units kept for late deliveries or a busy week. Typed = your own number · Formula = worked out from past sales and the service level · Days = that many days of sales.',
    targets: column('col-safety', '.s-safety-cell'),
  },
  {
    key: 'service',
    title: 'Service level',
    body: 'Only for safety stock set to Formula: how sure the system should be that stock lasts until the delivery arrives. 95% = runs out in about 1 of 20 waits; 99% = about 1 of 100, but needs more extra units.',
    targets: (root) => [root.querySelector('[data-tour="service"]')],
  },
  {
    key: 'point',
    title: 'Reorder point and lead time',
    body: 'Reorder point = safety stock + daily sales × lead time. At or below it the product is Low and appears in the Reorder List. The small Lead box is the days from ordering to arrival — leave it blank to use the supplier’s lead time (shown in grey).',
    targets: column('col-point', '.s-policy-point'),
  },
  {
    key: 'status',
    title: 'Status levels',
    body: 'Formula: Low starts at the reorder point and Critical at the safety stock. Manual: type your own Low and Critical numbers. The coloured ranges show what each stock amount will be called.',
    targets: column('col-status', '.s-policy-status'),
  },
  {
    key: 'max',
    title: 'Maximum',
    body: 'Safety stock + daily sales × (lead time + days between purchases), or a number you type. Above it the product shows as Overstock.',
    targets: column('col-max', '.s-policy-max'),
  },
  {
    key: 'legend',
    title: 'Status colours',
    body: 'Green = Healthy, yellow = Low, red = Critical, white/blue = Overstock — the same colours used in Stock Control and Reports.',
    targets: (root) => [root.querySelector('[data-tour="legend"]')],
  },
  {
    key: 'reset',
    title: 'Reset a product',
    body: 'The red button puts that product back to the default safety stock and status levels.',
    targets: (root) => [firstRow(root)?.querySelector('.s-icon-btn')],
  },
  {
    key: 'apply',
    title: 'Apply your changes',
    body: 'Changed rows are marked "Edited". Nothing is saved until you click Apply Policy — then every page uses the new numbers. Discard undoes the changes.',
    targets: (root) => [root.querySelector('[data-tour="apply"]')],
  },
];

const PAD = 6;
const CARD_W = 320;

const visible = (el) => el && el.getClientRects().length > 0;

export default function PolicyTour({ rootRef, onClose }) {
  const [steps, setSteps] = useState([]);
  const [index, setIndex] = useState(0);
  const [box, setBox] = useState(null);
  const cardRef = useRef(null);
  const nextRef = useRef(null);

  // Keep only the steps whose part is on the page right now.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    setSteps(STEPS.filter((step) => step.targets(root).some(visible)));
  }, [rootRef]);

  const step = steps[index];

  const measure = useCallback(() => {
    const root = rootRef.current;
    if (!root || !step) return;
    const els = step.targets(root).filter(visible);
    if (!els.length) { setBox(null); return; }
    const rects = els.map((el) => el.getBoundingClientRect());
    const top = Math.min(...rects.map((r) => r.top));
    const left = Math.min(...rects.map((r) => r.left));
    const right = Math.max(...rects.map((r) => r.right));
    const bottom = Math.max(...rects.map((r) => r.bottom));
    setBox({ top: top - PAD, left: left - PAD, width: right - left + PAD * 2, height: bottom - top + PAD * 2 });
  }, [rootRef, step]);

  // Bring the part into view, then measure it.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || !step) return;
    const first = step.targets(root).find(visible);
    first?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
    measure();
    nextRef.current?.focus({ preventScroll: true });
  }, [rootRef, step, measure]);

  useEffect(() => {
    const update = () => measure();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [measure]);

  const last = index >= steps.length - 1;
  const next = useCallback(() => (last ? onClose() : setIndex((i) => i + 1)), [last, onClose]);
  const back = useCallback(() => setIndex((i) => Math.max(0, i - 1)), []);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); next(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); back(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [next, back, onClose]);

  if (!step) return null;

  // Card below the lit part when there is room, else above; kept on screen.
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const cardH = cardRef.current?.offsetHeight || 170;
  const width = Math.min(CARD_W, vw - 24);
  let cardTop = 12;
  let cardLeft = 12;
  let placement = 'center';
  if (box) {
    const below = box.top + box.height + 12;
    const above = box.top - 12 - cardH;
    if (below + cardH <= vh - 12) { cardTop = below; placement = 'below'; }
    else if (above >= 12) { cardTop = above; placement = 'above'; }
    else { cardTop = Math.max(12, Math.min(vh - cardH - 12, box.top + 12)); placement = 'inside'; }
    cardLeft = Math.max(12, Math.min(vw - width - 12, box.left + box.width / 2 - width / 2));
  } else {
    cardTop = vh / 2 - cardH / 2;
    cardLeft = vw / 2 - width / 2;
  }

  return createPortal(
    <div className="sp-tour" role="presentation">
      {/* Click on the dimmed area closes the tour. */}
      <div className="sp-tour-catch" onClick={onClose} aria-hidden="true" />
      {box && (
        <div
          className="sp-tour-spot"
          style={{ top: box.top, left: box.left, width: box.width, height: box.height }}
          aria-hidden="true"
        />
      )}
      <div
        ref={cardRef}
        className={`sp-tour-card is-${placement}`}
        style={{ top: cardTop, left: cardLeft, width }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="sp-tour-title"
        aria-describedby="sp-tour-body"
      >
        <div className="sp-tour-head">
          <span className="sp-tour-step">Step {index + 1} of {steps.length}</span>
          <button type="button" className="sp-tour-close" onClick={onClose} aria-label="Close the tour">
            <X size={14} aria-hidden="true" />
          </button>
        </div>
        <h4 id="sp-tour-title">{step.title}</h4>
        <p id="sp-tour-body">{step.body}</p>
        <div className="sp-tour-dots" aria-hidden="true">
          {steps.map((item, i) => <i key={item.key} className={i === index ? 'is-on' : i < index ? 'is-done' : ''} />)}
        </div>
        <div className="sp-tour-actions">
          <button type="button" className="sp-tour-skip" onClick={onClose}>{last ? 'Close' : 'Skip tour'}</button>
          <span className="sp-tour-nav">
            <button type="button" className="sp-tour-back" onClick={back} disabled={index === 0}>
              <ChevronLeft size={14} aria-hidden="true" /> Back
            </button>
            <button type="button" ref={nextRef} className="sp-tour-next" onClick={next}>
              {last ? 'Done' : <>Next <ChevronRight size={14} aria-hidden="true" /></>}
            </button>
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
