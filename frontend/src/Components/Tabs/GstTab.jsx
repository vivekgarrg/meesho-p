import React, { useState, useEffect, useCallback, useRef } from "react";
import { Badge, Button, C, Card, Icon, Input, Loading, MONO, R, Select, Spinner, Stat, StatGrid, Table, Td, Th, fmt, useIsMobile } from "../../ui";
import { API } from "../../lib/apiBase";
import { Tooltip } from "@mui/material";

// Meesho ships three separate exports; all of them are needed for a complete
// picture, so the tab tracks which ones have landed.
const EXPECTED_FILES = [
  { key: "TCS sales",            label: "tcs_sales.xlsx",            why: "the sales that create the liability" },
  { key: "TCS sales returns",    label: "tcs_sales_return.xlsx",     why: "returns that reduce it" },
  { key: "Tax invoice details",  label: "Tax_invoice_details.xlsx",  why: "invoice numbers, HSN and product names" },
];

const money = (v) => fmt(Number(v || 0));

function Section({ title, count, hint, children, actions }) {
  return (
    <Card pad={false}>
      <div style={{
        padding: "12px 18px", borderBottom: `1px solid ${C.sunken}`,
        display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap",
      }}>
        <span style={{ fontWeight: 600, fontSize: 13, color: C.ink }}>{title}</span>
        {count !== undefined && (
          <Badge>{count}</Badge>
        )}
        {hint && <span style={{ fontSize: 11, color: C.faint, flex: 1, minWidth: 120 }}>{hint}</span>}
        {actions}
      </div>
      {children}
    </Card>
  );
}


