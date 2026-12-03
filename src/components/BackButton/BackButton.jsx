import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronLeft } from 'lucide-react';
import './backButton.css';

/* ===== BACK BUTTON (2026-12-03, panel revision 1.1 — Sir Pineda) =====
   Team decision: Back always goes to the Dashboard.
   Two looks, one behaviour:
   - BackTab: a small "<" tab in the empty space of the sidebar (laptops).
   - BackButton: the small button in the page header, used on phones and
     whenever the sidebar has no empty space for the tab (short windows). */

const TAB_ROOM = 96;   // px of empty sidebar space the tab needs (tab is 80 px tall)

function BackButton({ onBack, label = 'Back to Dashboard' }) {
  return (
    <button
      type="button"
      className="back-button"
      onClick={onBack}
      title={label}
      aria-label={label}
    >
      <ArrowLeft size={15} aria-hidden="true" />
      <span className="back-button-text">{label}</span>
    </button>
  );
}

/* The tab fills the sidebar's empty space and sits at its right edge, in the
   middle. It tells the page (onFitChange) whether it fits, so the header
   button can show instead when it doesn't. */
export function BackTab({ onBack, onFitChange, label = 'Back to Dashboard' }) {
  const zoneRef = useRef(null);
  const [fits, setFits] = useState(false);

  useLayoutEffect(() => {
    const zone = zoneRef.current;
    if (!zone) return undefined;
    const laptop = window.matchMedia('(min-width: 821px)');
    const check = () => setFits(laptop.matches && zone.clientHeight >= TAB_ROOM);
    check();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(check) : null;
    observer?.observe(zone);
    laptop.addEventListener?.('change', check);
    window.addEventListener('resize', check);
    return () => {
      observer?.disconnect();
      laptop.removeEventListener?.('change', check);
      window.removeEventListener('resize', check);
    };
  }, []);

  useLayoutEffect(() => { onFitChange?.(fits); }, [fits, onFitChange]);
  useEffect(() => () => onFitChange?.(false), [onFitChange]);

  return (
    <div className="sidebar-back-zone" ref={zoneRef}>
      {fits && (
        <button type="button" className="back-tab" onClick={onBack} title={label} aria-label={label}>
          <span className="back-tab-shape" aria-hidden="true" />
          <ChevronLeft size={16} strokeWidth={2.2} className="back-tab-icon" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export default BackButton;
