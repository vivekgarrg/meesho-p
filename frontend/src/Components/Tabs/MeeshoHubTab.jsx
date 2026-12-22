import React, { useState, useEffect, useCallback } from "react";
import { Alert, Button, C, Card, Loading, PageHeader, Row, Segmented, Stack, StatusDot, ago } from "../../ui";
import { API } from "../../lib/apiBase";
import { useNavigate, useParams, useSearchParams, Navigate } from "react-router-dom";
import { MeeshoOrdersTab } from "./MeeshoOrdersTab";
import { MeeshoLiveInventoryTab } from "./MeeshoLiveInventoryTab";
import { MeeshoSyncTab } from "./MeeshoSyncTab";
import { MeeshoPaymentsTab } from "./MeeshoPaymentsTab";
import { MeeshoAdsTab } from "./MeeshoAdsTab";
import { MeeshoLinkingTab } from "./MeeshoLinkingTab";
import { MeeshoReturnsTab } from "./MeeshoReturnsTab";
import { MeeshoOtps } from "./MeeshoOtps";
import { MeeshoReturnAnalysis } from "./MeeshoReturnAnalysis";
import { SyncScheduleCard } from "./MeeshoSchedule";
import { AutomationCard, LatestLabels } from "./MeeshoAutomation";
import { LossAlerts } from "./LossAlerts";
import { MeeshoOverview } from "./MeeshoOverview";
import { SessionAlerts, ReconnectDialog, AccountsHealth } from "./MeeshoAccounts";

/*
 * Meesho — everything the Meesho panel sync does. Each section is its own page
 * in the sidebar's Meesho group (/meesho/<section>, navConfig.js), sharing this
 * header (sync health, Refresh everything, expired sessions):
 *
 *   Overview       what needs doing now, orders, money, stock, accounts
 *   Orders         one page, a tab per status (/meesho/orders/<status>):
 *                    Pending        accept new orders (on hold listed too)
 *                    Ready to ship  make labels, link packets
 *                    Shipped        with the courier; check every packet link
 *                    Cancelled      what was cancelled and why
 *   Order linking  AWB ↔ packet at the packing desk
 *   Returns        every return by status
 *   Return analysis  return rate by parent SKU / SKU / flag / reason, money lost, how to stop it
 *   OTPs           couriers' delivery OTPs
 *   Inventory      every SKU by parent; pause
 *   Payments       paid, upcoming, outstanding
 *   Ads            campaigns, spend, true ROI per catalog, auto-pause
 *   Settings       automation, Meesho accounts and their sessions
 *
 * Old links (/meesho-orders?tab=…) land on the matching page. A broken
 * session shows on every page, with Reconnect (password, or a pasted session).
 */

// The sections, their addresses and sidebar entries (navConfig.js lists the same).
export const MEESHO_SECTIONS = [
  { key: "overview", slug: "", label: "Overview", icon: "dashboard" },
  { key: "orders", slug: "orders", label: "Orders", icon: "inventory" },
  { key: "linking", slug: "linking", label: "Order linking", icon: "link" },
  { key: "returns", slug: "returns", label: "Returns", icon: "returns" },
  { key: "return-analysis", slug: "return-analysis", label: "Return analysis", icon: "trendDown" },
  { key: "otps", slug: "otps", label: "Delivery OTPs", icon: "key" },
  { key: "inventory", slug: "inventory", label: "Inventory", icon: "list" },
  { key: "payments", slug: "payments", label: "Payments", icon: "payments" },
  { key: "ads", slug: "ads", label: "Ads", icon: "campaign" },
  { key: "settings", slug: "settings", label: "Settings", icon: "settings" },
];
// The Orders page's tabs, one per Meesho order status.
export const ORDER_STATUSES = [
  { key: "pending", slug: "pending", label: "Pending", icon: "hand" },
  { key: "ready_to_ship", slug: "ready-to-ship", label: "Ready to ship", icon: "inventory" },
  { key: "shipped", slug: "shipped", label: "Shipped", icon: "truck" },
  { key: "cancelled", slug: "cancelled", label: "Cancelled", icon: "close" },
];
// Where each section lives now: the panel overview is a tab of Overview, the
// orders a tab of Orders, and linking is part of Order Scan.
export const meeshoPath = (key) => {
  if (key === "linking") return "/order-scan";
  if (key === "overview") return "/?section=panel";
  if (key === "orders") return "/orders";
  if (key === "returns") return "/return-analysis";
  if (key === "payments") return "/payments?section=panel";
  if (key === "settings") return "/business-profile?section=meesho";
  const status = ORDER_STATUSES.find((x) => x.key === key);
  if (status) return status.key === "pending" ? "/orders" : `/orders?status=${status.slug}`;
  const sec = MEESHO_SECTIONS.find((x) => x.key === key);
  return sec?.slug ? `/meesho/${sec.slug}` : "/?section=panel";
};
// Old ?tab= values (and keys) → a section.
const ALIASES = { sync: "settings", orders: "pending", rts: "ready_to_ship" };

