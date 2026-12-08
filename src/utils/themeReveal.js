/* ===== THEME CIRCLE REVEAL (2026-12-08, team video) =====
   Changing the theme in Settings: the new colours spread out in a circle from
   the button that was clicked (same idea as the login page's sun / moon).
   Falls back to an instant change when the browser has no View Transitions
   or the person asked for less motion. */
import { flushSync } from 'react-dom';

let lastPointer = null;
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', (event) => { lastPointer = { x: event.clientX, y: event.clientY }; }, { capture: true, passive: true });
}

export default function revealTheme(apply) {
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (reduceMotion || typeof document.startViewTransition !== 'function') {
    apply();
    return;
  }
  const x = lastPointer ? (lastPointer.x / window.innerWidth) * 100 : 50;
  const y = lastPointer ? (lastPointer.y / window.innerHeight) * 100 : 50;
  const root = document.documentElement;
  root.classList.add('ggg-theme-revealing');
  const transition = document.startViewTransition(() => flushSync(apply));
  transition.ready.then(() => {
    root.animate(
      { clipPath: [`circle(0% at ${x}% ${y}%)`, `circle(150% at ${x}% ${y}%)`] },
      { duration: 700, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', pseudoElement: '::view-transition-new(root)' },
    );
  }).catch(() => {});
  transition.finished.finally(() => root.classList.remove('ggg-theme-revealing'));
}
