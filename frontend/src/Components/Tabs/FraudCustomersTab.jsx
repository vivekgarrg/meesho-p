import React, { useState, useEffect, useCallback } from "react";
import {
  Alert, Badge, Button, C, Card, Code, Field, Icon, MONO, Modal, R, SearchInput, Spinner, Table, Td, Textarea, Th, Tooltip, confirm,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { FormControl, InputLabel, Select, ToggleButton, ToggleButtonGroup } from "@mui/material";

// ── helpers ───────────────────────────────────────────────────────────────────
const STATUS_STYLE = {
  DELIVERED: { bg: C.goodLine, color: C.good, border: C.good, label: "Delivered" },
  RETURN:    { bg: C.badSoft, color: C.bad, border: C.badLine, label: "Return"    },
  RTO:       { bg: C.warnLine, color: C.warn, border: C.warnLine, label: "RTO"       },
  CANCELLED: { bg: C.sunken, color: C.muted, border: C.line, label: "Cancelled" },
  PENDING:   { bg: C.infoSoft, color: C.info, border: C.infoLine, label: "Pending"   },
};

function StatusChip({ status, small }) {
  const s = STATUS_STYLE[status] || STATUS_STYLE.PENDING;
  return (
    <Badge>{s.label}</Badge>
  );
}

function ReturnMeter({ rate }) {
  const pct   = Math.round(rate * 100);
  const color = rate >= 0.5 ? C.bad : rate >= 0.25 ? C.warn : C.good;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 120 }}>
      <div style={{ flex: 1, height: 6, borderRadius: R.lg, background: C.line, overflow: "hidden" }}>
        <div style={{ width: `${pct}%`, height: "100%", borderRadius: R.lg, background: color }} />
      </div>
      <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 12, color, minWidth: 34, textAlign: "right" }}>{pct}%</div>
    </div>
  );
}

function RiskChip({ level }) {
  const MAP = {
    high:   { bg: C.badSoft, color: C.bad, border: C.badLine, label: "High Risk"  },
    medium: { bg: C.warnLine, color: C.warn, border: C.warnLine, label: "Medium"     },
    low:    { bg: C.goodLine, color: C.good, border: C.good, label: "Low Risk"   },
  };
  const s = MAP[level] || MAP.low;
  return (
    <Badge>{s.label}</Badge>
  );
}

// ── Block modal ───────────────────────────────────────────────────────────────
function BlockModal({ customer, onConfirm, onClose }) {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const handleConfirm = async () => { setSaving(true); await onConfirm(reason); setSaving(false); };

  if (!customer) return null;
  return (
    <Modal open onClose={onClose} title="Block Customer" size="md"
        footer={<><Button onClick={onClose}>Cancel</Button>
        <Button variant="dangerSolid" icon="block" onClick={handleConfirm} disabled={saving}>
          {saving ? "Blocking…" : "Confirm Block"}
        </Button></>}>
<>
        <div style={{ display: "flex", gap: "16px", marginBottom: "16px", flexWrap: "wrap" }}>
          <div>
            <div style={{ fontWeight: 600, fontSize: 16, color: C.ink }}>{customer.customer_name}</div>
            <div style={{ fontSize: 12, color: C.muted }}>
              {[customer.customer_address, customer.customer_city, customer.customer_state, customer.customer_pincode].filter(Boolean).join(", ")}
            </div>
          </div>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <Badge tone="bad">{`${customer.returned} Returns`}</Badge>
            <Badge>{`${customer.total_orders} Total Orders`}</Badge>
            <Badge tone="warn">{`${Math.round(customer.return_rate * 100)}% Return Rate`}</Badge>
          </div>
        </div>

        <Alert tone="warn" style={{ marginBottom: "14px" }}>
          This customer will be flagged on every future label parse. Block is based on <strong>return behaviour</strong>, not RTO.
        </Alert>

        <Field label="Reason for blocking (optional)"><Textarea value={reason} placeholder={`e.g. ${customer.returned} returns out of ${customer.total_orders} orders — suspected serial returner`} onChange={e => setReason(e.target.value)} rows={3} /></Field>
      </>
      </Modal>
  );
}