export function GstTab() {
  const isMobile = useIsMobile();

  const [periods, setPeriods]   = useState([]);
  const [period, setPeriod]     = useState(null);   // {financial_year, month_number}
  const [summary, setSummary]   = useState(null);
  const [mm, setMm]             = useState(null);
  const [loading, setLoading]   = useState(false);
  const [tcsRate, setTcsRate]   = useState("0.5");

  const [uploading, setUploading] = useState(false);
  const [uploadLog, setUploadLog] = useState([]);   // [{type, text}]
  const [dragging, setDragging]   = useState(false);
  const fileRef = useRef(null);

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
            type: "success",
            text: `${f.name} → ${d.file_type}: ${d.rows_imported} rows${replaced} (${(d.periods || []).join(", ")})`,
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

  const loadedTypes = new Set(uploadLog.filter(l => l.type === "success").map(l => (/→ ([^:]+):/.exec(l.text) || [])[1]));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>

      {/* ── Header ── */}
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 600, color: C.ink, display: "flex", alignItems: "center", gap: 8 }}>
            <Icon name="bank" size={24} style={{ color: C.brand }} /> GST
          </h1>
          <p style={{ fontSize: 12, color: C.faint, marginTop: 4 }}>
            Monthly GST from Meesho's TCS exports — output tax on sales less returns, with rate and HSN checks.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          {periods.length > 0 && (
            <Select
              value={period ? `${period.financial_year}-${period.month_number}` : ""}
              onChange={(e) => {
                const [fy, mn] = e.target.value.split("-").map(Number);
                setPeriod({ financial_year: fy, month_number: mn });
              }}
 style={{ maxWidth: 230 }}
 >
              {periods.map(p => (
                <option key={`${p.financial_year}-${p.month_number}`} value={`${p.financial_year}-${p.month_number}`}>
                  {p.label} — {p.sale_lines} sales / {p.return_lines} returns
                </option>
              ))}
            </Select>
          )}
          <Button onClick={() => fileRef.current?.click()} disabled={uploading} variant="soft">
            <Icon name="upload" size={16} style={{ verticalAlign: "-3px" }} />&nbsp;Upload files
          </Button>
        </div>
      </div>

      {/* ── Upload ── */}
      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); handleFiles(e.dataTransfer.files); }}
        onClick={() => fileRef.current?.click()}
        style={{
          border: `2px dashed ${dragging ? C.brand : C.line}`,
          borderRadius: R.lg, padding: isMobile ? "18px 14px" : "22px 20px",
          background: dragging ? C.brandSoft : C.subtle,
          textAlign: "center", cursor: "pointer",
        }}
 >
        <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" multiple style={{ display: "none" }}
          onChange={(e) => { const f = e.target.files; handleFiles(f); e.target.value = ""; }} />
        {uploading ? (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 10 }}>
            <Spinner size={18} />
            <span style={{ color: C.muted, fontSize: 13 }}>Reading files…</span>
          </div>
        ) : (
          <>
            <Icon name="upload" size={30} style={{ color: C.lineStrong }} />
            <p style={{ fontSize: 13, fontWeight: 500, color: C.ink2, marginTop: 4 }}>
              Drop all three Meesho GST exports here — or click to browse
            </p>
            <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap", marginTop: 8 }}>
              {EXPECTED_FILES.map(f => (
                <Tooltip key={f.key} title={f.why}>
                  <span>
                    <Badge tone={loadedTypes.has(f.key) ? "good" : "neutral"}>
                      {loadedTypes.has(f.key) ? "" : ""}{f.label}
                    </Badge>
                  </span>
                </Tooltip>
              ))}
            </div>
            <p style={{ fontSize: 11, color: C.faint, marginTop: 8 }}>
              Each file is identified automatically. Re-uploading a month replaces that month's rows, so a corrected export supersedes the old one.
            </p>
          </>
        )}
      </div>

      {uploadLog.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {uploadLog.map((l, i) => (
            <div key={i} style={{
              padding: "10px 16px", borderRadius: R.md, fontSize: 13, fontWeight: 500,
              background: l.type === "success" ? C.goodSoft : C.badSoft,
              color: l.type === "success" ? C.good : C.bad,
              border: `1px solid ${l.type === "success" ? C.goodLine : C.badLine}`,
              display: "flex", alignItems: "flex-start", gap: 8,
            }}>
              {l.type === "success" ? <Icon name="checkCircle" size={16} /> : <Icon name="alert" size={16} />}
              <span style={{ minWidth: 0 }}>{l.text}</span>
            </div>
          ))}
        </div>
      )}

      {loading && (
        <Loading />
      )}

      {!loading && !summary && periods.length === 0 && (
        <Card style={{ textAlign: "center", padding: 40, color: C.faint, fontSize: 13 }}>
          No GST data yet — upload the three Meesho exports above to see the monthly position.
        </Card>
      )}

      {!loading && summary && (
        <>
          {/* ── Headline ── */}
          <StatGrid>
            <Stat label="GST payable this month" value={money(summary.net.gst_payable)} sub="output tax on sales, less returns" />
            <Stat label="Net taxable value" value={money(summary.net.taxable)} sub={`${summary.sales.lines} sale lines − ${summary.returns.lines} return lines`} />
            <Stat label="Output tax on sales" value={money(summary.sales.tax)} sub={`on ${money(summary.sales.taxable)} taxable`} tone="good" />
            <Stat label="Tax reversed on returns" value={money(summary.returns.tax)} sub={`on ${money(summary.returns.taxable)} taxable`} tone="bad" />
          </StatGrid>

          {/* ── Place of supply ── */}
          <Section title="Split by place of supply"
            hint={`Your GSTIN is registered in ${summary.supplier_state || "—"}, so sales there are CGST+SGST and the rest is IGST.`}>
            <div style={{ padding: 18, display: "grid", gap: 14, gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr" }}>
              <div style={{ background: C.subtle, border: `1px solid ${C.line}`, borderRadius: R.md, padding: 14, minWidth: 0 }}>
                <div style={{ fontSize: 11, fontWeight: 600, color: C.muted }}>
                  Intra-state ({summary.supplier_state || "—"})
                </div>
                <div style={{ fontSize: 12, color: C.muted, margin: "8px 0" }}>
                  Taxable <strong >{money(summary.place_of_supply.intra_state.taxable)}</strong>
                </div>
                <div style={{ display: "flex", gap: 18, flexWrap: "wrap" }}>
                  <div><div style={{ fontSize: 11, color: C.faint, fontWeight: 600 }}>CGST</div>
                    <div style={{ fontWeight: 600, fontSize: 16, color: C.ink }}>{money(summary.place_of_supply.intra_state.cgst)}</div></div>
                  <div><div style={{ fontSize: 11, color: C.faint, fontWeight: 600 }}>SGST</div>
                    <div style={{ fontWeight: 600, fontSize: 16, color: C.ink }}>{money(summary.place_of_supply.intra_state.sgst)}</div></div>
                </div>
              </div>
              <div style={{ background: C.subtle, border: `1px solid ${C.line}`, borderRadius: R.md, padding: 14, minWidth: 0 }}>
                <div style={{ fontSize: 11, fontWeight: 600, color: C.muted }}>
                  Inter-state
                </div>
                <div style={{ fontSize: 12, color: C.muted, margin: "8px 0" }}>
                  Taxable <strong >{money(summary.place_of_supply.inter_state.taxable)}</strong>
                </div>
                <div><div style={{ fontSize: 11, color: C.faint, fontWeight: 600 }}>IGST</div>
                  <div style={{ fontWeight: 600, fontSize: 16, color: C.ink }}>{money(summary.place_of_supply.inter_state.igst)}</div></div>
              </div>
            </div>
          </Section>

          {/* ── TCS (estimate) ── */}
          <Section title="TCS collected by Meesho — estimate"
            actions={
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ fontSize: 11, color: C.faint }}>rate %</span>
                <Input value={tcsRate} onChange={(e) => setTcsRate(e.target.value)}
 size="sm" mono style={{ width: 78 }} />
              </div>
            }>
            <div style={{ padding: 18, display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
              <div style={{ fontSize: 24, fontWeight: 600, color: C.info }}>
                {money(summary.tcs.estimated_credit)}
              </div>
              <div style={{
                flex: 1, minWidth: 200, fontSize: 12, color: C.warn,
                background: C.warnSoft, border: `1px solid ${C.warnLine}`,
                borderRadius: R.md, padding: "9px 12px",
              }}>
                <strong>Estimate only.</strong> {summary.tcs.note}
              </div>
            </div>
          </Section>

          {/* ── Rate-wise ── */}
          <Section title="Rate-wise summary" count={summary.by_rate.length}
            hint="Net of returns — the shape GSTR-1 asks for">

              <Table>
                <thead><tr>
                  <th>GST rate</th><Th num>Lines</Th>
                  <Th num>Sale taxable</Th><Th num>Sale tax</Th>
                  <Th num>Return taxable</Th><Th num>Return tax</Th>
                  <Th num>Net taxable</Th><Th num>Net tax</Th>
                </tr></thead>
                <tbody>
                  {summary.by_rate.map((r, i) => (
                    <tr key={r.gst_rate}>
                      <td><Badge tone="info">{r.gst_rate}%</Badge></td>
                      <Td num>{r.lines}</Td>
                      <Td num>{money(r.sale_taxable)}</Td>
                      <Td num>{money(r.sale_tax)}</Td>
                      <Td num tone="bad">{money(r.return_taxable)}</Td>
                      <Td num tone="bad">{money(r.return_tax)}</Td>
                      <Td num strong>{money(r.net_taxable)}</Td>
                      <Td num strong style={{ color: C.brand }}>{money(r.net_tax)}</Td>
                    </tr>
                  ))}
                  <tr style={{ background: C.sunken, fontWeight: 600 }}>
                    <Td strong>Total</Td>
                    <Td num>{summary.by_rate.reduce((a, r) => a + r.lines, 0)}</Td>
                    <Td num>{money(summary.sales.taxable)}</Td>
                    <Td num>{money(summary.sales.tax)}</Td>
                    <Td num>{money(summary.returns.taxable)}</Td>
                    <Td num>{money(summary.returns.tax)}</Td>
                    <Td num>{money(summary.net.taxable)}</Td>
                    <Td num style={{ color: C.brand }}>{money(summary.net.tax)}</Td>
                  </tr>
                </tbody>
              </Table>

          </Section>

          {/* ── DIFFERENCES: rate mismatch vs your catalogue ── */}
          {mm && (
            <Section
              title="Differences — GST rate filed vs your product rate"
              count={mm.rate_mismatches.length}
              hint={`${mm.coverage.lines_checked} lines checked · ${mm.coverage.lines_on_unpriced_skus} on SKUs with no rate set · ${mm.coverage.lines_without_matching_sub_order} sub-orders not in Order Payments`}
 >
              {mm.rate_mismatches.length === 0 ? (
                <div style={{ padding: 26, textAlign: "center", color: C.good, fontSize: 13, fontWeight: 500 }}>
                  <Icon name="checkCircle" size={20} style={{ verticalAlign: "-4px" }} />&nbsp;
                  Every filed line matches the GST rate configured for its SKU.
                </div>
              ) : (
                <>
                  <div style={{
                    margin: 14, padding: "11px 15px", borderRadius: R.md, fontSize: 13,
                    background: Number(mm.rate_mismatch_total_difference) < 0 ? C.badSoft : C.warnSoft,
                    border: `1px solid ${Number(mm.rate_mismatch_total_difference) < 0 ? C.badLine : C.warnLine}`,
                    color: Number(mm.rate_mismatch_total_difference) < 0 ? C.bad : C.warn,
                    fontWeight: 500, display: "flex", alignItems: "flex-start", gap: 8,
                  }}>
                    <Icon name="error" size={20} style={{ flexShrink: 0 }} />
                    <span>
                      Net tax difference across these lines: <strong>{money(mm.rate_mismatch_total_difference)}</strong>.
                      {Number(mm.rate_mismatch_total_difference) < 0
                        ? " Negative means Meesho charged more GST than your catalogue expects — check whether your SKU rate is out of date or the filing is wrong."
                        : " Positive means less GST was charged than your catalogue expects."}
                    </span>
                  </div>

                    <Table>
                      <thead><tr>
                        <th>SKU</th><th>HSN</th>
                        <th>Filed</th><th>Your rate</th>
                        <Th num>Lines</Th><Th num>Net taxable</Th>
                        <Th num>Tax filed</Th><Th num>At your rate</Th>
                        <Th num>Difference</Th>
                      </tr></thead>
                      <tbody>
                        {mm.rate_mismatches.map((r, i) => {
                          const diff = Number(r.difference);
                          return (
                            <tr key={`${r.sku}-${r.filed_rate}-${r.configured_rate}`}>
                              <td style={{ maxWidth: 230 }}>
                                <span style={{ fontFamily: MONO, fontSize: 12, fontWeight: 600, color: C.brand }}>{r.sku}</span>
                                {!!r.sample_sub_orders?.length && (
                                  <div style={{ fontSize: 11, color: C.faint, fontFamily: MONO }}>
                                    e.g. {r.sample_sub_orders[0]}
                                  </div>
                                )}
                              </td>
                              <td style={{ fontFamily: MONO }}>{r.hsn || "—"}</td>
                              <td><Badge tone="bad">{r.filed_rate}%</Badge></td>
                              <td><Badge tone="good">{r.configured_rate}%</Badge></td>
                              <Td num>{r.lines}</Td>
                              <Td num>{money(r.net_taxable)}</Td>
                              <Td num>{money(r.tax_filed)}</Td>
                              <Td num>{money(r.tax_at_configured_rate)}</Td>
                              <Td num strong tone={diff < 0 ? "bad" : "good"}>
                                {diff > 0 ? "+" : ""}{money(r.difference)}
                              </Td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </Table>

                </>
              )}
            </Section>
          )}

          {/* ── DIFFERENCES: one HSN, several rates ── */}
          {mm && mm.hsn_rate_conflicts.length > 0 && (
            <Section title="Differences — same HSN filed at more than one rate"
              count={mm.hsn_rate_conflicts.length}
              hint="An HSN code has a single statutory rate, so these are worth explaining before they're queried">

                <Table>
                  <thead><tr>
                    <th>HSN</th><th>Rates it was filed at</th><Th num>Total lines</Th>
                  </tr></thead>
                  <tbody>
                    {mm.hsn_rate_conflicts.map((h, i) => (
                      <tr key={h.hsn}>
                        <Td strong style={{ fontFamily: MONO }}>{h.hsn}</Td>
                        <td>
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            {h.rates.map(r => (
                              <Badge key={r.gst_rate} tone="warn">
                                {r.gst_rate}% · {r.lines} lines · {money(r.net_taxable)}
                              </Badge>
                            ))}
                          </div>
                        </td>
                        <Td num>{h.total_lines}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>

            </Section>
          )}

          {/* ── File arithmetic check ── */}
          <Section title="File consistency check"
            hint="Recomputes taxable × rate for every line and compares it with the tax in Meesho's file">
            <div style={{ padding: 18 }}>
              {summary.file_arithmetic_issues.length === 0 ? (
                <span style={{ color: C.good, fontSize: 13, fontWeight: 500 }}>
                  <Icon name="checkCircle" size={20} style={{ verticalAlign: "-4px" }} />&nbsp;
                  All {summary.sales.lines + summary.returns.lines} lines reconcile — taxable × rate equals the tax stated in the file.
                </span>
              ) : (
                <>
                  <div style={{ color: C.bad, fontSize: 13, fontWeight: 500, marginBottom: 10 }}>
                    {summary.file_arithmetic_issues.length} line(s) where the file's tax doesn't match taxable × rate:
                  </div>

                    <Table>
                      <thead><tr>
                        <th>Sub-order</th><th>Kind</th><Th num>Rate</Th>
                        <Th num>Taxable</Th><Th num>Tax in file</Th>
                        <Th num>Recomputed</Th><Th num>Diff</Th>
                      </tr></thead>
                      <tbody>
                        {summary.file_arithmetic_issues.map((r, i) => (
                          <tr key={i}>
                            <td style={{ fontFamily: MONO }}>{r.sub_order_num}</td>
                            <td><Badge tone={r.kind === "RETURN" ? "bad" : "neutral"}>{r.kind}</Badge></td>
                            <Td num>{r.gst_rate}%</Td>
                            <Td num>{money(r.taxable)}</Td>
                            <Td num>{money(r.tax_in_file)}</Td>
                            <Td num>{money(r.tax_recomputed)}</Td>
                            <Td num strong tone="bad">{money(r.difference)}</Td>
                          </tr>
                        ))}
                      </tbody>
                    </Table>

                </>
              )}
            </div>
          </Section>

          {/* ── HSN summary ── */}
          <Section title="HSN summary" count={summary.by_hsn.length} hint="Net of returns">

              <Table>
                <thead><tr>
                  <th>HSN</th><th>Rate(s)</th><Th num>Lines</Th>
                  <Th num>Net qty</Th><Th num>Net taxable</Th><Th num>Net tax</Th>
                </tr></thead>
                <tbody>
                  {summary.by_hsn.map((h, i) => (
                    <tr key={h.hsn}>
                      <Td strong style={{ fontFamily: MONO }}>{h.hsn}</Td>
                      <td>
                        {h.rates.map(r => (
                          <Badge key={r} tone={h.rates.length > 1 ? "warn" : "neutral"}>{r}%</Badge>
                        ))}
                      </td>
                      <Td num>{h.lines}</Td>
                      <Td num>{h.qty}</Td>
                      <Td num>{money(h.net_taxable)}</Td>
                      <Td num>{money(h.net_tax)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>

          </Section>

          {/* ── State summary ── */}
          <Section title="By customer state" count={summary.by_state.length} hint="Net of returns">

              <Table>
                <thead><tr>
                  <th>State</th><Th num>Lines</Th>
                  <Th num>Net taxable</Th><Th num>Net tax</Th>
                </tr></thead>
                <tbody>
                  {summary.by_state.map((s, i) => (
                    <tr key={s.state}>
                      <td>{s.state}</td>
                      <Td num>{s.lines}</Td>
                      <Td num>{money(s.net_taxable)}</Td>
                      <Td num>{money(s.net_tax)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>

          </Section>
        </>
      )}
    </div>
  );
}
