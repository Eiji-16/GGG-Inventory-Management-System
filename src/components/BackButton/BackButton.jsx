import { ArrowLeft } from 'lucide-react';
import './backButton.css';

/* ===== BACK BUTTON (2026-12-03, panel revision 1.1 — Sir Pineda) =====
   One shared button, shown in the page header of every tab except the
   Dashboard. Team decision: it always goes back to the Dashboard.
   Laptops show the arrow + text; phones show only the arrow (the text stays
   as the button's name for screen readers and the hover tip). */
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

export default BackButton;
