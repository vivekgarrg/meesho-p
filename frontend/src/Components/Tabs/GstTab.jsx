import React, { useState, useEffect, useCallback } from "react";
import {
  Alert, Badge, Card, Code, Columns, Count, EmptyState, Facts, FileButton, FileDrop, Grid, Input, Loading, PageHeader, Row, Select, Stack,
  Stat, StatGrid, fmt, num,
} from "../../ui";
import { API } from "../../lib/apiBase";

// Meesho ships three separate exports; all of them are needed for a complete
// picture, so the tab tracks which ones have landed.
const EXPECTED_FILES = [
  { key: "TCS sales",            label: "tcs_sales.xlsx",            why: "the sales that create the liability" },
  { key: "TCS sales returns",    label: "tcs_sales_return.xlsx",     why: "returns that reduce it" },
  { key: "Tax invoice details",  label: "Tax_invoice_details.xlsx",  why: "invoice numbers, HSN and product names" },
];

const money = (v) => fmt(Number(v || 0));

export function GstTab() {
  const [periods, setPeriods]   = useState([]);
  const [period, setPeriod]     = useState(null);   // {financial_year, month_number}
  const [summary, setSummary]   = useState(null);
  const [mm, setMm]             = useState(null);
  const [loading, setLoading]   = useState(false);
  const [tcsRate, setTcsRate]   = useState("0.5");

  const [uploading, setUploading] = useState(false);
  const [uploadLog, setUploadLog] = useState([]);   // [{type, text}]

  const loadPeriods = useCallback(async () => {
    const res = await fetch(`${API}/gst/periods/`);
    const d = await res.json();
    setPeriods(d.periods || []);
    setPeriod((prev) => {
      if (prev && (d.periods || []).some(p => p.financial_year === prev.financial_year && p.month_number === prev.month_number)) return prev;
      return (d.periods || [])[0] || null;
    });
  }, []);

  useEffect(() => { loadPeriods(); }, [loadPeriods]);

  const loadPeriodData = useCallback(async () => {
    if (!period) { setSummary(null); setMm(null); return; }
    setLoading(true);
    try {
      const q = `fy=${period.financial_year}&month=${period.month_number}`;
      const [s, m] = await Promise.all([
        fetch(`${API}/gst/summary/?${q}&tcs_rate=${encodeURIComponent(tcsRate || "0")}`).then(r => r.json()),
        fetch(`${API}/gst/mismatches/?${q}`).then(r => r.json()),
      ]);
      setSummary(s);
      setMm(m);
    } finally {
      setLoading(false);
    }
  }, [period, tcsRate]);

  useEffect(() => { loadPeriodData(); }, [loadPeriodData]);

  // All three files can be dropped at once — each is identified server-side.
  const handleFiles = async (fileList) => {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    setUploading(true);
    setUploadLog([]);
    const log = [];
    for (const f of files) {
      try {
        const form = new FormData();
        form.append("file", f);
        const res = await fetch(`${API}/gst/upload/`, { method: "POST", body: form });
        const d = await res.json();
        if (!res.ok || !d.success) {
          log.push({ type: "error", text: `${f.name}: ${d.error || "upload failed"}` });
        } else {
          const replaced = d.rows_replaced ? `, replaced ${d.rows_replaced} existing` : "";
          log.push({
            type: "success", kind: d.file_type,
            text: `${f.name} read as ${d.file_type}: ${d.rows_imported} rows${replaced} (${(d.periods || []).join(", ")})`,
          });
        }
      } catch {
        log.push({ type: "error", text: `${f.name}: network error` });
      }
      setUploadLog([...log]);
    }
    setUploading(false);
    await loadPeriods();
    await loadPeriodData();
  };

  const loadedTypes = new Set(uploadLog.filter((l) => l.type === "success").map((l) => l.kind));
  const titled = (title, count) => <>{title} {count > 0 && <Count>{count}</Count>}</>;
  const place = summary?.place_of_supply;
  const gap = Number(mm?.rate_mismatch_total_difference || 0);

  return (
    <Stack>
      <PageHeader title="GST" desc="Monthly GST from Meesho's TCS exports: output tax on sales less returns, with rate and HSN checks."
        actions={(
          <>
            {periods.length > 0 && (
              <Select aria-label="Month" value={period ? `${period.financial_year}-${period.month_number}` : ""}
                onChange={(e) => { const [fy, mn] = e.target.value.split("-").map(Number); setPeriod({ financial_year: fy, month_number: mn }); }}>
                {periods.map((p) => <option key={`${p.financial_year}-${p.month_number}`} value={`${p.financial_year}-${p.month_number}`}>{p.label}: {p.sale_lines} sales, {p.return_lines} returns</option>)}
              </Select>
            )}
            {periods.length > 0 && <FileButton icon="upload" accept=".xlsx,.xls,.csv" multiple loading={uploading} onFiles={handleFiles}>Upload files</FileButton>}
          </>
        )} />

      <FileDrop accept=".xlsx,.xls,.csv" multiple compact={periods.length > 0} busy={uploading} busyText="Reading files" onFiles={handleFiles} title="Drop all three Meesho GST exports here, or choose them"
        hint="Each file is recognised by itself. Uploading a month again replaces that month's rows.">
        <span className="ui-tags" style={{ justifyContent: "center" }}>
          {EXPECTED_FILES.map((f) => <Badge key={f.key} tone={loadedTypes.has(f.key) ? "good" : "neutral"} icon={loadedTypes.has(f.key) ? "check" : undefined} title={`Needed for ${f.why}`}>{f.label}</Badge>)}
        </span>
      </FileDrop>
      {uploadLog.length > 0 && <Stack gap={8}>{uploadLog.map((l, i) => <Alert key={i} compact tone={l.type === "success" ? "good" : "bad"}>{l.text}</Alert>)}</Stack>}

      {loading && <Card><Loading /></Card>}
      {!loading && !summary && periods.length === 0 && <Card><EmptyState icon="bank" title="No GST data yet">Upload the three Meesho exports above to see the month's position.</EmptyState></Card>}

      {!loading && summary && (
        <>
          <StatGrid min={200}>
            <Stat label="GST payable this month" value={money(summary.net.gst_payable)} sub="Output tax on sales, less returns" />
            <Stat label="Net taxable value" value={money(summary.net.taxable)} sub={`${num(summary.sales.lines)} sale lines less ${num(summary.returns.lines)} return lines`} />
            <Stat label="Output tax on sales" value={money(summary.sales.tax)} sub={`On ${money(summary.sales.taxable)} taxable`} />
            <Stat label="Tax reversed on returns" value={money(summary.returns.tax)} sub={`On ${money(summary.returns.taxable)} taxable`} />
          </StatGrid>

          <Grid min={300}>
            <Card title={`Within ${summary.supplier_state || "your state"}`} desc="Where your GSTIN is registered, so CGST and SGST apply.">
              <Facts items={[["Taxable", money(place.intra_state.taxable)], ["CGST", money(place.intra_state.cgst)], ["SGST", money(place.intra_state.sgst)]]} />
            </Card>
            <Card title="To other states" desc="Everything else is IGST.">
              <Facts items={[["Taxable", money(place.inter_state.taxable)], ["IGST", money(place.inter_state.igst)]]} />
            </Card>
            <Card title="TCS collected by Meesho" desc="An estimate." actions={<Row gap={6}><span className="ui-small ui-muted">Rate %</span><Input size="sm" aria-label="TCS rate, percent" inputMode="decimal" value={tcsRate} onChange={(e) => setTcsRate(e.target.value)} style={{ width: 70 }} /></Row>}>
              <Facts items={[["Estimated credit", money(summary.tcs.estimated_credit)]]} />
              <p className="ui-small ui-muted" style={{ marginTop: 10 }}>{summary.tcs.note}</p>
            </Card>
          </Grid>

          <Card pad={false} title={titled("By GST rate", summary.by_rate.length)} desc="Net of returns, in the shape GSTR-1 asks for.">
            <Columns rows={summary.by_rate} rowKey={(r) => r.gst_rate} minWidth={820} cols={[
              { label: "GST rate", strong: true, render: (r) => `${r.gst_rate}%`, foot: "Total" },
              { label: "Lines", num: true, render: (r) => num(r.lines), foot: num(summary.by_rate.reduce((a, r) => a + r.lines, 0)) },
              { label: "Sales, taxable", num: true, render: (r) => money(r.sale_taxable), foot: money(summary.sales.taxable) },
              { label: "Sales, tax", num: true, render: (r) => money(r.sale_tax), foot: money(summary.sales.tax) },
              { label: "Returns, taxable", num: true, render: (r) => money(r.return_taxable), foot: money(summary.returns.taxable) },
              { label: "Returns, tax", num: true, render: (r) => money(r.return_tax), foot: money(summary.returns.tax) },
              { label: "Net taxable", num: true, strong: true, render: (r) => money(r.net_taxable), foot: money(summary.net.taxable) },
              { label: "Net tax", num: true, strong: true, render: (r) => money(r.net_tax), foot: money(summary.net.tax) },
            ]} />
          </Card>

          {mm && (
            <Card pad={false} title={titled("GST rate filed, against your product's rate", mm.rate_mismatches.length)}
              desc={`${num(mm.coverage.lines_checked)} lines checked. ${num(mm.coverage.lines_on_unpriced_skus)} on SKUs with no rate set, ${num(mm.coverage.lines_without_matching_sub_order)} sub-orders not in Order Payments.`}>
              {mm.rate_mismatches.length === 0 ? <EmptyState compact icon="checkCircle" title="Every line filed matches the GST rate set for its SKU" /> : (
                <>
                  <div className="ui-pad">
                    <Alert tone={gap < 0 ? "bad" : "warn"} title={`Net tax difference across these lines: ${money(mm.rate_mismatch_total_difference)}`}>
                      {gap < 0 ? "Negative means Meesho charged more GST than your catalogue expects. Check whether your SKU's rate is out of date or the filing is wrong."
                        : "Positive means less GST was charged than your catalogue expects."}
                    </Alert>
                  </div>
                  <Columns rows={mm.rate_mismatches} rowKey={(r) => `${r.sku}-${r.filed_rate}-${r.configured_rate}`} minWidth={900} cols={[
                    { label: "SKU", render: (r) => <span className="ui-twoline"><Code>{r.sku}</Code>{!!r.sample_sub_orders?.length && <small>e.g. {r.sample_sub_orders[0]}</small>}</span> },
                    { label: "HSN", render: (r) => (r.hsn ? <Code muted>{r.hsn}</Code> : "—") },
                    { label: "Filed", num: true, tone: "bad", render: (r) => `${r.filed_rate}%` },
                    { label: "Your rate", num: true, render: (r) => `${r.configured_rate}%` },
                    { label: "Lines", num: true, render: (r) => num(r.lines) },
                    { label: "Net taxable", num: true, render: (r) => money(r.net_taxable) },
                    { label: "Tax filed", num: true, render: (r) => money(r.tax_filed) },
                    { label: "At your rate", num: true, render: (r) => money(r.tax_at_configured_rate) },
                    { label: "Difference", num: true, strong: true, tone: (r) => (Number(r.difference) < 0 ? "bad" : "good"), render: (r) => `${Number(r.difference) > 0 ? "+" : ""}${money(r.difference)}` },
                  ]} />
                </>
              )}
            </Card>
          )}

          {mm && mm.hsn_rate_conflicts.length > 0 && (
            <Card pad={false} title={titled("Same HSN filed at more than one rate", mm.hsn_rate_conflicts.length)} desc="An HSN code has one statutory rate, so be ready to explain these before they're queried.">
              <Columns rows={mm.hsn_rate_conflicts} rowKey={(h) => h.hsn} cols={[
                { label: "HSN", render: (h) => <Code>{h.hsn}</Code> },
                { label: "Rates it was filed at", render: (h) => <span className="ui-tags">{h.rates.map((r) => <Badge key={r.gst_rate} tone="warn">{r.gst_rate}%: {num(r.lines)} lines, {money(r.net_taxable)}</Badge>)}</span> },
                { label: "Total lines", num: true, render: (h) => num(h.total_lines) },
              ]} />
            </Card>
          )}

          <Card pad={false} title={titled("File check", summary.file_arithmetic_issues.length)} desc="Taxable value × rate worked out again for every line, and compared with the tax in Meesho's file.">
            {summary.file_arithmetic_issues.length === 0 ? <EmptyState compact icon="checkCircle" title={`All ${num(summary.sales.lines + summary.returns.lines)} lines add up`} /> : (
              <Columns rows={summary.file_arithmetic_issues} minWidth={760} cols={[
                { label: "Sub-order", render: (r) => <Code>{r.sub_order_num}</Code> },
                { label: "Kind", render: (r) => <Badge tone={r.kind === "RETURN" ? "bad" : "neutral"}>{r.kind === "RETURN" ? "Return" : r.kind === "SALE" ? "Sale" : r.kind}</Badge> },
                { label: "Rate", num: true, render: (r) => `${r.gst_rate}%` },
                { label: "Taxable", num: true, render: (r) => money(r.taxable) },
                { label: "Tax in the file", num: true, render: (r) => money(r.tax_in_file) },
                { label: "Worked out", num: true, render: (r) => money(r.tax_recomputed) },
                { label: "Difference", num: true, strong: true, tone: "bad", render: (r) => money(r.difference) },
              ]} />
            )}
          </Card>

          <Card pad={false} title={titled("By HSN", summary.by_hsn.length)} desc="Net of returns.">
            <Columns rows={summary.by_hsn} rowKey={(h) => h.hsn} minWidth={620} cols={[
              { label: "HSN", render: (h) => <Code>{h.hsn}</Code> },
              { label: "Rates", render: (h) => <span className="ui-tags">{h.rates.map((r) => <Badge key={r} tone={h.rates.length > 1 ? "warn" : "neutral"}>{r}%</Badge>)}</span> },
              { label: "Lines", num: true, render: (h) => num(h.lines) },
              { label: "Net pieces", num: true, render: (h) => num(h.qty) },
              { label: "Net taxable", num: true, render: (h) => money(h.net_taxable) },
              { label: "Net tax", num: true, strong: true, render: (h) => money(h.net_tax) },
            ]} />
          </Card>

          <Card pad={false} title={titled("By customer's state", summary.by_state.length)} desc="Net of returns.">
            <Columns rows={summary.by_state} rowKey={(s) => s.state} maxHeight={420} cols={[
              { label: "State", render: (s) => s.state },
              { label: "Lines", num: true, render: (s) => num(s.lines) },
              { label: "Net taxable", num: true, render: (s) => money(s.net_taxable) },
              { label: "Net tax", num: true, strong: true, render: (s) => money(s.net_tax) },
            ]} />
          </Card>
        </>
      )}
    </Stack>
  );
}
