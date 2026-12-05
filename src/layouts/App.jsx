import React, { useEffect, useLayoutEffect, useState } from 'react';
import { PageToast } from '../utils/toast';
import ReactDOM from 'react-dom/client';
import { CircleAlert, RefreshCw } from 'lucide-react';
import Login from '../components/Login/Login';
import AccountSetup from '../components/Login/AccountSetup';
import LandingPage from '../components/LandingPage/landingPage';
import Toaster from '../components/Toaster/Toaster'; /* bottom-right notification pop-ups */
import './app-error.css';
import '../styles/motion.css'; /* subtle shared animations (hover, fades, pop-ups) */
import '../styles/polish.css'; /* finishing layer: focus, inputs, main buttons, cards, tables */
import { startSlidingTabs } from '../utils/slidingTabs';
import { startMobileFolders, startStickingCards } from '../utils/mobileFolders';
import { startLoadingBar } from '../utils/loadingBar';
import { DEFAULT_THEME, normalizeTheme, readSavedTheme, readUserTheme, saveTheme, saveUserTheme } from '../theme';
import apiFetch from '../apiFetch';
import { CurrencyProvider } from '../CurrencyContext';
import { applyShowFieldHints, readShowFieldHints } from '../fieldHints';
import { applyFontSize, readFontSize } from '../fontSize';
import { startChartTooltip } from '../utils/chartTooltip';
import { startOverflowTitles } from '../utils/overflowTitle';
import { startEscapeCloses } from '../utils/escapeCloses';
import { startScrollEdgeGlow } from '../utils/scrollEdgeGlow';
import { startExitAnimations } from '../utils/exitAnimations';
import { startSidebarSlider } from '../utils/sidebarSlider';

// Apply the saved "Show field descriptions" choice before the first render.
applyShowFieldHints(readShowFieldHints());
// Apply the saved font size (Settings → Font size) before the first render.
applyFontSize(readFontSize());
// Data box on hover for every chart (elements with data-tip="…").
startChartTooltip();
// Full text on hover for any name or note cut off with "…".
startOverflowTitles();
// Esc closes the top pop-up, like a click outside it.
startEscapeCloses();
startScrollEdgeGlow();   // soft accent light when a panel is scrolled to its end
startExitAnimations();   // pop-ups, menus and notifications fade out when they close
startSidebarSlider();    // one sidebar highlight that slides to the opened page
// Active tab highlights slide to the newly selected tab (all tab groups).
startSlidingTabs();
// Phones: list cards open/close on tap (see utils/mobileFolders.js).
startMobileFolders();
startStickingCards();   // 2-column cards stick under each other (no gaps)
startLoadingBar();   // thin top bar whenever the system waits for the server

// Each account has its own theme: the one saved on the account first, then
// this browser's copy for that same account, else the default theme.
const themeOf = (account) => normalizeTheme(account?.theme) || readUserTheme(account?.id) || DEFAULT_THEME;

/* The emailed account setup link (/account/setup?token=…) opens its own
   page, without signing in (see components/Login/AccountSetup.jsx). */
function App() {
    if (window.location.pathname.replace(/\/+$/, '') === '/account/setup') {
        const token = new URLSearchParams(window.location.search).get('token') || '';
        // Its messages also use the bottom-right pop-ups.
        return <><Toaster /><AccountSetup token={token} /></>;
    }
    return <MainApp />;
}

