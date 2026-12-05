import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { PackageCheck, Undo2, X } from 'lucide-react';
import apiFetch from '../../apiFetch';
import { PageToast } from '../../utils/toast';
import { useCurrency } from '../../CurrencyContext';
import { usePagedRows, RowsFooter } from '../RowsPicker/RowsPicker';

/* ===== DELIVERIES (2026-12-05, Sir Lester "when the product arrived" +
   Purchase Order Tracking; team: a tabulated history like Stock Control, with Undo) =====
   Two views, picked in the Reorder List toolbar:
   Received = every arrival (Stock In), newest first: when it arrived, qty,
              unit price, requested / how many days it took (when it came from
              a Restock Report), who received it, proof photo, and Undo.
              Undo has no time limit; it is off only when the units were
              already sold or used. An undone delivery stays listed, struck through.
   Incoming = what is still on the way (saved Restock Report lines).
   New arrivals (since this user last read them) are highlighted; clicking a
   row marks it read (same per-user read state as Stock Control → History).
   Server: GET /api/deliveries, POST /api/deliveries/{id}/undo. */

const dayText = (key) => (key
  ? new Date(`${key}T00:00:00`).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' })
  : '—');
const shortDay = (key) => (key
  ? new Date(`${key}T00:00:00`).toLocaleDateString('en-PH', { month: 'short', day: 'numeric' })
  : '—');
const timeText = (iso) => {
  const date = iso ? new Date(iso) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' }) : '';
};

