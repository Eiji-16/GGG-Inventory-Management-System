/* ===== PER-VARIANT REORDER POINTS (2026-12-08, IT experts) =====
   Loads /api/variant-policies (the server works out each variant's stock,
   reorder point and status; saved in app_settings, no migration).
   `trigger` = anything that changes when the data reloads (e.g. the
   safetyStock policies object), so the variant numbers follow. */
import { useCallback, useEffect, useState } from 'react';
import apiFetch from '../apiFetch';

export function useVariantPolicies(trigger) {
  const [data, setData] = useState({});
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    let active = true;
    apiFetch('/api/variant-policies', { cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => {
        if (active && body && typeof body === 'object' && !Array.isArray(body)) setData(body);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [trigger, reloadKey]);
  const reload = useCallback(() => setReloadKey((key) => key + 1), []);
  return [data, reload];
}

/** One variant of one product (names match with any capital letters), or null. */
export function variantPolicyFor(data, productId, variantName) {
  const name = String(variantName || '').trim().toLowerCase();
  if (!name) return null;
  return (data?.[productId]?.variants || []).find((variant) => variant.name.toLowerCase() === name) || null;
}

/** Variants of a product that are Low, Critical or Out. */
export function lowVariantsOf(data, productId) {
  return (data?.[productId]?.variants || []).filter((variant) => variant.status !== 'healthy');
}

/** Same status words Stock Control uses for a whole product. */
export const variantStatusClass = (status) => ({ out: 'outofstock', critical: 'critical', low: 'low', healthy: 'healthy' })[status] || null;