function MainApp() {
    const [authStatus, setAuthStatus] = useState('checking');
    const [user, setUser] = useState(null);
    const [error, setError] = useState('');
    const [retryKey, setRetryKey] = useState(0);
    const [theme, setTheme] = useState(readSavedTheme);
    // Pop-up after a Super Admin deactivates or deletes this account:
    // null, 'account_deactivated' or 'account_deleted'.
    const [deactivationNotice, setDeactivationNotice] = useState(null);
    const [deactivationCountdown, setDeactivationCountdown] = useState(5);
    // 2026-12-05: the server's maintenance message (it can include "Expected back: …").
    const [maintenanceMessage, setMaintenanceMessage] = useState('');

    useLayoutEffect(() => {
        document.documentElement.setAttribute('data-theme', theme);
        saveTheme(theme);
    }, [theme]);

    useEffect(() => {
        async function checkSession() {
            try {
                const response = await fetch('/auth/user', {
                    headers: { Accept: 'application/json' },
                });

                if (response.status === 401) {
                    const data = await response.json().catch(() => ({}));
                    showSignedOutNotice(data.code, data.message);
                    setAuthStatus('guest');
                    return;
                }
                if (!response.ok) {
                    throw new Error(`Session check failed (${response.status}).`);
                }

                const data = await response.json();
                setUser(data.user);
                setTheme(themeOf(data.user));
                setAuthStatus('authenticated');
            } catch (requestError) {
                console.error('Could not verify login session:', requestError);
                setError('We couldn’t verify your session. Please try again.');
                setAuthStatus('error');
            }
        }

        checkSession();
    }, [retryKey]);

    useEffect(() => {
        if (!deactivationNotice) return undefined;
        const countdown = window.setInterval(() => {
            setDeactivationCountdown((remaining) => Math.max(remaining - 1, 0));
        }, 1000);
        return () => window.clearInterval(countdown);
    }, [deactivationNotice]);

    useEffect(() => {
        if (authStatus !== 'authenticated' || !user) return undefined;

        let checking = false;
        let disposed = false;
        const verifySession = async () => {
            if (checking || document.visibilityState === 'hidden') return;
            checking = true;
            try {
                const response = await fetch('/auth/user', {
                    headers: { Accept: 'application/json' },
                    cache: 'no-store',
                });
                if (disposed) return;
                if (response.status === 401 || response.status === 403) {
                    const data = await response.json().catch(() => ({}));
                    showSignedOutNotice(data.code, data.message);
                    setUser(null);
                    setError('');
                    setAuthStatus('guest');
                    return;
                }
                if (!response.ok) {
                    throw new Error(`Session check failed (${response.status}).`);
                }
            } catch (requestError) {
                if (!disposed) console.error('Could not verify the active session:', requestError);
            } finally {
                checking = false;
            }
        };
        /* ===== FEWER SERVER REQUESTS (2026-11-18) =====
           Every 30 seconds (was every 3), plus right away when the tab gets
           focus, and right away when the 5-second data check is refused
           (event "ggg-session-check"), so a deactivated account is still
           signed out within a few seconds. */
        const interval = window.setInterval(verifySession, 30000);
        window.addEventListener('focus', verifySession);
        window.addEventListener('ggg-session-check', verifySession);
        document.addEventListener('visibilitychange', verifySession);

        return () => {
            disposed = true;
            window.clearInterval(interval);
            window.removeEventListener('focus', verifySession);
            window.removeEventListener('ggg-session-check', verifySession);
            document.removeEventListener('visibilitychange', verifySession);
        };
    }, [authStatus, user?.id]);

    // The account was deactivated or deleted while signed in: show the pop-up
    // (its "Okay" button unlocks after 5 seconds).
    function showSignedOutNotice(code, message) {
        // 2026-11-16: also when the password was changed on another device, or
        // a Super Admin reset two-step sign-in for this account.
        // 2026-12-04 (panel revision 1.7): also when the account signed in on
        // another device (only one device can be signed in at a time).
        // 2026-12-05: also when the Super Admin turned on maintenance mode.
        if (!['account_deactivated', 'account_deleted', 'account_password_changed', 'account_two_factor_reset', 'account_signed_in_elsewhere', 'system_maintenance'].includes(code)) return;
        setMaintenanceMessage(code === 'system_maintenance' ? (message || '') : '');
        setDeactivationCountdown(5);
        setDeactivationNotice(code);
    }

    function handleSessionRevoked() {
        setUser(null);
        setError('');
        setAuthStatus('guest');
    }

    // Settings → Appearance: show the new theme now, then save it on THIS
    // account only, so other users keep their own theme.
    function handleThemeChange(nextTheme) {
        setTheme(nextTheme);
        saveUserTheme(user?.id, nextTheme);   // this account's copy in this browser
        setUser((current) => (current ? { ...current, theme: nextTheme } : current));
        apiFetch('/profile/theme', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ theme: nextTheme }),
        })
            .then(async (response) => {
                if (!response.ok) {
                    const body = await response.json().catch(() => ({}));
                    throw new Error(body.message || `Save failed (${response.status}).`);
                }
            })
            .catch((saveError) => console.error('Could not save your theme:', saveError));
    }

    function handleRetry() {
        setError('');
        setAuthStatus('checking');
        setRetryKey((currentKey) => currentKey + 1);
    }

    async function handleLogout() {
        try {
            const csrfToken = document.querySelector('meta[name="csrf-token"]')?.content;
            const response = await fetch('/auth/logout', {
                method: 'POST',
                headers: {
                    Accept: 'application/json',
                    'X-CSRF-TOKEN': csrfToken || '',
                },
            });
            if (!response.ok) {
                throw new Error(`Logout failed (${response.status}).`);
            }

            const data = await response.json();
            const csrfMeta = document.querySelector('meta[name="csrf-token"]');
            if (csrfMeta && data.csrfToken) {
                csrfMeta.content = data.csrfToken;
            }

            setUser(null);
            setError('');
            setAuthStatus('guest');
        } catch (requestError) {
            console.error('Logout request failed:', requestError);
            setError('We couldn’t log you out. Please try again.');
        }
    }

    return (
        <div>
            <Toaster />
            {authStatus === 'checking' && (
                <main className="app-status-screen" role="status" aria-live="polite">
                    <span className="app-status-spinner" aria-hidden="true" />
                    <p>Verifying your session...</p>
                </main>
            )}
            {authStatus === 'error' && (
                <main className="app-error-screen">
                    <section className="app-error-card" role="alert" aria-labelledby="app-error-title">
                        <div className="app-error-icon" aria-hidden="true">
                            <CircleAlert size={30} strokeWidth={1.8} />
                        </div>
                        <p className="app-error-eyebrow">CONNECTION ISSUE</p>
                        <h1 id="app-error-title">We couldn’t load your session</h1>
                        <p className="app-error-message">
                            {error || 'A temporary problem occurred while verifying your session.'}
                            {' '}Check your internet connection and try again.
                        </p>
                        <button className="app-error-retry" type="button" onClick={handleRetry}>
                            <RefreshCw size={17} aria-hidden="true" />
                            Try again
                        </button>
                        <p className="app-error-footnote">
                            Your account and saved information are safe.
                        </p>
                    </section>
                </main>
            )}
            {authStatus === 'guest' && (
                <Login
                    onLogin={(authenticatedUser) => {
                        setUser(authenticatedUser);
                        setTheme(themeOf(authenticatedUser));
                        setError('');
                        setAuthStatus('authenticated');
                    }}
                />
            )}
            {deactivationNotice && (
                <div className="app-deactivation-overlay">
                    <section
                        className="app-deactivation-dialog"
                        role="alertdialog"
                        aria-modal="true"
                        aria-labelledby="app-deactivation-title"
                        aria-describedby="app-deactivation-message"
                    >
                        <div className="app-error-icon" aria-hidden="true">
                            <CircleAlert size={30} strokeWidth={1.8} />
                        </div>
                        <p className="app-error-eyebrow">
                            {{
                                account_deleted: 'ACCOUNT DELETED',
                                account_password_changed: 'PASSWORD CHANGED',
                                account_two_factor_reset: 'SIGN-IN SECURITY',
                                account_signed_in_elsewhere: 'SIGNED IN ON ANOTHER DEVICE',
                                system_maintenance: 'UNDER MAINTENANCE',
                            }[deactivationNotice] || 'ACCOUNT DEACTIVATED'}
                        </p>
                        <h1 id="app-deactivation-title">You’ve been signed out</h1>
                        <p id="app-deactivation-message" className="app-error-message">
                            {{
                                account_deleted: 'Your account has been deleted by a Super Admin, so this session has ended and the account can no longer be used.',
                                account_password_changed: 'The password of this account was changed on another device, so this session has ended. Sign in with the new password.',
                                account_two_factor_reset: 'A Super Admin reset two-step sign-in for this account, so this session has ended. Sign in again and connect your authenticator app.',
                                account_signed_in_elsewhere: 'You were signed out because your account signed in on another device. For security, only one device can be signed in at a time.',
                                system_maintenance: maintenanceMessage || 'The system is under maintenance. Please come back later.',
                            }[deactivationNotice] || 'Your account has been deactivated by a Super Admin, so this session has ended.'}
                            {{
                                account_signed_in_elsewhere: ' If this wasn’t you, sign in again and change your password right away.',
                                system_maintenance: ' Your saved information is safe.',
                            }[deactivationNotice] ?? ' Please contact the Super Admin if you think this is a mistake.'}
                        </p>
                        <button
                            className="app-error-retry app-deactivation-ok"
                            type="button"
                            disabled={deactivationCountdown > 0}
                            onClick={() => setDeactivationNotice(null)}
                            style={{ '--countdown-progress': `${((5 - deactivationCountdown) / 5) * 100}%` }}
                        >
                            {deactivationCountdown > 0 ? `Okay (${deactivationCountdown})` : 'Okay'}
                        </button>
                        <p className="app-error-footnote">
                            {deactivationCountdown > 0
                                ? `Please read this message. The button unlocks in ${deactivationCountdown} second${deactivationCountdown === 1 ? '' : 's'}.`
                                : 'You can close this message now.'}
                        </p>
                    </section>
                </div>
            )}
            {authStatus === 'authenticated' && (
                <>
                    <PageToast message={error} type="error" />
                    <CurrencyProvider user={user}>
                        <LandingPage
                            user={user}
                            onLogout={handleLogout}
                            onSessionRevoked={handleSessionRevoked}
                            theme={theme}
                            onThemeChange={handleThemeChange}
                        />
                    </CurrencyProvider>
                </>
            )}
        </div>
    );
}

// Initialize React root
const rootElement = document.getElementById('root');
if (!window.__reactRoot__) {
    window.__reactRoot__ = ReactDOM.createRoot(rootElement);
}
window.__reactRoot__.render(<App />);