// ── Expanded customer detail ──────────────────────────────────────────────────
function CustomerDetail({ customer }) {
  return (
    <div style={{ padding: "16px 24px", background: C.warnSoft, borderTop: `2px solid ${C.warnLine}` }}>
      <div style={{ display: "flex", gap: "24px", flexWrap: "wrap" }}>

        {/* Address */}
        <div style={{ minWidth: 200 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: C.faint, marginBottom: "4px" }}>Address</div>
          <div style={{ fontSize: 12, color: C.ink2 }}>{customer.customer_address || "—"}</div>
          <div style={{ fontSize: 11, color: C.muted }}>{[customer.customer_city, customer.customer_state].filter(Boolean).join(", ")} {customer.customer_pincode}</div>
        </div>

        {/* SKU Breakdown */}
        <div style={{ flex: 1, minWidth: 320 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: C.faint, marginBottom: "8px" }}>
            SKU Breakdown ({customer.sku_breakdown?.length || 0} SKUs)
          </div>
          <div style={{ borderRadius: R.md, overflow: "hidden", border: `1px solid ${C.line}` }}>
            <Table dense>
              <thead>
                <tr>
                  <Th>SKU</Th><Th>Qty</Th><Th num>Orders</Th><Th>Delivered</Th><Th>Returned</Th><Th>RTO</Th>
                </tr>
              </thead>
              <tbody>
                {(customer.sku_breakdown || []).map(row => (
                  <tr key={row.sku} style={{ background: C.surface }}>
                    <Td>
                      <Badge tone="brand">{row.sku || "—"}</Badge>
                    </Td>
                    <Td strong style={{ fontFamily: MONO }}>{row.qty}</Td>
                    <Td num style={{ fontFamily: MONO }}>{row.orders}</Td>
                    <Td>
                      {row.delivered > 0 ? <Badge tone="good">{row.delivered}</Badge> : <span style={{ color: C.lineStrong }}>—</span>}
                    </Td>
                    <Td>
                      {row.returned > 0 ? <Badge tone="bad">{row.returned}</Badge> : <span style={{ color: C.lineStrong }}>—</span>}
                    </Td>
                    <Td>
                      {row.rto > 0 ? <Badge tone="warn">{row.rto}</Badge> : <span style={{ color: C.lineStrong }}>—</span>}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        </div>

        {/* Order History */}
        <div style={{ flex: 1, minWidth: 340 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: C.faint, marginBottom: "8px" }}>
            Order History ({customer.orders?.length || 0} orders)
          </div>
          <div style={{ maxHeight: 260, overflowY: "auto", borderRadius: R.md, border: `1px solid ${C.line}` }}>
            <Table dense>
              <thead>
                <tr>
                  <Th>Date</Th><Th>Order ID</Th><Th>SKU</Th><Th style={{ textAlign: "center" }}>Qty</Th><Th>Status</Th>
                </tr>
              </thead>
              <tbody>
                {(customer.orders || []).map((o, i) => (
                  <tr key={`${o.order_id}-${i}`} style={{ background: o.status === "RETURN" ? C.badSoft : C.surface }}>
                    <Td nowrap muted style={{ fontFamily: MONO }}>
                      {o.order_date ? o.order_date.slice(0, 10) : "—"}
                    </Td>
                    <Td>
                      <Tooltip title={o.order_id}>
                        <span style={{ fontFamily: MONO, fontSize: 11, color: C.faint }}>…{(o.order_id || "").slice(-10)}</span>
                      </Tooltip>
                    </Td>
                    <Td>
                      <span style={{ fontFamily: MONO, fontSize: 11, color: C.brand, fontWeight: 500 }}>{o.sku || "—"}</span>
                    </Td>
                    <Td style={{ fontFamily: MONO, textAlign: "center" }}>{o.qty}</Td>
                    <Td>
                      <StatusChip status={o.status} small />
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Customer row ──────────────────────────────────────────────────────────────
function CustomerRow({ customer, onBlock, expandedKey, setExpandedKey }) {
  const key      = `${customer.customer_name}|${customer.customer_pincode}`;
  const expanded = expandedKey === key;

  return (
    <>
      <tr onClick={() => setExpandedKey(expanded ? null : key)} style={{ background: customer.is_blocked ? C.badSoft
            : customer.risk_level === "high" ? C.badSoft
            : customer.risk_level === "medium" ? C.warnSoft
            : C.surface, cursor: "pointer" }}>
        {/* Expand toggle */}
        <Td style={{ width: 36 }}>
          {expanded ? <Icon name="up" size={20} style={{ color: C.faint }} /> : <Icon name="down" size={20} style={{ color: C.faint }} />}
        </Td>

        {/* Customer */}
        <Td style={{ minWidth: 180 }}>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "2px" }}>
              <div style={{ fontWeight: 600, fontSize: 13, color: C.ink }}>{customer.customer_name}</div>
              {customer.is_blocked && <Badge tone="bad">BLOCKED</Badge>}
            </div>
            <div style={{ fontSize: 11, color: C.muted }}>{[customer.customer_city, customer.customer_state].filter(Boolean).join(", ")} {customer.customer_pincode}</div>
          </div>
        </Td>

        {/* Order counts */}
        <Td style={{ textAlign: "center" }}>
          <span style={{ fontWeight: 600, fontSize: 20, color: C.ink }}>{customer.total_orders}</span>
        </Td>
        <Td style={{ textAlign: "center" }}>
          <span style={{ fontWeight: 600, fontSize: 16, color: C.good }}>{customer.delivered}</span>
        </Td>
        <Td style={{ textAlign: "center" }}>
          {customer.returned > 0
            ? <Code>{customer.returned}</Code>
            : <span style={{ color: C.lineStrong, fontSize: 14 }}>0</span>}
        </Td>
        <Td style={{ textAlign: "center" }}>
          {customer.rto > 0
            ? <Code>{customer.rto}</Code>
            : <span style={{ color: C.lineStrong, fontSize: 13 }}>0</span>}
        </Td>

        {/* Return rate */}
        <Td style={{ minWidth: 140 }}>
          <ReturnMeter rate={customer.return_rate} />
        </Td>

        {/* SKUs */}
        <Td style={{ maxWidth: 200 }}>
          <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
            {(customer.sku_breakdown || []).slice(0, 3).map(s => (
              <Code key={s.sku}>{s.sku || "?"}</Code>
            ))}
            {(customer.sku_breakdown || []).length > 3 && (
              <Badge>{`+${customer.sku_breakdown.length - 3}`}</Badge>
            )}
          </div>
        </Td>

        {/* Risk */}
        <Td>
          <RiskChip level={customer.risk_level} />
        </Td>

        {/* Last order */}
        <Td>
          <div style={{ fontSize: 11, color: C.muted, fontFamily: MONO }}>
            {customer.last_order ? customer.last_order.slice(0, 10) : "—"}
          </div>
        </Td>

        {/* Block action */}
        <Td onClick={e => e.stopPropagation()}>
          {customer.is_blocked
            ? <Badge tone="bad">Blocked</Badge>
            : (
              <Button variant="dangerSolid" size="sm" icon="block" onClick={() => onBlock(customer)}>
                Block
              </Button>
            )}
        </Td>
      </tr>

      {/* Expanded detail */}
      {expanded && (
        <tr>
          <Td colSpan={11}>
            <CustomerDetail customer={customer} />
          </Td>
        </tr>
      )}
    </>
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
  const [expandedKey, setExpandedKey] = useState(null);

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
    if (!(await confirm("Unblock this customer?"))) return;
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
    <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
      <BlockModal customer={blockTarget} onConfirm={reason => handleBlock(blockTarget, reason)} onClose={() => setBlockTarget(null)} />

      {/* Header */}
      <div>
        <div style={{ fontWeight: 600, fontSize: 20, color: C.ink, marginBottom: "4px" }}>Fraud / Return Customers</div>
        <div style={{ fontSize: 13, color: C.faint }}>
          Customers grouped by same name + same address. Risk is based on <strong>RETURN rate</strong> (not RTO). Block a customer to get a warning on future label uploads.
        </div>
      </div>

      {/* KPI strip */}
      <div style={{ display: "flex", gap: "14px", flexWrap: "wrap" }}>
        {[
          { label: "High Risk",      value: highCount,        color: C.bad, bg: C.badSoft },
          { label: "Medium Risk",    value: medCount,         color: C.warn, bg: C.warnLine },
          { label: "Total Suspects", value: suspects.length,  color: C.info,   bg: C.infoSoft },
          { label: "Total Returns",  value: returnCount,      color: C.bad, bg: C.badSoft },
          { label: "Blocked",        value: blocked.length,   color: C.ink2, bg: C.sunken },
        ].map(k => (
          <Card key={k.label} style={{ minWidth: 130, flex: "1 1 130px" }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: C.faint, marginBottom: "4px" }}>{k.label}</div>
            <div style={{ fontSize: 24, fontWeight: 600, fontFamily: MONO, color: k.color }}>{k.value}</div>
          </Card>
        ))}
      </div>

      {/* View toggle */}
      <ToggleButtonGroup value={activeView} exclusive onChange={(_, v) => v && setActiveView(v)} size="small">
        <ToggleButton value="suspects" sx={{ textTransform: "none", fontWeight: 500 }}>Suspect Analysis</ToggleButton>
        <ToggleButton value="blocked"  sx={{ textTransform: "none", fontWeight: 500 }}>Blocked ({blocked.length})</ToggleButton>
      </ToggleButtonGroup>

      {/* ── Suspects view ── */}
      {activeView === "suspects" && (
        <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>

          {/* Filter bar */}
          <Card style={{ display: "flex", gap: "12px", flexWrap: "wrap", alignItems: "center" }}>
            <SearchInput value={searchQ} onChange={setSearchQ} placeholder="Search name, pincode, city, address…" style={{ width: 260 }} />
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: C.muted }}>Risk:</div>
              {["all","high","medium","low"].map(r => (
                <Button key={r} variant={riskFilter === r ? "primary" : "secondary"} size="sm" onClick={() => setRiskFilter(r)} style={{ minWidth: 56 }}>
                  {r.charAt(0).toUpperCase() + r.slice(1)}
                </Button>
              ))}
            </div>
            <FormControl size="small" sx={{ minWidth: 110 }}>
              <InputLabel>Min orders</InputLabel>
              <Select value={minOrders} label="Min orders" onChange={e => setMinOrders(Number(e.target.value))}>
                {[1,2,3,5,10].map(n => <option key={n} value={n}>{n}</option>)}
              </Select>
            </FormControl>
            {loading && <Spinner size={18} />}
          </Card>

          {/* Risk legend */}
          <Card tone="warn">
            <div style={{ fontSize: 11, fontWeight: 600, color: C.warn, marginBottom: "6px" }}>How risk is calculated (based on RETURN, not RTO)</div>
            <div style={{ display: "flex", gap: "20px", flexWrap: "wrap" }}>
              <div style={{ fontSize: 12, color: C.ink2 }}><strong style={{ color: C.bad }}>High Risk</strong> — Return rate ≥ 50% OR ≥ 3 returns</div>
              <div style={{ fontSize: 12, color: C.ink2 }}><strong style={{ color: C.warn }}>Medium</strong> — Return rate ≥ 25% OR ≥ 2 returns</div>
              <div style={{ fontSize: 12, color: C.ink2 }}><strong style={{ color: C.good }}>Low</strong> — below thresholds</div>
              <div style={{ fontSize: 11, color: C.faint }}>Only customers with ≥ {minOrders} orders shown · Click row to expand full history</div>
            </div>
          </Card>

          {/* Table */}
          {!loading && filtered.length === 0 ? (
            <Card style={{ textAlign: "center" }}>
              <div style={{ color: C.faint }}>No customers found matching the current filters.</div>
            </Card>
          ) : (
            <Card pad={false}>
              <div style={{ padding: "12px 18px 8px", display: "flex", alignItems: "center", gap: "10px" }}>
                <div style={{ fontWeight: 600, fontSize: 14, color: C.ink }}>Customer Risk Analysis</div>
                <Badge>{`${filtered.length} customers`}</Badge>
                <div style={{ fontSize: 11, color: C.faint, marginLeft: "auto" }}>Click any row to see full order history &amp; SKU breakdown</div>
              </div>
              <div style={{ overflowX: "auto" }}>
                <Table dense>
                  <thead>
                    <tr>
                      {[
                        ["",         "center", 36 ],
                        ["Customer", "left",   200],
                        ["Orders",   "center", 70 ],
                        ["Delivered","center", 80 ],
                        ["Returned", "center", 80 ],
                        ["RTO",      "center", 65 ],
                        ["Return Rate","left", 150],
                        ["SKUs",     "left",   200],
                        ["Risk",     "center", 110],
                        ["Last Order","left",  100],
                        ["Action",   "center", 90 ],
                      ].map(([h, a, w]) => (
                        <Th key={h || "exp"} style={{ minWidth: w }}>
                          {h}
                        </Th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map(customer => (
                      <CustomerRow
                        key={`${customer.customer_name}|${customer.customer_pincode}`}
                        customer={customer}
                        onBlock={setBlockTarget}
                        expandedKey={expandedKey}
                        setExpandedKey={setExpandedKey}
 />
                    ))}
                  </tbody>
                </Table>
              </div>
            </Card>
          )}
        </div>
      )}

      {/* ── Blocked customers view ── */}
      {activeView === "blocked" && (
        <Card pad={false}>
          <div style={{ padding: "12px 18px 8px", display: "flex", alignItems: "center", gap: "10px" }}>
            <div style={{ fontWeight: 600, fontSize: 14, color: C.ink }}>Blocked Customers</div>
            <Badge tone="bad">{blocked.length}</Badge>
          </div>
          <div style={{ overflowX: "auto" }}>
            <Table dense>
              <thead>
                <tr>
                  {[["Customer","left",180],["Address","left",200],["Pincode","left",90],["Reason","left",200],["Blocked On","left",110],["Action","center",100]].map(([h,a,w]) => (
                    <Th key={h} style={{ minWidth: w }}>{h}</Th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {blocked.map(bc => (
                  <tr key={bc.id} style={{ background: C.surface }}>
                    <Td>
                      <div style={{ fontWeight: 600, fontSize: 13, color: C.ink }}>{bc.customer_name}</div>
                      <div style={{ fontSize: 11, color: C.muted }}>{[bc.customer_city, bc.customer_state].filter(Boolean).join(", ")}</div>
                    </Td>
                    <Td>
                      <div style={{ fontSize: 12, color: C.ink2 }}>{bc.customer_address || "—"}</div>
                    </Td>
                    <Td>
                      <span style={{ fontFamily: MONO, fontSize: 12, color: C.muted }}>{bc.customer_pincode}</span>
                    </Td>
                    <Td>
                      <div style={{ fontSize: 12, color: C.muted, fontStyle: bc.reason ? "normal" : "italic" }}>
                        {bc.reason || "No reason given"}
                      </div>
                    </Td>
                    <Td>
                      <div style={{ fontSize: 11, fontFamily: MONO, color: C.faint }}>
                        {new Date(bc.blocked_at).toLocaleDateString("en-IN")}
                      </div>
                    </Td>
                    <Td style={{ textAlign: "center" }}>
                      <Button size="sm" icon="checkCircle" onClick={() => handleUnblock(bc.id)}>
                        Unblock
                      </Button>
                    </Td>
                  </tr>
                ))}
                {blocked.length === 0 && (
                  <tr>
                    <Td colSpan={6} muted style={{ textAlign: "center" }}>No blocked customers</Td>
                  </tr>
                )}
              </tbody>
            </Table>
          </div>
        </Card>
      )}
    </div>
  );
}
