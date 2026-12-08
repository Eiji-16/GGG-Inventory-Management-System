import React, { useEffect, useRef, useState } from 'react';
import { limitDigits } from '../../utils/numberLimit';
import { PageToast } from '../../utils/toast';
import { createPortal } from 'react-dom';
import { AlertTriangle, Edit, MoreHorizontal, Package, Plus, Search, Trash2, Truck, X } from 'lucide-react';
import apiFetch from '../../apiFetch';
import SearchSuggestions from '../SearchSuggestions/SearchSuggestions';
import MobileSelectBar from '../MobileSelectBar/MobileSelectBar';
import useFillToBottom from '../../utils/fillToBottom';
import { usePagedRows, RowsFooter } from '../RowsPicker/RowsPicker';

const EMPTY_SUPPLIER = { id: null, name: '', contacts: [''], leadTimeDays: '' };

/* ===== MORE THAN ONE CONTACT (2026-11-22) =====
   A supplier can have several phone numbers or emails. They are saved in the
   same Contact field, separated by "; " (no database change), e.g.
   "09684347044; orders@3m.com.ph". Older suppliers with one contact work
   as before. The field holds up to 255 characters in total. */
const CONTACT_SEPARATOR = '; ';
const CONTACT_MAX_LENGTH = 255;
// At most 5 contacts per supplier (2026-11-22); the server checks it too.
const CONTACT_MAX_COUNT = 5;
const splitContacts = (text) => String(text || '')
  .split(';')
  .map((part) => part.trim())
  .filter(Boolean);

/* ===== SUPPLIER RECORDS (Figure 7) =====
   Supplier, contact, products supplied (from the products linked to it) and
   lead time in days. Lead time also feeds the reorder point when a product has
   no lead time of its own in the safety stock policy. */
/* canManage comes from Role Access ("Add, edit and delete suppliers"). */
/* ===== PRODUCTS SUPPLIED ICON (2026-12-08) =====
   Box icon + count. Hover / keyboard focus shows a small list (fixed position,
   so the table's scroll box never cuts it); click opens the full list. */
const SUPPLIED_PREVIEW = 6;
function SuppliedIcon({ supplier, onOpen }) {
  const supplied = supplier.products || [];
  const [box, setBox] = useState(null);
  const show = (event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom > 190;
    setBox({ left: rect.left + rect.width / 2, top: below ? rect.bottom + 6 : rect.top - 6, below });
  };
  return (
    <>
      <button
        type="button"
        className="ps-supplied-icon"
        onClick={onOpen}
        onMouseEnter={show}
        onMouseLeave={() => setBox(null)}
        onFocus={show}
        onBlur={() => setBox(null)}
        aria-label={`${supplied.length} product${supplied.length === 1 ? '' : 's'} from ${supplier.name} — show the list`}
      >
        <Package size={15} aria-hidden="true" />
        <span>{supplied.length}</span>
      </button>
      {box && createPortal(
        <div
          className={`ps-supplied-pop${box.below ? '' : ' is-above'}`}
          style={{ left: box.left, top: box.top }}
          role="tooltip"
        >
          <strong>{supplied.length} product{supplied.length === 1 ? '' : 's'}</strong>
          <ul>
            {supplied.slice(0, SUPPLIED_PREVIEW).map((product) => <li key={product.id || product.name}>{product.name}</li>)}
          </ul>
          {supplied.length > SUPPLIED_PREVIEW && <small>+{supplied.length - SUPPLIED_PREVIEW} more — click to see all</small>}
        </div>,
        document.body,
      )}
    </>
  );
}

