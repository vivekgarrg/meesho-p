import React, { useState, useEffect, useCallback } from "react";
import { Badge, Card, Code, Columns, FilterChips, Loading, PageHeader, SearchInput, Stack, Stat, StatGrid, Toolbar, num } from "../../ui";
import { API } from "../../lib/apiBase";

const STATUS = { mismatch: ["Mismatch", "bad"], match: ["Match", "good"], no_data: ["No Meesho data", "neutral"], unset: ["Tax not set", "warn"] };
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

  const kpi = (v) => (v == null ? "—" : num(v));

  return (
    <Stack>
      <PageHeader title="Tax check" desc="The tax you set on each SKU in SKU pricing, against the GST Meesho actually charges on that SKU's payments." />
      <StatGrid>
        <Stat label="Priced SKUs" value={kpi(k.priced_skus)} onClick={() => setFilter("all")} active={filter === "all"} />
        <Stat label="Mismatched" value={kpi(k.mismatched)} sub="Your tax isn't Meesho's GST" onClick={() => setFilter("mismatch")} active={filter === "mismatch"} tone="bad" />
        <Stat label="Matched" value={kpi(k.matched)} onClick={() => setFilter("match")} active={filter === "match"} tone="good" />
        <Stat label="No Meesho data" value={kpi(k.no_meesho_data)} sub="No orders with GST yet" onClick={() => setFilter("no_data")} active={filter === "no_data"} />
        <Stat label="No price set" value={kpi(k.unpriced_with_orders)} sub="Sold, but not in SKU pricing" tone="warn" />
      </StatGrid>

      <Card pad={false}>
        <Toolbar inCard>
          <SearchInput value={search} onChange={setSearch} placeholder="Search SKU or parent" />
          <FilterChips label="Tax status" value={filter} onChange={setFilter} options={FILTERS.map(([value, label, count]) => ({ value, label, count }))} />
        </Toolbar>
        {loading ? <Loading /> : (
          <Columns rows={rows} rowKey={(r) => r.sku_id} minWidth={720} empty="No SKUs in this view." cols={[
            { label: "SKU", render: (r) => <Code>{r.sku_id}</Code> },
            { label: "Parent", muted: true, render: (r) => r.parent || "—" },
            { label: "Your tax", num: true, strong: true, render: (r) => pctTax(r.set_tax) },
            { label: "Meesho's GST", num: true, render: (r) => <>{pctTax(r.meesho_gst)}{r.multiple_meesho && <Badge tone="warn" title="Meesho's GST varies across this SKU's orders">also {r.meesho_values.filter((v) => v !== r.meesho_gst).map((v) => `${v}%`).join(", ")}</Badge>}</> },
            { label: "Difference", num: true, tone: (r) => (r.diff ? "bad" : undefined), render: (r) => (r.diff === null || r.diff === undefined ? "—" : `${r.diff > 0 ? "+" : ""}${r.diff}`) },
            { label: "Orders", num: true, render: (r) => num(r.order_count) },
            { label: "Status", nowrap: true, render: (r) => { const [label, tone] = STATUS[r.status] || STATUS.no_data; return <Badge tone={tone}>{label}</Badge>; } },
          ]} />
        )}
        <p className="ui-foot">
          Your tax comes from SKU pricing. Meesho's GST is the rate it reports most often for that SKU across its payment rows; "also" shows any other rate it used.
          Correct the tax on mismatched SKUs so your cost and profit match what Meesho deducts.
        </p>
      </Card>
    </Stack>
  );
}
