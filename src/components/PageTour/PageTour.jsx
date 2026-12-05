import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, ChevronLeft, ChevronRight } from 'lucide-react';
import { TOUR_STEPS, isVisible } from './pageTourSteps';
import './pageTour.css';

/* ==========================================================================
   PAGE TOUR — "Need help" (2026-12-05, team: same help guide as the Stock
   Policy page, on every tab). Opened from the "Need help" button in the top
   bar. Each step lights up one part of the page (the rest is dimmed) and a
   small card explains it. Next / Back / ← → keys move; Esc, Skip or a click
   on the dimmed area closes. A step whose part is not on screen right now
   (hidden for this role, empty list, other tab) is skipped.
   Steps per page: pageTourSteps.js. Screen only — nothing is saved.
   ========================================================================== */

const PAD = 6;
const CARD_W = 330;

const asList = (value) => (Array.isArray(value) ? value : [value]).filter(isVisible);

export default function PageTour({ view, onClose }) {
  const [steps, setSteps] = useState([]);
  const [index, setIndex] = useState(0);
  const [box, setBox] = useState(null);
  const [cardH, setCardH] = useState(180);
  const cardRef = useRef(null);
  const nextRef = useRef(null);

  // Keep only the steps whose part is on the page right now.
  useEffect(() => {
    const all = TOUR_STEPS[view] || [];
    setSteps(all.filter((step) => asList(step.target()).length > 0));
    setIndex(0);
  }, [view]);

  const step = steps[index];

  const measure = useCallback(() => {
    if (!step) return;
    const els = asList(step.target());
    if (!els.length) { setBox(null); return; }
    const rects = els.map((el) => el.getBoundingClientRect());
    const top = Math.min(...rects.map((r) => r.top));
    const left = Math.min(...rects.map((r) => r.left));
    const right = Math.max(...rects.map((r) => r.right));
    const bottom = Math.max(...rects.map((r) => r.bottom));
    setBox({ top: top - PAD, left: left - PAD, width: right - left + PAD * 2, height: bottom - top + PAD * 2 });
  }, [step]);

  // Bring the part into view, then measure it.
  useLayoutEffect(() => {
    if (!step) return;
    const first = asList(step.target())[0];
    first?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
    measure();
    nextRef.current?.focus({ preventScroll: true });
  }, [step, measure]);

  useLayoutEffect(() => {
    if (cardRef.current) setCardH(cardRef.current.offsetHeight);
  }, [step, box]);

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

  // Nothing of this page is on screen (e.g. still loading).
  if (!step) {
    return createPortal(
      <div className="pt-tour" role="presentation">
        <div className="pt-tour-catch is-dim" onClick={onClose} aria-hidden="true" />
        <div className="pt-tour-card is-center" role="dialog" aria-modal="true" aria-labelledby="pt-tour-title">
          <h4 id="pt-tour-title">Nothing to show yet</h4>
          <p>This page is still loading or has nothing on screen to explain. Try again in a moment.</p>
          <div className="pt-tour-actions"><span /><button type="button" className="pt-tour-next" onClick={onClose}>Close</button></div>
        </div>
      </div>,
      document.body,
    );
  }

  // Card below the lit part when there is room, else above, else inside; kept on screen.
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const width = Math.min(CARD_W, vw - 24);
  let cardTop;
  let cardLeft;
  if (box) {
    const below = box.top + box.height + 12;
    const above = box.top - 12 - cardH;
    if (below + cardH <= vh - 12) cardTop = below;
    else if (above >= 12) cardTop = above;
    else cardTop = Math.max(12, Math.min(vh - cardH - 12, box.top + 12));
    cardLeft = Math.max(12, Math.min(vw - width - 12, box.left + box.width / 2 - width / 2));
  } else {
    cardTop = vh / 2 - cardH / 2;
    cardLeft = vw / 2 - width / 2;
  }

  return createPortal(
    <div className="pt-tour" role="presentation">
      <div className="pt-tour-catch" onClick={onClose} aria-hidden="true" />
      {box && (
        <div className="pt-tour-spot" style={{ top: box.top, left: box.left, width: box.width, height: box.height }} aria-hidden="true" />
      )}
      <div
        ref={cardRef}
        className="pt-tour-card"
        style={{ top: cardTop, left: cardLeft, width }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pt-tour-title"
        aria-describedby="pt-tour-body"
      >
        <div className="pt-tour-head">
          <span className="pt-tour-step">Step {index + 1} of {steps.length}</span>
          <button type="button" className="pt-tour-close" onClick={onClose} aria-label="Close the tour">
            <X size={14} aria-hidden="true" />
          </button>
        </div>
        <h4 id="pt-tour-title">{step.title}</h4>
        <p id="pt-tour-body">{step.body}</p>
        <div className="pt-tour-dots" aria-hidden="true">
          {steps.map((item, i) => <i key={item.title} className={i === index ? 'is-on' : i < index ? 'is-done' : ''} />)}
        </div>
        <div className="pt-tour-actions">
          <button type="button" className="pt-tour-skip" onClick={onClose}>{last ? 'Close' : 'Skip tour'}</button>
          <span className="pt-tour-nav">
            <button type="button" className="pt-tour-back" onClick={back} disabled={index === 0}>
              <ChevronLeft size={14} aria-hidden="true" /> Back
            </button>
            <button type="button" ref={nextRef} className="pt-tour-next" onClick={next}>
              {last ? 'Done' : <>Next <ChevronRight size={14} aria-hidden="true" /></>}
            </button>
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
