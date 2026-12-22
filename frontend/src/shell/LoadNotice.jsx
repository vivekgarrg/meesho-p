import React, { useEffect, useSyncExternalStore } from "react";
import { useLocation } from "react-router-dom";
import { Alert, Button } from "../ui";
import { clearFailedReads, failedReads, watchReads } from "../lib/readHealth";

/**
 * Over a page when the server failed to give it something: without it, a figure
 * that never loaded reads as 0. Goes by itself once that read succeeds. Hidden
 * where the page already shows the failure in place (see .sh-loadnotice).
 */
export function LoadNotice({ onRetry }) {
  const { pathname } = useLocation();
  const failed = useSyncExternalStore(watchReads, failedReads);
  useEffect(() => clearFailedReads, [pathname]);
  if (![...failed.values()].includes(pathname)) return null;
  return (
    <div className="sh-loadnotice">
      <Alert tone="bad" title="Part of this page didn't load" actions={<Button size="sm" icon="refresh" onClick={() => { clearFailedReads(); onRetry(); }}>Load it again</Button>}>
        {navigator.onLine === false ? "You seem to be offline. " : "The server didn't answer properly. "}Figures here can be missing or show 0.
      </Alert>
    </div>
  );
}
