import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft } from 'lucide-react';
import './backButton.css';

/* ===== BACK TAB (2026-12-03, panel revision 1.1 — Sir Pineda) =====
   The only Back button of the system (team decision: no header button).
   It always goes back to the Dashboard and is hidden on the Dashboard.

   Laptops: a small "<" tab in the empty space of the sidebar. It reaches
   across to the page's card on the right and takes that card's own colour
   and border, so the tab looks like part of the card (no line between them).
   The empty space always keeps room for it (the page list scrolls on very
   short windows); a shorter tab is used when the room is small.
   Phones (no sidebar): the same tab, stuck to the left edge of the screen. */

const BODY = 24;              // tab width without the reach to the card
const TALL = 80;              // normal tab height
const SHORT = 56;             // tab height when the empty space is small
const LAPTOP = '(min-width: 821px)';

/* The tab outline: rounded on the left, soft curves where it meets the card
   on the right (x = w). */
const tabPath = (w, h) => `M${w} 0C${w} 7 ${w - 4} 11 ${w - 11} 11H12C6 11 2 15 2 21V${h - 21}`
  + `C2 ${h - 15} 6 ${h - 11} 12 ${h - 11}H${w - 11}C${w - 4} ${h - 11} ${w} ${h - 7} ${w} ${h}`;

const isSolid = (color) => {
  const match = String(color).match(/rgba?\(([^)]+)\)/);
  if (!match) return false;
  const parts = match[1].split(/[\s,/]+/).filter(Boolean);
  return parts.length < 4 || Number(parts[3]) >= 0.95;
};

/* The page card just right of the tab (its colour, border and left edge):
   the outermost box with a plain colour that starts at the page's left edge
   and covers the tab from top to bottom — the card, not a row inside it. */
function cardBeside(zone, content, y, half) {
  const left = content.getBoundingClientRect().left;
  const hits = document.elementsFromPoint(left + 2, y).filter((el) => !zone.contains(el));
  let found = null;
  for (let el = hits[0]; el && el !== content && el !== document.body; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (style.position === 'fixed') return null;   // a pop-up is open over the page
    if (style.backgroundImage !== 'none' || !isSolid(style.backgroundColor)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.left >= left - 1 && rect.left <= left + 24 && rect.top < y - half && rect.bottom > y + half) {
      found = { rect, style };
    }
  }
  return found;
}

export function BackTab({ visible, viewKey, onBack, label = 'Back to Dashboard' }) {
  const zoneRef = useRef(null);
  const [laptop, setLaptop] = useState(() => typeof window === 'undefined' || window.matchMedia(LAPTOP).matches);
  const [look, setLook] = useState({ height: TALL, reach: 0, fill: '', stroke: '', strokeWidth: 0 });

  const measure = useCallback(() => {
    const zone = zoneRef.current;
    const content = document.querySelector('.main-content-window');
    const isLaptop = window.matchMedia(LAPTOP).matches;
    setLaptop(isLaptop);
    if (!isLaptop || !zone || !content) return;
    const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    const zoneRect = zone.getBoundingClientRect();
    const height = zone.clientHeight >= TALL + 16 ? TALL : SHORT;
    const middle = zoneRect.top + zoneRect.height / 2;
    const half = (height / 2) * zoom;
    const card = cardBeside(zone, content, middle, half);
    if (card) {
      const border = parseFloat(card.style.borderLeftWidth) || 0;
      const reach = (card.rect.left - zoneRect.right) / zoom + border;
      if (reach >= 0 && reach < 80) {
        setLook({ height, reach, fill: card.style.backgroundColor, stroke: border ? card.style.borderLeftColor : '', strokeWidth: border });
        return;
      }
    }
    // No plain card beside it (e.g. a gap between cards): a tab on its own.
    setLook({ height, reach: 0, fill: '', stroke: '', strokeWidth: 0 });
  }, []);

  // Measure on every page change (and again once the page has drawn its cards).
  useLayoutEffect(() => {
    measure();
    const timers = [120, 450, 1200].map((ms) => window.setTimeout(measure, ms));
    return () => timers.forEach(window.clearTimeout);
  }, [measure, viewKey, visible]);

  // …and when the window, the page scroll, the font size or the theme changes.
  useEffect(() => {
    let frame = 0;
    const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    const laterToo = () => { soon(); window.setTimeout(measure, 450); };   // after the theme fade
    const resizeWatch = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(soon) : null;
    if (zoneRef.current) resizeWatch?.observe(zoneRef.current);
    const themeWatch = new MutationObserver(laterToo);
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style', 'class'] });
    window.addEventListener('resize', soon);
    window.addEventListener('scroll', soon, true);
    // Pop-ups open and close with clicks and keys: look again afterwards.
    window.addEventListener('click', laterToo, true);
    window.addEventListener('keyup', laterToo, true);
    return () => {
      cancelAnimationFrame(frame);
      resizeWatch?.disconnect();
      themeWatch.disconnect();
      window.removeEventListener('resize', soon);
      window.removeEventListener('scroll', soon, true);
      window.removeEventListener('click', laterToo, true);
      window.removeEventListener('keyup', laterToo, true);
    };
  }, [measure]);

  const width = BODY + look.reach;
  const shape = (w, h, merged) => (
    <svg className="back-tab-shape" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true" focusable="false">
      <path d={`${tabPath(w, h)}Z`} style={merged ? { fill: look.fill } : undefined} />
      {merged && look.stroke && (
        <path className="back-tab-outline" d={tabPath(w, h)} style={{ stroke: look.stroke, strokeWidth: look.strokeWidth }} />
      )}
    </svg>
  );

  return (
    <>
      <div className="sidebar-back-zone" ref={zoneRef}>
        {visible && laptop && (
          <button
            type="button"
            className={`back-tab${look.fill ? ' is-merged' : ''}`}
            style={{ width, height: look.height, marginRight: -look.reach }}
            onClick={onBack}
            title={label}
            aria-label={label}
          >
            {shape(width, look.height, Boolean(look.fill))}
            <ChevronLeft size={16} strokeWidth={2.2} className="back-tab-icon" aria-hidden="true" />
          </button>
        )}
      </div>
      {visible && !laptop && createPortal(
        <button type="button" className="back-tab back-tab-phone" onClick={onBack} title={label} aria-label={label}>
          {shape(BODY, SHORT, false)}
          <ChevronLeft size={16} strokeWidth={2.2} className="back-tab-icon" aria-hidden="true" />
        </button>,
        document.body,
      )}
    </>
  );
}

export default BackTab;