export default function Deliveries({
  tab = 'received',
  query = '',
  incomingRows = [],
  catalogRevision = 0,
  footerSlot = null,
  canUndo = false,
  canReceive = false,
  canCancel = false,
  onReceive,
  onCancel,
  onUndone,
  onNewCount,
}) {
  const { formatCurrency } = useCurrency();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [readState, setReadState] = useState(null);
  const [undoTarget, setUndoTarget] = useState(null);
  const [undoBusy, setUndoBusy] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    fetch('/api/deliveries', { headers: { Accept: 'application/json' }, cache: 'no-store' })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.message || `Could not load the deliveries (${response.status}).`);
        if (active) { setRows(Array.isArray(data.received) ? data.received : []); setError(''); }
      })
      .catch((loadError) => { if (active) setError(loadError.message || 'Could not load the deliveries.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [catalogRevision, reload]);

  useEffect(() => {
    let active = true;
    fetch('/api/stock-read', { headers: { Accept: 'application/json' }, cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => { if (active && data) setReadState({ readAt: data.readAt, readIds: new Set(data.readIds || []) }); })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  const readAtTime = readState?.readAt ? new Date(readState.readAt).getTime() : null;
  const isNew = (row) => readAtTime !== null && !row.undone && row.createdAt
    && new Date(row.createdAt).getTime() > readAtTime && !readState.readIds.has(row.id);
  const newCount = rows.filter(isNew).length;
  useEffect(() => { onNewCount?.(newCount); }, [newCount]); // eslint-disable-line react-hooks/exhaustive-deps

  const markRead = (row) => {
    if (!isNew(row)) return;
    setReadState((prev) => (prev ? { ...prev, readIds: new Set(prev.readIds).add(row.id) } : prev));
    apiFetch('/api/stock-read', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ id: row.id }),
    }).catch(() => {});
  };

  const q = query.trim().toLowerCase();
  const matches = (...values) => !q || values.some((value) => String(value || '').toLowerCase().includes(q));
  const received = useMemo(() => rows.filter((row) => matches(row.productName, row.productId, row.variantName, row.recordedBy)), [rows, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const incoming = incomingRows.filter((row) => matches(row.name, row.id, row.supplierName));

  /* Page buttons under the box, like the Reorder List (2026-12-05, team). */
  const receivedPager = usePagedRows('deliveries-received', received, { options: ['10', '25', '50'], resetKey: q });
  const incomingPager = usePagedRows('deliveries-incoming', incoming, { options: ['10', '25', '50'], resetKey: q });
  const activePager = tab === 'received' ? receivedPager : incomingPager;

  const undo = async () => {
    if (!undoTarget) return;
    setUndoBusy(true);
    try {
      const response = await apiFetch(`/api/deliveries/${undoTarget.id}/undo`, { method: 'POST', headers: { Accept: 'application/json' } });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error((data.errors ? Object.values(data.errors).flat()[0] : data.message) || `Could not undo (${response.status}).`);
      }
      setNotice(`Undone: ${undoTarget.qty} × ${undoTarget.productName} taken back out${data.backToIncoming ? ' and back to Incoming' : ''}. The entry is in the Trash Bin.`);
      setUndoTarget(null);
      setReload((n) => n + 1);
      onUndone?.();
    } catch (undoError) {
      setError(undoError.message || 'Could not undo this delivery.');
      setUndoTarget(null);
    } finally {
      setUndoBusy(false);
    }
  };

  return (
    <>
      <PageToast message={notice} type="success" onShown={() => setNotice('')} />
      <PageToast message={error} type="error" onShown={() => setError('')} />

      {tab === 'received' ? (
        <div className="ra-table-scroll">
          <table className="ra-table ra-deliveries-table m-folders">
            <thead>
              <tr>
                <th className="ra-left">Arrived</th>
                <th className="ra-left">Product</th>
                <th>Qty</th>
                <th>Unit Price</th>
                <th>Requested</th>
                <th>Took</th>
                <th>Received by</th>
                <th>Proof</th>
                {canUndo && <th>Action</th>}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr><td colSpan={canUndo ? 9 : 8} className="ra-empty">Loading deliveries…</td></tr>
              ) : received.length === 0 ? (
                <tr><td colSpan={canUndo ? 9 : 8} className="ra-empty">{rows.length === 0 ? 'No deliveries recorded yet.' : 'No deliveries match your search.'}</td></tr>
              ) : receivedPager.visible.map((row) => (
                <tr
                  key={row.id}
                  className={`${isNew(row) ? 'is-new' : ''}${row.undone ? ' is-undone' : ''}`.trim() || undefined}
                  onClick={(event) => { if (!event.target.closest('button, a, input')) markRead(row); }}
                  title={isNew(row) ? 'New since you last looked — click to mark as read' : undefined}
                >
                  <td className="m-title ra-left" data-label="Arrived">
                    {isNew(row) && <span className="ra-new-pill">New</span>}
                    <span className="ra-arrived">{dayText(row.date)}{timeText(row.createdAt) ? ` · ${timeText(row.createdAt)}` : ''}</span>
                  </td>
                  <td className="ra-left" data-label="Product">
                    <span className="ra-product">
                      <strong title={row.productName}>{row.productName}</strong>
                      <small>{[row.productId, row.variantName].filter(Boolean).join(' · ')}</small>
                    </span>
                  </td>
                  <td className="ra-num ra-plus" data-label="Qty">+{Number(row.qty).toLocaleString()}</td>
                  <td className="ra-num" data-label="Unit Price">{row.unitPrice != null ? formatCurrency(row.unitPrice) : '—'}</td>
                  <td className="ra-num" data-label="Requested">{row.requestedAt ? shortDay(row.requestedAt) : '—'}</td>
                  <td className={`ra-num${row.late ? ' ra-took-late' : ''}`} data-label="Took" title={row.expectedAt ? `Expected ${dayText(row.expectedAt)}` : undefined}>
                    {row.tookDays != null ? `${row.tookDays} day${row.tookDays === 1 ? '' : 's'}${row.late ? ' · late' : ''}` : '—'}
                  </td>
                  <td className="ra-num" data-label="Received by">{row.recordedBy || '—'}</td>
                  <td className="ra-num" data-label="Proof">
                    {row.hasProof ? <a href={`/api/stock-movements/${row.id}/proof`} target="_blank" rel="noreferrer">Photo</a> : '—'}
                  </td>
                  {canUndo && (
                    <td className="ra-num m-peek" data-label="Action">
                      {row.undone ? (
                        <small className="ra-undone-note">Undone{row.undone.at ? ` ${new Date(row.undone.at).toLocaleDateString('en-PH', { month: 'short', day: 'numeric' })}` : ''}{row.fromRestockReport ? ' · back to Incoming' : ''}</small>
                      ) : (
                        <button
                          type="button"
                          className="ra-order-btn ra-undo-btn"
                          onClick={() => setUndoTarget(row)}
                          disabled={!row.canUndo}
                          title={row.canUndo ? 'Take this delivery back out (mis-click)' : row.undoBlockedReason}
                          aria-label={`Undo the delivery of ${row.productName}`}
                        >
                          <Undo2 size={12} aria-hidden="true" /> Undo
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="ra-table-scroll">
          <table className="ra-table ra-deliveries-table m-folders">
            <thead>
              <tr>
                <th className="ra-left">Product</th>
                <th>Requested</th>
                <th>Expected</th>
                <th>Qty</th>
                <th>Status</th>
                {(canReceive || canCancel) && <th>Action</th>}
              </tr>
            </thead>
            <tbody>
              {incoming.length === 0 ? (
                <tr><td colSpan={(canReceive || canCancel) ? 6 : 5} className="ra-empty">{incomingRows.length === 0 ? 'Nothing is on the way. Save a Restock Report to track a delivery here.' : 'Nothing on the way matches your search.'}</td></tr>
              ) : incomingPager.visible.map((row) => (
                <tr key={row.id}>
                  <td className="m-title ra-left" data-label="Product">
                    <span className="ra-product">
                      <strong title={row.name}>{row.name}</strong>
                      <small>{[row.id, row.supplierName].filter(Boolean).join(' · ')}</small>
                    </span>
                  </td>
                  <td className="ra-num" data-label="Requested">{shortDay(row.requestedAt)}</td>
                  <td className={`ra-num${row.late ? ' ra-took-late' : ''}`} data-label="Expected">{row.expectedAt ? shortDay(row.expectedAt) : '—'}</td>
                  {/* 2026-12-05 (team): "Arrived x of y" and "Still coming" columns removed —
                      one Qty column = units still on the way (hover shows a partial delivery). */}
                  <td
                    className="ra-num ra-strong"
                    data-label="Qty"
                    title={Number(row.received) > 0 ? `${Number(row.received).toLocaleString()} of ${Number(row.requested).toLocaleString()} already arrived` : undefined}
                  >
                    {Number(row.incoming).toLocaleString()}
                  </td>
                  <td className="ra-num m-peek" data-label="Status">
                    {row.late
                      ? <span className="ra-delivery-status is-late">Late{row.lateDays ? ` · ${row.lateDays} day${row.lateDays === 1 ? '' : 's'}` : ''}</span>
                      : <span className="ra-delivery-status">On the way</span>}
                    {/* 2026-12-05 (team): "Covers the reorder point" removed from the Status cell. */}
                  </td>
                  {(canReceive || canCancel) && (
                    <td className="ra-num" data-label="Action">
                      <span className="ra-actions">
                        {canReceive && row.product && (
                          <button type="button" className="ra-order-btn" onClick={() => onReceive?.(row.product)} title="The delivery arrived: record it as a Stock In">
                            <PackageCheck size={13} aria-hidden="true" /> Received
                          </button>
                        )}
                        {canCancel && (
                          <button type="button" className="ra-cancel-incoming" onClick={() => onCancel?.(row)} title="The delivery won't come: stop showing this incoming stock">
                            <X size={12} aria-hidden="true" /> Cancel
                          </button>
                        )}
                      </span>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {footerSlot && !(tab === 'received' && loading) && createPortal(
        <RowsFooter
          pager={activePager}
          noun={tab === 'received'
            ? (activePager.total === 1 ? 'delivery' : 'deliveries')
            : (activePager.total === 1 ? 'product on the way' : 'products on the way')}
          label="Rows per page"
          className="rows-footer-outside"
        />,
        footerSlot,
      )}

      {undoTarget && createPortal(
        <div className="ra-modal-overlay" onClick={() => !undoBusy && setUndoTarget(null)}>
          <div className="ra-modal" onClick={(event) => event.stopPropagation()} role="alertdialog" aria-modal="true" aria-labelledby="ra-undo-title">
            <h3 id="ra-undo-title">Undo this delivery?</h3>
            <p className="ra-modal-sub">
              {Number(undoTarget.qty).toLocaleString()} × {undoTarget.productName}, arrived {dayText(undoTarget.date)}, will be taken back out of stock.
              The Stock In entry moves to the Trash Bin (it can be restored there).
              {undoTarget.fromRestockReport ? ' The quantity goes back to Incoming.' : ''}
            </p>
            <div className="ra-modal-actions">
              <button type="button" className="ra-order-btn" onClick={() => setUndoTarget(null)} disabled={undoBusy}>Keep it</button>
              <button type="button" className="ra-order-btn is-urgent" onClick={undo} disabled={undoBusy}>{undoBusy ? 'Undoing…' : 'Undo delivery'}</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