export default function SupplierRecords({ onSuppliersChange, canManage = true, dataRevision = 0, sectionTabs = null }) {
  // The suppliers table is as tall as its rows and stops at the bottom of the
  // page (then scrolls inside), so the page itself doesn't scroll.
  const fillTableToBottom = useFillToBottom(4, { shrink: true, pinFooter: true });   /* ===== PAGE BAR AT THE BOTTOM (2026-11-19) ===== box ends where its rows end; the page bar stays at the bottom of the page */
  const [suppliers, setSuppliers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [confirmTarget, setConfirmTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  /* ===== PRODUCTS SUPPLIED BOX =====
     The table shows one product per supplier; the "..." button opens this
     box with the full list. Holds the supplier being shown, or null. */
  const [suppliedFor, setSuppliedFor] = useState(null);
  /* ===== ALL CONTACTS BOX ===== same idea: the table shows the first
     contact; the "..." button opens this box with every contact. */
  const [contactsFor, setContactsFor] = useState(null);
  useEffect(() => {
    if (!suppliedFor) return undefined;
    const closeOnEsc = (event) => { if (event.key === 'Escape') setSuppliedFor(null); };
    document.addEventListener('keydown', closeOnEsc);
    return () => document.removeEventListener('keydown', closeOnEsc);
  }, [suppliedFor]);

  // dataRevision (auto-refresh) reloads quietly; other reloads show "loading".
  const quietReloadRef = useRef(false);
  useEffect(() => { if (dataRevision > 0) { quietReloadRef.current = true; setReloadKey((key) => key + 1); } }, [dataRevision]);

  useEffect(() => {
    let active = true;
    const quiet = quietReloadRef.current;
    quietReloadRef.current = false;
    if (!quiet) setLoading(true);
    setError('');
    fetch('/api/suppliers', { headers: { Accept: 'application/json' }, cache: 'no-store' })
      .then((response) => {
        if (!response.ok) throw new Error(`Could not load suppliers (${response.status}).`);
        return response.json();
      })
      .then((data) => {
        if (!active) return;
        const list = Array.isArray(data) ? data : [];
        setSuppliers(list);
        // Drop selections for suppliers that no longer exist.
        setSelectedIds((prev) => new Set(list.filter((s) => prev.has(s.id)).map((s) => s.id)));
      })
      .catch((loadError) => { if (active) setError(loadError.message || 'Could not load suppliers.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [reloadKey]);

  const visible = suppliers.filter((supplier) => {
    const q = query.trim().toLowerCase();
    return !q || [supplier.name, supplier.contact, ...(supplier.products || []).map((p) => p.name)]
      .some((value) => String(value || '').toLowerCase().includes(q));
  });

  /* ===== ROWS PER PAGE (2026-11-18) ===== */
  const pager = usePagedRows('suppliers', visible, { resetKey: query.trim() });

  /* ----- Checklist selection ----- */
  const allSelected = visible.length > 0 && visible.every((s) => selectedIds.has(s.id));

  const toggleSelectAll = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allSelected) visible.forEach((s) => next.delete(s.id));
      else visible.forEach((s) => next.add(s.id));
      return next;
    });
  };

  const toggleSelectRow = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  /* ----- Delete (single or bulk) ----- */
  const requestDeleteSingle = (supplier) => {
    setDeleteError('');
    setConfirmTarget({ type: 'single', ids: [supplier.id], name: supplier.name });
  };

  const requestDeleteBulk = () => {
    if (selectedIds.size === 0) return;
    setDeleteError('');
    setConfirmTarget({ type: 'bulk', ids: Array.from(selectedIds) });
  };

  const linkedProductCount = (ids) => suppliers
    .filter((s) => ids.includes(s.id))
    .reduce((sum, s) => sum + (s.products?.length || 0), 0);

  const confirmDelete = async () => {
    if (!confirmTarget) return;
    setDeleting(true);
    setDeleteError('');
    const results = await Promise.allSettled(confirmTarget.ids.map(async (id) => {
      const response = await apiFetch(`/api/suppliers/${id}`, {
        method: 'DELETE',
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error(`Delete failed (${response.status})`);
      return id;
    }));
    const failed = results.filter((r) => r.status === 'rejected').length;
    setDeleting(false);
    setReloadKey((key) => key + 1);
    onSuppliersChange?.();
    if (failed > 0) {
      setDeleteError(`${failed} of ${confirmTarget.ids.length} supplier${confirmTarget.ids.length !== 1 ? 's' : ''} could not be deleted. Please try again.`);
      return;
    }
    setConfirmTarget(null);
  };

  const openForm = (supplier = null) => {
    setDraft(supplier
      ? {
        id: supplier.id,
        name: supplier.name || '',
        contacts: splitContacts(supplier.contact).length ? splitContacts(supplier.contact) : [''],
        leadTimeDays: supplier.leadTimeDays ?? '',
      }
      : { ...EMPTY_SUPPLIER, contacts: [''] });
    setFormError('');
  };

  /* ----- Contact boxes in the form: + Add, type, trash ----- */
  const updateContact = (index, value) => setDraft((prev) => ({
    ...prev,
    contacts: prev.contacts.map((contact, i) => (i === index ? value : contact)),
  }));
  const addContact = () => {
    const next = draft.contacts.length;
    if (next >= CONTACT_MAX_COUNT) return;
    setDraft((prev) => ({ ...prev, contacts: [...prev.contacts, ''] }));
    // Put the cursor in the new box.
    setTimeout(() => document.getElementById(`supplier-contact-${next}`)?.focus(), 0);
  };
  // The last box is emptied instead of removed, so there is always one box.
  const removeContact = (index) => setDraft((prev) => ({
    ...prev,
    contacts: prev.contacts.length > 1 ? prev.contacts.filter((_, i) => i !== index) : [''],
  }));

  const save = async (event) => {
    event.preventDefault();
    const name = draft.name.trim();
    const leadText = String(draft.leadTimeDays).trim();
    const leadTimeDays = leadText === '' ? null : Number(leadText);
    if (!name) return setFormError('Enter the supplier name.');
    // Empty boxes are skipped; the rest are saved as "a; b; c".
    const contactList = draft.contacts.flatMap(splitContacts);
    if (contactList.length > CONTACT_MAX_COUNT) {
      return setFormError(`A supplier can have up to ${CONTACT_MAX_COUNT} contacts.`);
    }
    const contact = contactList.join(CONTACT_SEPARATOR);
    if (contact.length > CONTACT_MAX_LENGTH) {
      return setFormError(`All contacts together can be up to ${CONTACT_MAX_LENGTH} characters. Remove a contact or shorten one.`);
    }
    if (leadTimeDays !== null && (!Number.isInteger(leadTimeDays) || leadTimeDays < 0 || leadTimeDays > 365)) {
      return setFormError('Lead time must be a whole number of days from 0 to 365.');
    }

    setSaving(true);
    setFormError('');
    try {
      const response = await apiFetch(draft.id ? `/api/suppliers/${draft.id}` : '/api/suppliers', {
        method: draft.id ? 'PUT' : 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, contact: contact || null, leadTimeDays }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message = data.errors ? Object.values(data.errors).flat()[0] : data.message;
        throw new Error(message || `Could not save the supplier (${response.status}).`);
      }
      setDraft(null);
      setReloadKey((key) => key + 1);
      onSuppliersChange?.();
    } catch (saveError) {
      setFormError(saveError.message || 'Could not save the supplier.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="ps-table-parent">
      <div className="ps-navigation-bar">
        {sectionTabs /* Products | Suppliers tabs, before the search bar */}
        <div className="ps-search-wrapper">
          {/* Preset searches: the names of your suppliers. */}
          <SearchSuggestions
            recentKey="suppliers"
            query={query}
            suggestions={suppliers.map((supplier) => supplier.name)}
            onPick={setQuery}
            label="Suppliers"
          >
            <div className="ps-search-box xs-search">
              <Search size={16} className="ps-search-icon" />
              <input
                autoComplete="off"
                type="search"
                placeholder="Search suppliers or products…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search suppliers"
              />
            </div>
          </SearchSuggestions>
        </div>
        {canManage && selectedIds.size > 0 && (
          <button
            className="ps-add-btn ps-delete-selected-btn ps-add-collapse"
            onClick={requestDeleteBulk}
            type="button"
            data-count={selectedIds.size}
            aria-label={`Delete ${selectedIds.size} selected`}
            title={`Delete ${selectedIds.size} selected`}
          >
            <p>Delete ({selectedIds.size})</p>
            <Trash2 size={12} />
          </button>
        )}
        {canManage && (
        <button className="ps-add-btn ps-add-collapse" type="button" onClick={() => openForm()} title="Add Supplier" aria-label="Add Supplier">
          <p>Add Supplier</p>
          <Plus size={12} className="ps-add-icon" />
        </button>
        )}
      </div>

      <PageToast message={error} type="error" onShown={() => setError('')} />

      <MobileSelectBar
        total={visible.length}
        count={selectedIds.size}
        allSelected={allSelected}
        onToggleAll={toggleSelectAll}
        onClear={() => setSelectedIds(new Set())}
      />
      <div className="ps-table-scroll" ref={fillTableToBottom}>
        <table className="ps-table ps-supplier-table m-folders">
          <thead>
            <tr>
              <th className="ps-th-check">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleSelectAll}
                  disabled={loading || visible.length === 0}
                  aria-label="Select all suppliers"
                />
              </th>
              <th className="ps-th-left">Supplier</th>
              <th className="ps-th-left">Contact</th>
              <th className="ps-th-supplied">Products</th>
              <th>Lead Time</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={6} className="ps-empty-state ui-loading">Loading suppliers…</td></tr>
            ) : visible.length === 0 ? (
              <tr>
                <td colSpan={6} className="ps-empty-state">
                  {suppliers.length === 0 ? 'No suppliers yet. Click “Add Supplier” to register one.' : 'No suppliers match your search.'}
                </td>
              </tr>
            ) : pager.visible.map((supplier) => {
              const supplied = supplier.products || [];
              const contacts = splitContacts(supplier.contact);
              return (
                <tr key={supplier.id} className={selectedIds.has(supplier.id) ? 'is-selected' : ''}>
                  <td className="ps-td-check m-keep">
                    <input
                      type="checkbox"
                      checked={selectedIds.has(supplier.id)}
                      onChange={() => toggleSelectRow(supplier.id)}
                      aria-label={`Select ${supplier.name}`}
                    />
                  </td>
                  <td className="ps-td-left m-title" data-label="Supplier" title={supplier.name}><strong>{supplier.name}</strong></td>
                  <td className="ps-td-left ps-td-muted ps-contact-cell" data-label="Contact">
                    {contacts.length ? (
                      <span className="ps-variant-list">
                        {/* ===== FIRST CONTACT + "..." BUTTON ===== */}
                        <span className="ps-contact-first" title={contacts[0]}>{contacts[0]}</span>
                        {contacts.length > 1 && (
                          <button
                            type="button"
                            className="ps-variant-chip ps-variant-more ps-supplied-more"
                            onClick={() => setContactsFor({ name: supplier.name, contacts })}
                            title={`Show all ${contacts.length} contacts`}
                            aria-label={`Show all ${contacts.length} contacts for ${supplier.name}`}
                          >
                            <MoreHorizontal size={14} aria-hidden="true" />
                          </button>
                        )}
                      </span>
                    ) : '—'}
                  </td>
                  {/* 2026-12-08 (tech critic: too much space between Contact and Products Supplied):
                      an icon with the count; hover / focus shows the products, click opens the full list. */}
                  <td className="ps-supplied-cell" data-label="Products Supplied">
                    {supplied.length ? (
                      <>
                        <SuppliedIcon supplier={supplier} onOpen={() => setSuppliedFor(supplier)} />
                        {/* Phones (2026-12-08, team): a "…" button; the list opens in a window. */}
                        <button
                          type="button"
                          className="ps-variant-chip ps-variant-more ps-supplied-more ps-supplied-dots"
                          onClick={() => setSuppliedFor(supplier)}
                          aria-label={`Show the ${supplied.length} product${supplied.length === 1 ? '' : 's'} from ${supplier.name}`}
                          title={`${supplied.length} product${supplied.length === 1 ? '' : 's'}`}
                        >
                          <MoreHorizontal size={14} aria-hidden="true" />
                        </button>
                      </>
                    ) : <span className="ps-td-muted">—</span>}
                  </td>
                  <td className="m-peek" data-label="Lead Time">{supplier.leadTimeDays != null ? `${supplier.leadTimeDays}-day lead time` : '—'}</td>
                  <td className="ps-td-actions" data-label="Actions">
                    <div className="ps-action-cell-container">
                      {canManage ? (
                        <>
                          <button className="ps-table-action-btn ps-edit-btn" type="button" onClick={() => openForm(supplier)} aria-label={`Edit ${supplier.name}`} title="Edit Supplier">
                            <Edit size={16} />
                          </button>
                          <button className="ps-table-action-btn ps-delete-btn" type="button" onClick={() => requestDeleteSingle(supplier)} aria-label={`Delete ${supplier.name}`} title="Delete Supplier">
                            <Trash2 size={16} />
                          </button>
                        </>
                      ) : <span className="ps-td-muted">—</span>}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!loading && <RowsFooter pager={pager} noun={pager.total === 1 ? 'supplier' : 'suppliers'} label="Suppliers per page" />}

      {suppliedFor && createPortal(
        <div className="ps-modal-overlay" onClick={() => setSuppliedFor(null)}>
          <div className="ps-modal ps-supplied-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="ps-supplied-title">
            <div className="ps-modal-header">
              <div className="ps-modal-heading">
                <span className="ps-modal-icon" aria-hidden="true"><Truck size={18} /></span>
                <div className="ps-modal-titles">
                  <h3 id="ps-supplied-title">{suppliedFor.name}</h3>
                  <p className="ps-modal-subtitle">{(suppliedFor.products || []).length} products supplied</p>
                </div>
              </div>
              <button className="ps-modal-close-btn" onClick={() => setSuppliedFor(null)} type="button" aria-label="Close">
                <X size={16} />
              </button>
            </div>
            <ul className="ps-supplied-list">
              {(suppliedFor.products || []).map((product) => (
                <li key={product.id}>{product.name}</li>
              ))}
            </ul>
          </div>
        </div>,
        document.body
      )}

      {contactsFor && createPortal(
        <div className="ps-modal-overlay" onClick={() => setContactsFor(null)}>
          <div className="ps-modal ps-supplied-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="ps-contacts-title">
            <div className="ps-modal-header">
              <div className="ps-modal-heading">
                <span className="ps-modal-icon" aria-hidden="true"><Truck size={18} /></span>
                <div className="ps-modal-titles">
                  <h3 id="ps-contacts-title">{contactsFor.name}</h3>
                  <p className="ps-modal-subtitle">{contactsFor.contacts.length} contacts</p>
                </div>
              </div>
              <button className="ps-modal-close-btn" onClick={() => setContactsFor(null)} type="button" aria-label="Close">
                <X size={16} />
              </button>
            </div>
            <ul className="ps-supplied-list">
              {contactsFor.contacts.map((contact, index) => (
                <li key={`${contact}-${index}`}>{contact}</li>
              ))}
            </ul>
          </div>
        </div>,
        document.body
      )}

      {draft && createPortal(
        <div className="ps-modal-overlay" onClick={() => !saving && setDraft(null)}>
          <div className="ps-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="ps-supplier-title">
            <div className="ps-modal-header">
              <div className="ps-modal-heading">
                <span className="ps-modal-icon" aria-hidden="true"><Truck size={18} /></span>
                <div className="ps-modal-titles">
                  <h3 id="ps-supplier-title">{draft.id ? 'Edit Supplier' : 'Add Supplier'}</h3>
                  <p className="ps-modal-subtitle">Contact details and how many days a delivery usually takes.</p>
                </div>
              </div>
              <button className="ps-modal-close-btn" onClick={() => setDraft(null)} type="button" aria-label="Close" disabled={saving}>
                <X size={16} />
              </button>
            </div>
            <form className="ps-modal-form" onSubmit={save}>
              <div className="ps-modal-body">
                <section className="ps-form-section">
                  <div className="ps-form-group ps-form-group-wide">
                    <label htmlFor="supplier-name">Supplier Name <span className="ps-required">*</span></label>
                    <input id="supplier-name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. Sunshine Garments" required />
                  </div>
                  {/* ===== CONTACTS: one box each, + Add, trash ===== */}
                  <div className="ps-form-group ps-form-group-wide">
                    <label htmlFor="supplier-contact-0">Contacts</label>
                    <div className="ps-supplier-list">
                      {draft.contacts.map((contact, index) => (
                        <div className="ps-supplier-item ps-contact-item" key={index}>
                          <input
                            id={`supplier-contact-${index}`}
                            autoComplete="off"
                            value={contact}
                            onChange={(e) => updateContact(index, e.target.value)}
                            placeholder="Phone or email"
                            aria-label={`Contact ${index + 1}`}
                          />
                          <button
                            type="button"
                            className="ps-supplier-remove"
                            onClick={() => removeContact(index)}
                            aria-label={`Remove contact ${index + 1}`}
                            title="Remove contact"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      ))}
                      {/* ===== ADD BELOW THE LIST (2026-11-22) ===== */}
                      {draft.contacts.length < CONTACT_MAX_COUNT ? (
                        <button type="button" className="ps-contact-add" onClick={addContact}>
                          <Plus size={13} aria-hidden="true" /> Add another contact ({draft.contacts.length}/{CONTACT_MAX_COUNT})
                        </button>
                      ) : (
                        <p className="ps-field-note">Up to {CONTACT_MAX_COUNT} contacts. Remove one to add another.</p>
                      )}
                    </div>
                  </div>
                  <div className="ps-form-row">
                    <div className="ps-form-group">
                      <label htmlFor="supplier-lead">Lead Time (days)</label>
                      <input id="supplier-lead" type="number" min="0" max="365" step="1" value={draft.leadTimeDays} onChange={(e) => setDraft({ ...draft, leadTimeDays: limitDigits(e.target.value, { whole: 3 }) })} placeholder="e.g. 3" />
                      <p className="ps-field-note">Days from order to delivery.</p>
                    </div>
                  </div>
                  <PageToast message={formError} type="error" onShown={() => setFormError('')} />
                </section>
              </div>
              <div className="ps-modal-actions">
                <button type="button" className="ps-modal-cancel-btn" onClick={() => setDraft(null)} disabled={saving}>Cancel</button>
                <button type="submit" className="ps-modal-save-btn" disabled={saving}>
                  {saving ? 'Saving…' : draft.id ? 'Save Changes' : 'Add Supplier'}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* ===== DELETE CHECK ===== */}
      {confirmTarget && createPortal(
        <div className="ps-modal-overlay" onClick={() => !deleting && setConfirmTarget(null)}>
          <div
            className="ps-modal ps-confirm-modal"
            onClick={(e) => e.stopPropagation()}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="ps-supplier-confirm-title"
          >
            <div className="ps-confirm-body">
              <span className="ps-confirm-icon" aria-hidden="true">
                <AlertTriangle size={22} />
              </span>
              <h3 id="ps-supplier-confirm-title" className="ps-confirm-title">
                {confirmTarget.type === 'single'
                  ? 'Delete this supplier?'
                  : `Delete ${confirmTarget.ids.length} supplier${confirmTarget.ids.length !== 1 ? 's' : ''}?`}
              </h3>
              <p className="ps-confirm-text">
                {confirmTarget.type === 'single'
                  ? <>You’re about to delete <strong>{confirmTarget.name}</strong>. </>
                  : <>You’re about to delete the selected suppliers. </>}
                {linkedProductCount(confirmTarget.ids) > 0 && (
                  <>{linkedProductCount(confirmTarget.ids)} linked product{linkedProductCount(confirmTarget.ids) !== 1 ? 's' : ''} will show no supplier until it is restored. </>
                )}
                It moves to the Trash Bin, where it can be restored.
              </p>
              <PageToast message={deleteError} type="error" onShown={() => setDeleteError('')} />
            </div>
            <div className="ps-modal-actions">
              <button type="button" className="ps-modal-cancel-btn" onClick={() => setConfirmTarget(null)} disabled={deleting}>
                Cancel
              </button>
              <button type="button" className="ps-confirm-delete-btn" onClick={confirmDelete} disabled={deleting}>
                <Trash2 size={14} /> {deleting ? 'Deleting…' : 'Delete'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
