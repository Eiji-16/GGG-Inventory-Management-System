import { ChevronLeft } from 'lucide-react';
import './backButton.css';

/* ===== BACK BUTTON (2026-12-03, panel revision 1.1 — Sir Pineda) =====
   A dedicated Back button beside the page title, on every tab except the
   Dashboard. It goes back to the tab the user came from (Stock Control →
   Forecasting → Back = Stock Control, just as they left it), or to the
   Dashboard when there is no earlier tab. landingPage.jsx decides where it
   goes; this file is only the button. Same soft look as the Reports export
   button: small square, theme-colour glow on hover, springy press. */
function BackButton({ onBack, targetName = 'Dashboard' }) {
  const label = `Back to ${targetName}`;
  return (
    <button type="button" className="back-button" onClick={onBack} title={label} aria-label={label}>
      <ChevronLeft size={17} strokeWidth={2.3} aria-hidden="true" />
    </button>
  );
}

export default BackButton;
