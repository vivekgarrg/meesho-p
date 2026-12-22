import React, { useState, useEffect, useCallback } from "react";
import { Badge, Button, C, Card, Icon, Input, Loading, R, Row, Stack, Stat, StatGrid, Table, Td, Th } from "../../ui";
import { API } from "../../lib/apiBase";

const STATUS_META = {
  mismatch: { label: "Mismatch", bg: C.badSoft, fg: C.bad, border: C.badLine },
  match: { label: "Match", bg: C.goodSoft, fg: C.good, border: C.goodLine },
  no_data: { label: "No Meesho data", bg: C.sunken, fg: C.muted, border: C.line },
  unset: { label: "Tax not set", bg: C.warnSoft, fg: C.warn, border: C.warnLine },
};
const pctTax = (v) => (v === null || v === undefined ? "—" : `${v}%`);

export function TaxCheckTab() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("mismatch");
  const [search, setSearch] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const p = new URLSearchParams({ status: filter });
      if (search) p.set("search", search);
      const r = await fetch(`${API}/tax-check/?${p}`);
      setData(await r.json());
    } finally { setLoading(false); }
  }, [filter, search]);

  useEffect(() => { load(); }, [load]);

  const k = data?.kpi || {};
  const rows = data?.results || [];

  const FILTERS = [
    ["mismatch", "Mismatched", k.mismatched],
    ["match", "Matched", k.matched],
    ["no_data", "No Meesho data", k.no_meesho_data],
    ["unset", "Tax not set", k.unset],
    ["all", "All", k.priced_skus],
  ];

  return (
    <Stack gap={16}>
      <div>
        <h1 style={{ fontSize: 20, fontWeight: 600, color: C.ink, margin: 0, display: "flex", alignItems: "center", gap: 8 }}>
          <Icon name="receipt" style={{ color: C.brand }} /> Tax Check
        </h1>
        <p style={{ color: C.faint, fontSize: 13, margin: "4px 0 0" }}>
          Compare the tax % you set on each SKU (in SKU Pricing) against the GST % Meesho actually charges on that SKU's payments.
        </p>
      </div>

      {/* KPIs (clickable → filter) */}
      <StatGrid>
        <Stat label="Priced SKUs" value={k.priced_skus ?? "—"} onClick={() => setFilter("all")} active={filter === "all"} />
        <Stat label="Mismatched" value={k.mismatched ?? "—"} sub="tax ≠ Meesho GST" onClick={() => setFilter("mismatch")} active={filter === "mismatch"} tone="bad" />
        <Stat label="Matched" value={k.matched ?? "—"} onClick={() => setFilter("match")} active={filter === "match"} tone="good" />
        <Stat label="No Meesho data" value={k.no_meesho_data ?? "—"} sub="no orders with GST" onClick={() => setFilter("no_data")} active={filter === "no_data"} />
        <Stat label="Unpriced (in orders)" value={k.unpriced_with_orders ?? "—"} sub="sold but no SKU price" tone="warn" />
      </StatGrid>

      {/* Filter chips + search */}
      <Row gap={10}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {FILTERS.map(([id, label, count]) => (
            <Button key={id} onClick={() => setFilter(id)} variant={filter === id ? "primary" : "secondary"} size="sm">
              {label}{count != null ? ` (${count})` : ""}
            </Button>
          ))}
        </div>
        <div style={{ position: "relative", marginLeft: "auto", minWidth: 220 }}>
          <Icon name="search" size={16} style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: C.faint }} />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="SKU / parent…" size="sm" />
        </div>
      </Row>

      <Card pad={false}>
        {loading ? (
          <Loading />
        ) : (

            <Table>
              <thead><tr><Th>SKU</Th><Th>Parent</Th><Th style={{ textAlign: "center" }}>Your Tax %</Th><Th style={{ textAlign: "center" }}>Meesho GST %</Th><Th style={{ textAlign: "center" }}>Diff</Th><Th style={{ textAlign: "center" }}>Orders</Th><Th>Status</Th></tr></thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr><Td colSpan={7} muted style={{ textAlign: "center" }}>No SKUs in this view.</Td></tr>
                ) : rows.map((r, i) => {
                  const m = STATUS_META[r.status] || STATUS_META.no_data;
                  return (
                    <tr key={r.sku_id}>
                      <Td>
                        <Badge tone="brand">{r.sku_id}</Badge>
                      </Td>
                      <Td nowrap muted style={{ maxWidth: 180, overflow: "hidden", textOverflow: "ellipsis" }} title={r.parent || ""}>{r.parent || "—"}</Td>
                      <Td strong style={{ textAlign: "center" }}>{pctTax(r.set_tax)}</Td>
                      <Td style={{ textAlign: "center" }}>
                        {pctTax(r.meesho_gst)}
                        {r.multiple_meesho && <span style={{ fontSize: 11, color: C.warn, marginLeft: 4 }} title={`Meesho GST varies across orders: ${r.meesho_values.join("%, ")}%`}>[{r.meesho_values.join(", ")}]</span>}
                      </Td>
                      <Td strong tone={r.diff ? "bad" : undefined} style={{ textAlign: "center" }}>
                        {r.diff === null || r.diff === undefined ? "—" : `${r.diff > 0 ? "+" : ""}${r.diff}`}
                      </Td>
                      <Td muted style={{ textAlign: "center" }}>{r.order_count}</Td>
                      <Td>
                        <span style={{ fontSize: 11, fontWeight: 600, padding: "2px 8px", borderRadius: R.full, background: m.bg, color: m.fg, border: `1px solid ${m.border}` }}>{m.label}</span>
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>

        )}
      </Card>

      <div style={{ fontSize: 12, color: C.faint, lineHeight: 1.6 }}>
        <b>Your Tax %</b> is from SKU Pricing (final price). <b>Meesho GST %</b> is the most common <code>product_gst_percent</code> Meesho
        reports for that SKU across its payment rows. A <b></b> means Meesho used more than one GST rate for the same SKU. Use this to
        correct the tax on mismatched SKUs so your cost/profit math matches what Meesho actually deducts.
      </div>
    </Stack>
  );
}
