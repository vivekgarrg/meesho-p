import React, { useState, useEffect, useCallback } from "react";
import {
  Alert, Badge, Button, Card, Code, Columns, Count, EmptyState, Facts, Field, FilterChips, Loading, Meter, Modal, PageHeader, Pagination,
  SearchInput, Select, Stack, Stat, StatGrid, Tabs, Textarea, Toolbar, confirm, dayLabel, num,
} from "../../ui";
import { API } from "../../lib/apiBase";

// ── helpers ───────────────────────────────────────────────────────────────────
const STATUS = { DELIVERED: ["Delivered", "good"], RETURN: ["Return", "bad"], RTO: ["RTO", "warn"], CANCELLED: ["Cancelled", "neutral"], PENDING: ["Pending", "info"] };
const RISK = { high: ["High", "bad"], medium: ["Medium", "warn"], low: ["Low", "neutral"] };
const PAGE = 50;
const personKey = (c) => `${c.customer_name}|${c.customer_pincode}`;
const place = (c) => [[c.customer_city, c.customer_state].filter(Boolean).join(", "), c.customer_pincode].filter(Boolean).join(" ");

function ReturnRate({ rate }) {
  const pct = Math.round(rate * 100);
  return <span className="ui-rate-cell"><Meter value={pct} tone={rate >= 0.5 ? "bad" : rate >= 0.25 ? "warn" : "good"} /><b>{pct}%</b></span>;
}

// ── Block modal ───────────────────────────────────────────────────────────────
function BlockModal({ customer, onConfirm, onClose }) {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const handleConfirm = async () => { setSaving(true); await onConfirm(reason); setSaving(false); };

  if (!customer) return null;
  return (
    <Modal open onClose={onClose} title={`Block ${customer.customer_name}?`} desc={[customer.customer_address, place(customer)].filter(Boolean).join(", ")} size="md"
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="dangerSolid" icon="block" onClick={handleConfirm} loading={saving}>Block customer</Button></>}>
      <Stack gap={14}>
        <Facts items={[["Orders", num(customer.total_orders)], ["Returns", num(customer.returned)], ["Return rate", `${Math.round(customer.return_rate * 100)}%`]]} />
        <Alert tone="warn">You'll get a warning each time a label for this customer is read. Block for returns, not for RTO.</Alert>
        <Field label="Reason" optional><Textarea value={reason} placeholder={`e.g. ${customer.returned} returns out of ${customer.total_orders} orders`} onChange={(e) => setReason(e.target.value)} rows={3} /></Field>
      </Stack>
    </Modal>
  );
}

// ── Expanded customer detail ──────────────────────────────────────────────────
const some = (v, tone) => (v > 0 ? <Badge tone={tone}>{v}</Badge> : <span className="ui-muted">—</span>);

