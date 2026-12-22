import React, { useEffect, useState } from "react";
import { C, fmt } from "../../ui";
import { API } from "../../lib/apiBase";
import { useDateFilter } from "../../contexts/DateFilterContext";

/*
 * Pieces shared by the Flipkart views: reading a Flipkart endpoint for the
 * period on screen, its order and payment states, and signed amounts.
 */

/**
 * GET a business-scoped Flipkart endpoint, scoped to the global period filter.
 * Keeps the previous result on screen while the next one loads, so paging and
 * filtering don't flash an empty table.
 */
export function useFlipkartApi(path, params = {}) {
  const { range } = useDateFilter();
  const [state, setState] = useState({ data: null, loading: true, error: null });
  const [tick, setTick] = useState(0);
  const key = JSON.stringify([path, params, range, tick]);

  useEffect(() => {
    const ctrl = new AbortController();
    setState((s) => ({ ...s, loading: true, error: null }));
    const q = new URLSearchParams();
    if (range.date_from) q.set('date_from', range.date_from);
    if (range.date_to) q.set('date_to', range.date_to);
    Object.entries(params).forEach(([k, v]) => {
      if (v !== '' && v != null) q.set(k, v);
    });
    fetch(`${API}${path}?${q}`, { signal: ctrl.signal })
      .then(async (r) => {
        const d = await r.json().catch(() => null);
        if (!r.ok) throw new Error(d?.error || d?.detail || `Request failed (${r.status})`);
        return d;
      })
      .then((data) => setState({ data, loading: false, error: null }))
      .catch((e) => {
        if (e.name !== 'AbortError') setState({ data: null, loading: false, error: e.message });
      });
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return { ...state, reload: () => setTick((t) => t + 1) };
}

/** "from=…&to=…" for the existing per-SKU endpoint, which takes the period as a query string. */
export function useDateQuery() {
  const { range } = useDateFilter();
  const q = new URLSearchParams();
  if (range.date_from) q.set('date_from', range.date_from);
  if (range.date_to) q.set('date_to', range.date_to);
  return q.toString();
}

// ── States ────────────────────────────────────────────────────────────────────
// `tone` for badges, `color` for a chart's slices.

export const ORDER_STATUS_META = {
  DELIVERED: { label: "Delivered", tone: "good", color: C.good },
  RETURNED: { label: "Returned", tone: "bad", color: C.bad },
  RETURN_REQUESTED: { label: "Return requested", tone: "warn", color: C.warn },
  CANCELLED: { label: "Cancelled", tone: "neutral", color: C.faint },
  READY_TO_SHIP: { label: "Ready to ship", tone: "info", color: C.info },
};

// Payment-group outcomes (what the settlement says happened to the order).
export const GROUP_STATUS_META = {
  DELIVERED: ORDER_STATUS_META.DELIVERED,
  RETURN: { label: "Customer return", tone: "bad", color: C.bad },
  RTO: { label: "RTO (courier return)", tone: "warn", color: C.warn },
  // Cancelled before delivery (Orders report, or settled at exactly 0): no item cost.
  CANCELLED: ORDER_STATUS_META.CANCELLED,
};

export const HIDDEN_AMOUNT = "₹ ••••••";

/** An amount with its sign and colour: +₹120.00 / −₹35.50 */
export function Signed({ value, hidden }) {
  if (hidden) return <span className="ui-faint">{HIDDEN_AMOUNT}</span>;
  if (value === null || value === undefined) return <span className="ui-faint">—</span>;
  const n = Number(value);
  return (
    <span className="ui-num" style={{ fontWeight: 600, color: n < 0 ? C.bad : n > 0 ? C.good : C.faint }}>
      {n > 0 ? "+" : ""}{fmt(n)}
    </span>
  );
}

/** Debounce a fast-changing value (a search box) before it becomes a request. */
export function useDebounced(value, ms = 350) {
  const [out, setOut] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setOut(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return out;
}
