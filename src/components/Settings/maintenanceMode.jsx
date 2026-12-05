import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CalendarClock, Check, ChevronDown, Lock, Wrench } from 'lucide-react';
import { PageToast } from '../../utils/toast';
import apiFetch from '../../apiFetch';

/* ===== MAINTENANCE MODE (2026-12-05, Super Admin) =====
   One switch: while it is ON, everyone except the Super Admin is signed out
   and cannot sign in. They see "The system is under maintenance. Please come
   back later." plus "Expected back: …" when an "until" time is set. The
   "until" time is only shown to them; it never turns the mode off by itself.
   GET / PUT /api/settings/system (app_settings "maintenance_mode" and
   "maintenance_until", no migration). Turning it ON asks first in the
   system confirm window. */

/* ISO time from the server → value for <input type="datetime-local"> (this browser's time). */
function toLocalInput(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatUntil(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export default function MaintenanceMode() {
  const [settings, setSettings] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [untilDraft, setUntilDraft] = useState('');
  const [saving, setSaving] = useState('');
  const [saved, setSaved] = useState('');
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const cancelRef = useRef(null);

  const apply = (data) => {
    setSettings(data);
    setUntilDraft(toLocalInput(data.maintenanceUntil));
    // Tell the top bar pill (landingPage.jsx) right away.
    window.dispatchEvent(new CustomEvent('ggg-maintenance-changed', { detail: Boolean(data.maintenanceMode) }));
  };

  useEffect(() => {
    let active = true;
    apiFetch('/api/settings/system', { headers: { Accept: 'application/json' }, cache: 'no-store' })
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.message || `Could not load the settings (${response.status}).`);
        if (active) {
          apply(data);
          if (data.maintenanceMode) setOpen(true);   // ON = keep it visible
        }
      })
      .catch((loadFailure) => { if (active) setLoadError(loadFailure.message || 'Could not load the settings.'); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (confirmOpen) cancelRef.current?.focus();
  }, [confirmOpen]);

  const save = async (changes, which) => {
    setSaving(which);
    setSaved('');
    setError('');
    try {
      const response = await apiFetch('/api/settings/system', {
        method: 'PUT',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(changes),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error((data.errors ? Object.values(data.errors).flat()[0] : data.message) || `Could not save (${response.status}).`);
      }
      apply(data);
      setSaved(which);
      return true;
    } catch (saveError) {
      setError(saveError.message || 'Could not save.');
      return false;
    } finally {
      setSaving('');
    }
  };

  const isOn = Boolean(settings?.maintenanceMode);
  const untilIso = untilDraft ? new Date(untilDraft).toISOString() : null;
  const untilChanged = toLocalInput(settings?.maintenanceUntil) !== untilDraft;
  const untilInPast = untilDraft !== '' && new Date(untilDraft).getTime() <= Date.now();

  const turnOn = async () => {
    const ok = await save({ maintenanceMode: true, maintenanceUntil: untilInPast ? null : untilIso }, 'mode');
    if (ok) setConfirmOpen(false);
  };

  return (
    <section className={`s-card s-rules s-maint${open ? ' is-open' : ''}${isOn ? ' is-on' : ''}`} aria-labelledby="s-maint-title">
      <header className="s-card-head">
        <div className="s-card-head-main">
          <span className="s-pref-icon is-accent" aria-hidden="true"><Wrench size={15} /></span>
          <div className="s-card-titles">
            <h2 className="s-card-title" id="s-maint-title">
              Maintenance mode
              <span className="s-restricted-badge"><Lock size={9} /> Super Admin</span>
              {isOn && <span className="s-maint-badge">ON</span>}
            </h2>
            <span className="s-card-sub hint-text">
              {isOn ? 'Only you can use the system right now.' : 'Close the system to everyone else while you upload or check changes.'}
            </span>
          </div>
        </div>
        <button type="button" className="s-ghost-btn" aria-expanded={open} aria-controls="s-maint-body" onClick={() => setOpen((value) => !value)}>
          {open ? 'Hide' : 'Manage'} <ChevronDown size={13} className={open ? 's-roles-chevron is-open' : 's-roles-chevron'} />
        </button>
      </header>

      {open && loadError && <p className="s-policy-error" role="alert">{loadError}</p>}
      <PageToast message={error} type="error" onShown={() => setError('')} />

      {open && settings && (
        <div className="s-rules-body" id="s-maint-body">
          {/* The switch */}
          <div className="s-pref-row">
            <span className="s-pref-icon" aria-hidden="true"><Wrench size={15} /></span>
            <div className="s-pref-text">
              <span className="s-pref-title" id="s-maint-switch-title">Under maintenance</span>
              <span className="s-pref-desc hint-text">
                When on, Admins and Staff are signed out within a few seconds and see
                “The system is under maintenance. Please come back later.” Only the Super Admin can sign in.
              </span>
              {saving === 'mode' && <span className="s-pref-status" role="status">Saving…</span>}
              {saved === 'mode' && <span className="s-pref-status" role="status"><Check size={11} /> Saved</span>}
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={isOn}
              aria-labelledby="s-maint-switch-title"
              className={`s-switch${isOn ? ' is-on' : ''}`}
              onClick={() => (isOn ? save({ maintenanceMode: false }, 'mode') : setConfirmOpen(true))}
              disabled={saving !== ''}
            >
              <span className="s-switch-knob" aria-hidden="true" />
            </button>
          </div>

          {/* Optional "until" time */}
          <div className="s-pref-row">
            <span className="s-pref-icon" aria-hidden="true"><CalendarClock size={15} /></span>
            <div className="s-pref-text">
              <label className="s-pref-title" htmlFor="s-maint-until">Expected back (optional)</label>
              <span className="s-pref-desc hint-text">
                Shown in the message as “Expected back: …”. It does not turn maintenance off by itself.
              </span>
              {isOn && settings.maintenanceUntil && (
                <span className="s-pref-status s-rules-note">Users see: Expected back {formatUntil(settings.maintenanceUntil)}</span>
              )}
              {untilInPast && <span className="s-pref-status s-rules-note">This time has already passed.</span>}
              {saving === 'until' && <span className="s-pref-status" role="status">Saving…</span>}
              {saved === 'until' && <span className="s-pref-status" role="status"><Check size={11} /> Saved</span>}
            </div>
            <form
              className="s-name-field s-maint-until"
              onSubmit={(event) => {
                event.preventDefault();
                if (isOn && untilChanged && !untilInPast) save({ maintenanceUntil: untilIso }, 'until');
              }}
            >
              <input
                id="s-maint-until"
                type="datetime-local"
                value={untilDraft}
                onChange={(event) => { setUntilDraft(event.target.value); setError(''); }}
                disabled={saving !== ''}
              />
              {isOn && (
                <button type="submit" className="s-name-save" disabled={saving !== '' || !untilChanged || untilInPast}>
                  Save
                </button>
              )}
            </form>
          </div>
        </div>
      )}

      {confirmOpen && createPortal(
        <div className="logout-confirm-overlay" onClick={() => { if (!saving) setConfirmOpen(false); }}>
          <section
            className="logout-confirm-modal"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="s-maint-confirm-title"
            aria-describedby="s-maint-confirm-description"
            onClick={(event) => event.stopPropagation()}
          >
            <span className="logout-confirm-icon" aria-hidden="true"><Wrench size={20} /></span>
            <h2 id="s-maint-confirm-title">Turn on maintenance mode?</h2>
            <p id="s-maint-confirm-description">
              Every Admin and Staff account will be signed out and cannot sign in until you turn it off.
              {untilDraft && !untilInPast ? ` They will see: Expected back ${formatUntil(untilIso)}.` : ''}
            </p>
            <div className="logout-confirm-actions">
              <button ref={cancelRef} type="button" className="logout-confirm-cancel" onClick={() => setConfirmOpen(false)} disabled={saving !== ''}>
                Cancel
              </button>
              <button type="button" className="logout-confirm-submit" onClick={turnOn} disabled={saving !== ''}>
                {saving === 'mode' ? 'Turning on…' : 'Yes, turn on'}
              </button>
            </div>
          </section>
        </div>,
        document.body
      )}
    </section>
  );
}
