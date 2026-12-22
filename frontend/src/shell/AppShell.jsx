import React, { useEffect, useState } from "react";
import { Card, EmptyState, Loading, useIsTablet } from "../ui";
import { Navigate, useLocation } from "react-router-dom";
import { useAccess } from "../contexts/AccessContext";
import { useBusiness } from "../contexts/BusinessContext";
import { useSettlementMode } from "../contexts/SettlementModeContext";
import { itemVisible, navItemFor } from "../navConfig";
import { CombinedViewNotice } from "./CombinedViewNotice";
import { ErrorBoundary } from "./ErrorBoundary";
import { FlipkartLoginNotice } from "./FlipkartLoginNotice";
import { LoadNotice } from "./LoadNotice";
import { Sidebar } from "./Sidebar";
import { TopBar } from "./TopBar";
import "./shell.css";

/** The frame every signed-in page sits in: sidebar, top bar, notices, then the page (children: the routes). */
export function AppShell({ children }) {
  const { activeBusinessId } = useBusiness();
  const { mode: settlementMode } = useSettlementMode();
  const { pathname } = useLocation();
  // Below 1024px (phones and tablets alike) the sidebar is a drawer.
  const drawer = useIsTablet();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("sidebar_collapsed") === "true");
  const [open, setOpen] = useState(false);
  const [reads, setReads] = useState(0);

  useEffect(() => { localStorage.setItem("sidebar_collapsed", String(collapsed)); }, [collapsed]);

  // Shut the drawer on navigation, and when the window grows back to a laptop's —
  // otherwise it would lie over the sidebar that has just come back.
  useEffect(() => { setOpen(false); }, [pathname, drawer]);
  // Full-screen pages that hide the top bar (the phone Order Scan desk) open
  // the menu with this event, so every other page stays one tap away.
  useEffect(() => {
    const show = () => setOpen(true);
    const esc = (e) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("app:open-menu", show);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("app:open-menu", show); window.removeEventListener("keydown", esc); };
  }, []);

  return (
    <div className="sh">
      <Sidebar collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)} drawer={drawer} open={open} onClose={() => setOpen(false)} />
      {drawer && open && <button type="button" className="sh-scrim" aria-label="Close menu" onClick={() => setOpen(false)} />}
      <div className="sh-body">
        <TopBar showMenu={drawer} onOpenMenu={() => setOpen(true)} />
        {/* Keyed by business + settled-only, so changing either reads the page's
            data afresh against the new scope (see SettlementModeContext). "Load it
            again", when a read failed, does the same. */}
        <main className="sh-main" key={`${activeBusinessId ?? "none"}-${settlementMode}-${reads}`}>
          <div className="sh-page">
            <div className="sh-notices"><FlipkartLoginNotice /><CombinedViewNotice /><LoadNotice onRetry={() => setReads((n) => n + 1)} /></div>
            <ErrorBoundary resetKey={pathname} label={pathname}>
              <RouteGuard>
                <React.Suspense fallback={<Loading />}>{children}</React.Suspense>
              </RouteGuard>
            </ErrorBoundary>
          </div>
        </main>
      </div>
    </div>
  );
}

/**
 * Keeps the URL bar honest: hiding a sidebar link doesn't stop someone typing
 * the path, so a restricted area redirects to the first area they can reach.
 * The server enforces the same rules on the API, so this is about not showing a
 * broken page rather than about secrecy.
 */
function RouteGuard({ children }) {
  const { pathname } = useLocation();
  const { loading, isPathVisible, landingPath, hasAnyAccess } = useAccess();

  // Don't decide anything until the rules are known, otherwise a page refresh
  // would briefly render a tab the user isn't allowed to see.
  if (loading) return <Loading />;

  if (!hasAnyAccess) {
    return (
      <Card>
        <EmptyState icon="lock" title="No areas enabled">
          Your account doesn't have access to any part of the app yet. Ask an administrator to enable the areas you need.
        </EmptyState>
      </Card>
    );
  }

  const item = navItemFor(pathname);
  // An unknown path falls through to the catch-all route.
  if (item && !itemVisible(item, isPathVisible) && landingPath) return <Navigate to={landingPath} replace />;
  return children;
}
