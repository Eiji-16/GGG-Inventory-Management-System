import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Calculator, X } from 'lucide-react';
import AutoCalculator from './autoCal';

/* ===== ECONOMIC ORDER QUANTITY POP-UP (2026-12-05, team) =====
   The calculator no longer has its own tab in Forecasting. Every place that
   asks for it — Reorder List "Calculate Now", Stock Control's shortcut and
   Forecasting's "Compute Order Quantity" — opens this pop-up on top of the
   page the user is on (landingPage.jsx keeps one for the whole app).
   request = the same handoff object the tab used to get
             (forecast-eoq from the forecast, or productId + annualDemand).
   Same calculator, same formula, same saving / History / export rules. */
export default function CalculatorModal({
  request,
  onClose,
  currentUser = '',
  currentUserId = '',
  safetyStock,
  catalogRevision = 0,
  allowSaveCosts = true,
  canViewHistory = true,
  canExport = true,
}) {
  const [headerSlot, setHeaderSlot] = useState(null);
  const productId = request?.productId ? String(request.productId) : '';
  const productName = request?.productName || request?.product || '';

  // Esc closes the pop-up — but not while the calculator's own result /
  // History window is open on top (Esc closes that one first).
  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('.ac-modal-overlay')) return;
      onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div
      className="ac-popup-overlay"
      role="presentation"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}
    >
      <section className="ac-popup" role="dialog" aria-modal="true" aria-labelledby="ac-popup-title">
        <header className="ac-popup-head">
          <span className="ac-popup-icon" aria-hidden="true"><Calculator size={16} /></span>
          <div className="ac-popup-titles">
            <h2 id="ac-popup-title">Economic Order Quantity</h2>
            {productName && <p title={productName}>{productName}{productId ? ` · ${productId}` : ''}</p>}
          </div>
          <div className="ac-popup-slot" ref={setHeaderSlot} />
          {/* Same close button as the calculator's result / History windows. */}
          <button type="button" className="ac-modal-close" onClick={onClose} aria-label="Close the calculator">
            <X size={14} aria-hidden="true" />
          </button>
        </header>
        <div className="ac-popup-body">
          <AutoCalculator
            /* With a product the calculator follows it (no product dropdown);
               without one it shows its own product dropdown. */
            embedded={Boolean(productId)}
            productId={productId}
            headerSlot={headerSlot}
            handoff={request}
            onClearHandoff={() => {}}
            currentUser={currentUser}
            currentUserId={currentUserId}
            {...(safetyStock ? { safetyStock } : {})}
            catalogRevision={catalogRevision}
            allowSaveCosts={allowSaveCosts}
            canViewHistory={canViewHistory}
            canExport={canExport}
            canOpenForecasting={false}
          />
        </div>
      </section>
    </div>,
    document.body,
  );
}
