import React from "react";
import { useLocation } from "react-router-dom";
import { Alert } from "../ui";
import { useCombinedView } from "../contexts/CombinedViewContext";

// Pages that merge their own data when Combined is on (see lib/combinedMerge.js)
// and so show their own "combined" indicator instead of this one.
const MERGE_AWARE_PATHS = ["/", "/sku-analysis", "/daily-profit", "/orders-panel"];

/**
 * On every page that doesn't merge businesses, while Combined is on: says that
 * its numbers are still one business's. A blind merge of every endpoint would be
 * wrong in places (two businesses' same-named SKU), so those pages don't try.
 */
export function CombinedViewNotice() {
  const { active, selected } = useCombinedView();
  const { pathname } = useLocation();
  if (!active || MERGE_AWARE_PATHS.includes(pathname)) return null;
  return (
    <Alert compact icon="layers">
      Combined view is on ({selected.size} businesses) — this screen still shows only the active business.
      Overview, SKU Analysis, Daily Profit and Orders Panel show them merged.
    </Alert>
  );
}
