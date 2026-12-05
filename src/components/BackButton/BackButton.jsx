import { ChevronLeft, ChevronRight } from 'lucide-react';
import './backButton.css';

/* ===== BACK / FORWARD BUTTONS (2026-12-03 Back — panel revision 1.1, Sir
   Pineda; 2026-12-05 team: "make it like back and forward buttons") =====
   A small ‹ › pair beside the page title, like a browser's.
   ‹ Back    = the tab the user came from (just as they left it), or the
               Dashboard when there is no earlier tab (the panel's request).
   › Forward = the tab they went back from (after using Back); greyed out
               when there is nothing ahead.
   landingPage.jsx decides where each one goes; this file is only the buttons. */
function BackButton({ onBack, targetName = 'Dashboard', canBack = true, onForward, forwardName = null }) {
  const backLabel = canBack ? `Back to ${targetName}` : 'Nothing to go back to';
  const forwardLabel = forwardName ? `Forward to ${forwardName}` : 'Nothing ahead';
  return (
    <div className="nav-buttons" role="group" aria-label="Page navigation">
      <button
        type="button"
        className="nav-button nav-back"
        onClick={onBack}
        disabled={!canBack}
        title={backLabel}
        aria-label={backLabel}
      >
        <ChevronLeft size={16} strokeWidth={2.5} aria-hidden="true" />
      </button>
      <span className="nav-divider" aria-hidden="true" />
      <button
        type="button"
        className="nav-button nav-forward"
        onClick={onForward}
        disabled={!forwardName}
        title={forwardLabel}
        aria-label={forwardLabel}
      >
        <ChevronRight size={16} strokeWidth={2.5} aria-hidden="true" />
      </button>
    </div>
  );
}

export default BackButton;
