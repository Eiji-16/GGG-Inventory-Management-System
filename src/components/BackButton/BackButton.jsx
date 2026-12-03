import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft } from 'lucide-react';
import './backButton.css';

/* ===== BACK TAB (2026-12-03, panel revision 1.1 — Sir Pineda) =====
   The only Back button of the system (team decision: no header button).
   It always goes back to the Dashboard and is hidden on the Dashboard.

   Laptops: a small "<" tab in the empty space of the sidebar that grows out
   of the big inner page panel (.main-wrapper). The tab is painted with the
   panel's own background (lined up with it, so even gradients continue) and
   the panel's border runs around it, so tab and panel are one piece with
   smooth curves where they meet. It grows out of the panel when it appears.
   Phones (no sidebar): the same tab on the left edge of the screen. */

const BODY = 26;              // width of the round part of the tab
const TALL = 80;              // normal tab height
const SHORT = 58;             // tab height when the empty space is small
const LAPTOP = '(min-width: 821px)';

/* Tab outline. The tab joins the panel at x = w (or x = 0 when mirrored for
   phones); the flares are long, smooth curves so the join looks liquid. */
function tabPath(w, h, { closed = false, mirror = false, open = true } = {}) {
  const X = (x) => (closed ? w : x);              // closed = flat against the panel
  const pts = (x) => (mirror ? w - X(x) : X(x));
  const f = 13;                                     // flare height
  const top = f;
  const bottom = h - f;
  const d = [
    `M${pts(w)} 0`,
    `C${pts(w)} ${f * 0.62} ${pts(w - 5)} ${top} ${pts(w - 13)} ${top}`,
    `H${pts(13)}`,
    `C${pts(6)} ${top} ${pts(2)} ${top + 4} ${pts(2)} ${top + 11}`,
    `V${bottom - 11}`,
    `C${pts(2)} ${bottom - 4} ${pts(6)} ${bottom} ${pts(13)} ${bottom}`,
    `H${pts(w - 13)}`,
    `C${pts(w - 5)} ${bottom} ${pts(w)} ${h - f * 0.62} ${pts(w)} ${h}`,
  ];
  return open ? d.join('') : `${d.join('')}Z`;
}
const clipOf = (d) => `path('${d}Z')`;

export function BackTab({ visible, viewKey, onBack, label = 'Back to Dashboard' }) {
  const zoneRef = useRef(null);
  const [laptop, setLaptop] = useState(() => typeof window === 'undefined' || window.matchMedia(LAPTOP).matches);
  const [look, setLook] = useState(null);   // null until measured

  const measure = useCallback(() => {
    const isLaptop = window.matchMedia(LAPTOP).matches;
    setLaptop(isLaptop);
    const zone = zoneRef.current;
    const panel = document.querySelector('.main-wrapper');
    if (!isLaptop || !zone || !panel) return;
    const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    const zoneRect = zone.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    const style = getComputedStyle(panel);
    const borderLeft = parseFloat(style.borderLeftWidth) || 0;
    const borderTop = parseFloat(style.borderTopWidth) || 0;
    const borderRight = parseFloat(style.borderRightWidth) || 0;
    const borderBottom = parseFloat(style.borderBottomWidth) || 0;
    const height = zone.clientHeight >= TALL + 16 ? TALL : SHORT;
    // The tab reaches from the sidebar edge over the panel's border.
    const reach = Math.max(0, (panelRect.left - zoneRect.right) / zoom + borderLeft);
    const width = BODY + reach;
    const tabLeft = zoneRect.right / zoom + reach - width;            // CSS px
    const tabTop = (zoneRect.top + zoneRect.height / 2) / zoom - height / 2;
    setLook({
      height,
      reach,
      width,
      // The panel's own text colour for the arrow (the sidebar uses light text).
      color: style.color,
      outline: borderLeft ? style.borderLeftColor : '',
      outlineWidth: borderLeft,
      // The panel's own background, lined up with the panel.
      background: {
        backgroundColor: style.backgroundColor,
        backgroundImage: style.backgroundImage,
        backgroundRepeat: 'no-repeat',
        backgroundSize: `${panelRect.width / zoom - borderLeft - borderRight}px ${panelRect.height / zoom - borderTop - borderBottom}px`,
        backgroundPosition: `${panelRect.left / zoom + borderLeft - tabLeft}px ${panelRect.top / zoom + borderTop - tabTop}px`,
      },
    });
  }, []);

  // Measure on every page change, and again once the page has settled.
  useLayoutEffect(() => {
    measure();
    const timers = [150, 600].map((ms) => window.setTimeout(measure, ms));
    return () => timers.forEach(window.clearTimeout);
  }, [measure, viewKey, visible]);

  // …and when the window, the page scroll, the font size or the theme changes.
  useEffect(() => {
    let frame = 0;
    const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    const afterFade = () => { soon(); window.setTimeout(measure, 450); };   // themes fade for 0.4s
    const sizeWatch = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(soon) : null;
    if (zoneRef.current) sizeWatch?.observe(zoneRef.current);
    const panel = document.querySelector('.main-wrapper');
    if (panel) sizeWatch?.observe(panel);
    const themeWatch = new MutationObserver(afterFade);
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style', 'class'] });
    window.addEventListener('resize', soon);
    window.addEventListener('scroll', soon, true);
    return () => {
      cancelAnimationFrame(frame);
      sizeWatch?.disconnect();
      themeWatch.disconnect();
      window.removeEventListener('resize', soon);
      window.removeEventListener('scroll', soon, true);
    };
  }, [measure]);

  const laptopTab = visible && laptop && look && (
    <button
      type="button"
      className="back-tab"
      style={{
        width: look.width,
        height: look.height,
        marginRight: -look.reach,
        color: look.color,
        '--tab-open': clipOf(tabPath(look.width, look.height, { open: false })),
        '--tab-closed': clipOf(tabPath(look.width, look.height, { open: false, closed: true })),
      }}
      onClick={onBack}
      title={label}
      aria-label={label}
    >
      <span className="back-tab-fill" style={look.background} aria-hidden="true" />
      {look.outline && (
        <svg className="back-tab-outline" width={look.width} height={look.height} viewBox={`0 0 ${look.width} ${look.height}`} aria-hidden="true" focusable="false">
          <path d={tabPath(look.width, look.height)} style={{ stroke: look.outline, strokeWidth: look.outlineWidth }} />
        </svg>
      )}
      <ChevronLeft size={16} strokeWidth={2.3} className="back-tab-icon" aria-hidden="true" />
    </button>
  );

  return (
    <>
      <div className="sidebar-back-zone" ref={zoneRef}>{laptopTab}</div>
      {visible && !laptop && createPortal(
        <button
          type="button"
          className="back-tab back-tab-phone"
          style={{
            width: BODY,
            height: SHORT,
            '--tab-open': clipOf(tabPath(BODY, SHORT, { open: false, mirror: true })),
            '--tab-closed': clipOf(tabPath(BODY, SHORT, { open: false, mirror: true, closed: true })),
          }}
          onClick={onBack}
          title={label}
          aria-label={label}
        >
          <span className="back-tab-fill" aria-hidden="true" />
          <ChevronLeft size={16} strokeWidth={2.3} className="back-tab-icon" aria-hidden="true" />
        </button>,
        document.body,
      )}
    </>
  );
}

export default BackTab;