/** /meesho-orders?tab=… (the page before it was split) → the matching page. */
export function MeeshoLegacyRedirect() {
  const [params] = useSearchParams();
  const asked = ALIASES[params.get("tab")] || params.get("tab");
  const known = MEESHO_SECTIONS.some((x) => x.key === asked) || ORDER_STATUSES.some((x) => x.key === asked);
  return <Navigate to={meeshoPath(known ? asked : "overview")} replace />;
}

/** The Orders page's status tabs, each with how many orders it holds. */
function StatusTabs({ current, counts, onPick }) {
  return (
    <Segmented label="Order status" value={current} onChange={onPick}
      options={ORDER_STATUSES.map((s) => ({ value: s.key, label: s.label, icon: s.icon, count: counts?.[s.key]?.count?.toLocaleString("en-IN") }))} />
  );
}

// forceSection / forceStatus: shown inside another page (Overview's Meesho panel
// tab, Orders' live tab) rather than at its own /meesho/<section> address.
export function MeeshoHubTab({ forceSection, forceStatus } = {}) {
  const navigate = useNavigate();
  const params = useParams();
  const embedded = forceSection != null;
  const section = embedded ? forceSection : params.section;
  const statusSlug = embedded ? forceStatus : params.status;
  // /meesho/pending … (when each status was its own page) → the Orders tab.
  const oldStatus = ORDER_STATUSES.find((x) => x.slug === section);
  const current = MEESHO_SECTIONS.find((x) => x.slug === (section || "")) || MEESHO_SECTIONS[0];
  const tab = current.key;
  const status = ORDER_STATUSES.find((x) => x.slug === statusSlug) || ORDER_STATUSES[0];
  const go = useCallback((key) => {
    navigate(meeshoPath(ALIASES[key] || key));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [navigate]);

  const [overview, setOverview] = useState(null);
  const [summary, setSummary] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [note, setNote] = useState(null);
  const [reconnect, setReconnect] = useState(null);

  const load = useCallback(async () => {
    const [ov, su] = await Promise.all([
      fetch(`${API}/meesho-orders/overview/`).catch(() => null),
      fetch(`${API}/meesho-orders/summary/`).catch(() => null),
    ]);
    if (ov?.ok) setOverview(await ov.json());
    if (su?.ok) setSummary(await su.json());
  }, []);
  const busy = overview?.businesses.some((b) => b.busy || b.logging_in);
  useEffect(() => {
    load();
    const t = setInterval(load, busy ? 5000 : 60000);
    return () => clearInterval(t);
  }, [load, busy]);

  const refreshAll = async () => {
    setRefreshing(true); setNote(null);
    try {
      const rs = await Promise.all(["meesho-orders/refresh/", "meesho-live-inventory/refresh/", "meesho-orders/payments/refresh/"]
        .map((p) => fetch(`${API}/${p}`, { method: "POST" }).catch(() => null)));
      setNote(rs.some((r) => r?.ok) ? { ok: true, text: "Reading orders, stock and payments from Meesho — the numbers update as each finishes." }
        : { ok: false, text: "Couldn't start a refresh — is a Meesho account connected?" });
      load();
    } finally { setRefreshing(false); }
  };

  const businesses = overview?.businesses || [];
  const connected = businesses.filter((b) => b.connected).length;
  const broken = businesses.filter((b) => b.needs_login).length;
  const failing = businesses.filter((b) => b.orders?.status === "FAILED" || b.inventory?.status === "FAILED" || b.payments?.status === "FAILED").length;
  const latest = businesses.map((b) => b.orders?.at).filter(Boolean).sort().pop();
  const health = !overview ? null
    : (!overview.queue || !overview.worker) ? { tone: "bad", text: !overview.queue ? "Job queue unreachable" : "Sync worker stopped" }
      : broken ? { tone: "bad", text: `${broken} session${broken === 1 ? "" : "s"} expired` }
        : failing ? { tone: "warn", text: `${failing} business${failing === 1 ? "" : "es"} with sync errors` }
          : connected ? { tone: "good", text: `In sync · ${ago(latest)}` } : { tone: "neutral", text: "Not connected" };
  if (oldStatus) return <Navigate to={meeshoPath(oldStatus.key)} replace />;
  // Sections that moved: their old addresses land where they are now.
  if (!embedded && (tab === "overview" || tab === "linking")) return <Navigate to={meeshoPath(tab)} replace />;
  if (!embedded && tab === "orders") return <Navigate to={meeshoPath(status.key)} replace />;
  if (!embedded && (tab === "return-analysis" || tab === "returns" || tab === "payments" || tab === "settings")) return <Navigate to={meeshoPath(tab === "return-analysis" ? "returns" : tab)} replace />;
  if (!overview) return <Loading />;

  const about = (
    <>
      Read from Meesho in the background for {connected} of {businesses.length} business{businesses.length === 1 ? "" : "es"}
      {businesses.length > 1 ? ` (${businesses.map((b) => b.business_name).join(", ")})` : ""}.
    </>
  );
  const refresh = (
    <Button icon="refresh" size={embedded ? "sm" : "md"} onClick={refreshAll} disabled={!connected} loading={refreshing}>Refresh everything</Button>
  );

  return (
    <Stack>
      {/* On its own address the section is a page; inside another page it only says how fresh it is. */}
      {embedded ? (
        <Row justify="space-between" gap={12}>
          <Row gap={12} style={{ fontSize: 13, color: C.muted, flex: "1 1 300px" }}>
            {health && <StatusDot tone={health.tone}>{health.text}</StatusDot>}
            <span>{about}</span>
          </Row>
          {refresh}
        </Row>
      ) : (
        <PageHeader title={current.label} meta={health && <StatusDot tone={health.tone}>{health.text}</StatusDot>} desc={about} actions={refresh} />
      )}

      <SessionAlerts businesses={businesses} isAdmin={overview.is_admin} onReconnect={setReconnect} />
      {(!overview.queue || !overview.worker) && (
        <Alert tone="warn">
          {!overview.queue ? "The job queue (Redis) can't be reached" : "The sync worker (Sidekiq) isn't running"} — nothing is read from Meesho, and nothing updates, until it is.
        </Alert>
      )}
      {note && <Alert tone={note.ok ? "good" : "bad"} compact onClose={() => setNote(null)}>{note.text}</Alert>}

      <div role="region" aria-label={current.label}>
        {tab === "overview" && (summary
          ? <MeeshoOverview summary={summary} overview={overview} go={go} onReconnect={setReconnect} />
          : <Loading />)}
        {tab === "orders" && (
          <Stack>
            <StatusTabs current={status.key} counts={summary?.orders.tabs} onPick={go} />
            {status.key === "ready_to_ship" && <LossAlerts />}
            <MeeshoOrdersTab status={status.key} key={status.key} />
            {status.key === "ready_to_ship" && <LatestLabels />}
          </Stack>
        )}
        {tab === "linking" && <MeeshoLinkingTab />}
        {tab === "returns" && <MeeshoReturnsTab part="returns" key="returns" />}
        {tab === "return-analysis" && <MeeshoReturnAnalysis key="return-analysis" />}
        {tab === "otps" && <MeeshoOtps key="otps" />}
        {tab === "inventory" && <MeeshoLiveInventoryTab embedded />}
        {tab === "payments" && <MeeshoPaymentsTab />}
        {tab === "ads" && <MeeshoAdsTab />}
        {tab === "settings" && (
          <Stack>
            <AutomationCard />
            <SyncScheduleCard isAdmin={overview.is_admin} />
            {overview.is_admin && (
              <Card title="Job queue"
                desc="Every job the sync worker runs — waiting, running, scheduled, retrying and failed — on Sidekiq's own dashboard. It asks for its own username and password."
                actions={<Button href="/sidekiq/" target="_blank" rel="noreferrer" size="sm" iconRight="open">Open job queue</Button>}>
                <div style={{ fontSize: 13, color: C.muted }}>
                  Queues: <b>critical</b> (Refresh, accept, labels, linking) and <b>default</b> (scheduled reads). The Cron tab shows the every-minute scheduler.
                </div>
              </Card>
            )}
            <Card title="Meesho accounts" pad={false}
              desc="One Meesho supplier account per business. When a session expires, log in again here — the sync picks up straight after.">
              <AccountsHealth businesses={businesses} isAdmin={overview.is_admin} onReconnect={setReconnect} />
            </Card>
            <Card title="This business's connection"
              desc={`The account of the business on screen — supplier details, schedule and recent runs.${businesses.length > 1 ? " Switch business at the top of the app to manage another." : ""}`}>
              <MeeshoSyncTab embedded />
            </Card>
          </Stack>
        )}
      </div>

      {reconnect && (
        <ReconnectDialog business={reconnect} onClose={() => { setReconnect(null); load(); }}
          onDone={() => { setNote({ ok: true, text: `${reconnect.business_name} is connected again — reading its data now.` }); setReconnect(null); load(); }} />
      )}
    </Stack>
  );
}