function CustomerDetail({ customer }) {
  return (
    <Stack gap={14}>
      <Facts items={[["Address", customer.customer_address], ["City", place(customer)]]} />
      <div className="ui-halves">
        <Card pad={false} title={<>By SKU <Count>{customer.sku_breakdown?.length || 0}</Count></>}>
          <Columns dense rows={customer.sku_breakdown || []} rowKey={(r) => r.sku} maxHeight={280} empty="No SKUs." cols={[
            { label: "SKU", render: (r) => <Code>{r.sku || "—"}</Code> },
            { label: "Pieces", num: true, render: (r) => r.qty },
            { label: "Orders", num: true, render: (r) => r.orders },
            { label: "Delivered", num: true, render: (r) => some(r.delivered, "good") },
            { label: "Returned", num: true, render: (r) => some(r.returned, "bad") },
            { label: "RTO", num: true, render: (r) => some(r.rto, "warn") },
          ]} />
        </Card>
        <Card pad={false} title={<>Orders <Count>{customer.orders?.length || 0}</Count></>}>
          <Columns dense rows={customer.orders || []} rowKey={(o, i) => `${o.order_id}-${i}`} maxHeight={280} empty="No orders." cols={[
            { label: "Date", nowrap: true, muted: true, render: (o) => dayLabel(o.order_date) },
            { label: "Order", render: (o) => <span title={o.order_id}><Code muted>…{(o.order_id || "").slice(-10)}</Code></span> },
            { label: "SKU", render: (o) => <Code>{o.sku || "—"}</Code> },
            { label: "Pieces", num: true, render: (o) => o.qty },
            { label: "Status", nowrap: true, render: (o) => { const [label, tone] = STATUS[o.status] || STATUS.PENDING; return <Badge tone={tone}>{label}</Badge>; } },
          ]} />
        </Card>
      </div>
    </Stack>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// Main Tab
// ═══════════════════════════════════════════════════════════════════════════════
export function FraudCustomersTab() {
  const [suspects,    setSuspects]    = useState([]);
  const [blocked,     setBlocked]     = useState([]);
  const [loading,     setLoading]     = useState(false);
  const [riskFilter,  setRiskFilter]  = useState("all");
  const [searchQ,     setSearchQ]     = useState("");
  const [minOrders,   setMinOrders]   = useState(2);
  const [blockTarget, setBlockTarget] = useState(null);
  const [activeView,  setActiveView]  = useState("suspects");
  const [page,        setPage]        = useState(1);

  const loadSuspects = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({ min_orders: minOrders, ...(riskFilter !== "all" && { risk: riskFilter }) });
    try {
      const r = await fetch(`${API}/fraud-customers/?${params}`);
      if (r.ok) setSuspects((await r.json()).results || []);
    } finally { setLoading(false); }
  }, [minOrders, riskFilter]);

  const loadBlocked = useCallback(async () => {
    const r = await fetch(`${API}/blocked-customers/`);
    if (r.ok) setBlocked((await r.json()).results || []);
  }, []);

  useEffect(() => { loadSuspects(); loadBlocked(); }, [loadSuspects, loadBlocked]);
  useEffect(() => { setPage(1); }, [riskFilter, searchQ, minOrders]);

  const handleBlock = async (customer, reason) => {
    await fetch(`${API}/blocked-customers/`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customer_name:    customer.customer_name,
        customer_pincode: customer.customer_pincode,
        customer_city:    customer.customer_city,
        customer_state:   customer.customer_state,
        reason,
      }),
    });
    setBlockTarget(null);
    await Promise.all([loadSuspects(), loadBlocked()]);
  };

  const handleUnblock = async (id) => {
    if (!(await confirm({ title: "Unblock this customer?", body: "You won't be warned about their orders any more.", action: "Unblock" }))) return;
    await fetch(`${API}/blocked-customers/${id}/`, { method: "DELETE" });
    await Promise.all([loadSuspects(), loadBlocked()]);
  };

  const filtered = suspects.filter(s => {
    if (!searchQ) return true;
    const q = searchQ.toLowerCase();
    return (
      s.customer_name.toLowerCase().includes(q) ||
      s.customer_pincode.includes(q) ||
      (s.customer_city || "").toLowerCase().includes(q) ||
      (s.customer_address || "").toLowerCase().includes(q)
    );
  });

  const highCount   = suspects.filter(s => s.risk_level === "high").length;
  const medCount    = suspects.filter(s => s.risk_level === "medium").length;
  const returnCount = suspects.reduce((s, c) => s + c.returned, 0);

  return (
    <Stack>
      <BlockModal customer={blockTarget} onConfirm={(reason) => handleBlock(blockTarget, reason)} onClose={() => setBlockTarget(null)} />
      <PageHeader title="Fraud watch" desc="Customers grouped by name and address, by how often they return (RTO isn't counted). Block one to be warned when their next label is read." />
      <StatGrid>
        <Stat label="High risk" value={num(highCount)} tone={highCount ? "bad" : undefined} />
        <Stat label="Medium risk" value={num(medCount)} tone={medCount ? "warn" : undefined} />
        <Stat label="Repeat customers" value={num(suspects.length)} sub={`${minOrders} orders or more`} />
        <Stat label="Their returns" value={num(returnCount)} />
        <Stat label="Blocked" value={num(blocked.length)} />
      </StatGrid>
      <Tabs value={activeView} onChange={setActiveView} tabs={[{ key: "suspects", label: "Customers", icon: "person" }, { key: "blocked", label: "Blocked", icon: "block", count: blocked.length }]} />

      {activeView === "suspects" && (
        <Card pad={false}>
          <Toolbar inCard right={<Select aria-label="Fewest orders" value={minOrders} onChange={(e) => setMinOrders(Number(e.target.value))}>{[1, 2, 3, 5, 10].map((n) => <option key={n} value={n}>{n === 1 ? "1 order or more" : `${n} orders or more`}</option>)}</Select>}>
            <SearchInput value={searchQ} onChange={setSearchQ} placeholder="Search name, pincode, city or address" />
            <FilterChips label="Risk" value={riskFilter} onChange={setRiskFilter} options={[{ value: "all", label: "All" }, { value: "high", label: "High" }, { value: "medium", label: "Medium" }, { value: "low", label: "Low" }]} />
          </Toolbar>
          {loading ? <Loading /> : (
            <Columns rows={filtered.slice((page - 1) * PAGE, page * PAGE)} rowKey={personKey} minWidth={940} empty="No customers match." detail={(c) => <CustomerDetail customer={c} />} cols={[
              { label: "Customer", render: (c) => <span className="ui-twoline"><strong>{c.customer_name} {c.is_blocked && <Badge tone="bad">Blocked</Badge>}</strong><small>{place(c)}</small></span> },
              { label: "Risk", render: (c) => { const [label, tone] = RISK[c.risk_level] || RISK.low; return <Badge tone={tone}>{label}</Badge>; } },
              { label: "Orders", num: true, strong: true, render: (c) => num(c.total_orders) },
              { label: "Delivered", num: true, render: (c) => num(c.delivered) },
              { label: "Returned", num: true, tone: (c) => (c.returned > 0 ? "bad" : undefined), render: (c) => num(c.returned) },
              { label: "RTO", num: true, render: (c) => num(c.rto) },
              { label: "Return rate", render: (c) => <ReturnRate rate={c.return_rate} /> },
              { label: "SKUs", num: true, render: (c) => num((c.sku_breakdown || []).length) },
              { label: "Last order", nowrap: true, muted: true, render: (c) => dayLabel(c.last_order) },
              { label: "", num: true, render: (c) => !c.is_blocked && <Button variant="danger" size="sm" onClick={(e) => { e.stopPropagation(); setBlockTarget(c); }}>Block</Button> },
            ]} />
          )}
          <Pagination page={page} pageSize={PAGE} total={filtered.length} onChange={setPage} />
          <p className="ui-foot">High risk: half or more of their orders returned, or 3 returns or more. Medium: a quarter or more, or 2 returns or more. Low: anything below that.</p>
        </Card>
      )}

      {activeView === "blocked" && (
        <Card pad={false}>
          {blocked.length === 0 ? <EmptyState icon="shield" title="No blocked customers">Block one from the Customers tab to be warned about their next order.</EmptyState> : (
            <Columns rows={blocked} rowKey={(c) => c.id} minWidth={760} cols={[
              { label: "Customer", render: (c) => <span className="ui-twoline"><strong>{c.customer_name}</strong><small>{place(c)}</small></span> },
              { label: "Address", render: (c) => c.customer_address || "—" },
              { label: "Reason", render: (c) => c.reason || <span className="ui-muted">No reason given</span> },
              { label: "Blocked", nowrap: true, muted: true, render: (c) => dayLabel(c.blocked_at) },
              { label: "", num: true, render: (c) => <Button size="sm" onClick={() => handleUnblock(c.id)}>Unblock</Button> },
            ]} />
          )}
        </Card>
      )}
    </Stack>
  );
}
