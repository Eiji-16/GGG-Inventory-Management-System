/* ===== PAGE ENTER: cards come into focus one after another (2026-12-08, team video) =====
   When a tab opens, its cards start a little blurred and dim and sharpen in a
   quick top-left → bottom-right wave. Only "filter" is animated (Web Animations
   API), so the existing CSS animations (rise, fade, chart draw) are untouched. */
const CARD_SELECTOR = [
  '.fx-card', '.sp3-card', '.sp3-panel', '.fx-toolbar',
  '[class*="-card"]:not([class*="-card-"])',
].join(', ');

export default function playPageEnter(panel) {
  if (!panel || typeof panel.querySelectorAll !== 'function') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const viewHeight = window.innerHeight;
  const cards = [...panel.querySelectorAll(CARD_SELECTOR)]
    .filter((el) => {
      if (el.closest('[role="dialog"], [aria-modal="true"]')) return false;
      // Skip cards inside another matched card (animate the outer one only).
      const parentCard = el.parentElement?.closest(CARD_SELECTOR);
      if (parentCard && panel.contains(parentCard)) return false;
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.top < viewHeight;
    })
    .map((el) => ({ el, box: el.getBoundingClientRect() }))
    .sort((a, b) => (a.box.top - b.box.top) || (a.box.left - b.box.left))
    .slice(0, 24);
  cards.forEach(({ el }, index) => {
    el.animate(
      { filter: ['blur(6px) brightness(0.75)', 'blur(0) brightness(1)'] },
      { duration: 420, delay: Math.min(index * 35, 420), easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'backwards' },
    );
  });
}
