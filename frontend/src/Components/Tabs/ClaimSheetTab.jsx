import React, { useState, useEffect, useRef, useCallback } from "react";
import { Alert, Badge, Button, C, Card, Icon, Input, Loading, MONO, R, Select, Spinner, Table, Td, fmt, useIsMobile } from "../../ui";
import { API } from "../../lib/apiBase";
import { useDateFilter } from "../../contexts/DateFilterContext";

const PAGE_SIZE = 40;

const STATUS_META = {
  OPEN:     { label: "Open",     tone: "info",  accent: C.info },
  APPROVED: { label: "Approved", tone: "good", accent: C.good },
  REJECTED: { label: "Rejected", tone: "bad",   accent: C.bad },
  OTHER:    { label: "Other",    tone: "neutral",  accent: C.faint },
};

const PAY_META = {
  PAID:      { label: "Paid",      tone: "good" },
  SCHEDULED: { label: "Scheduled", tone: "warn" },
  NONE:      { label: "—",         tone: "neutral" },
};

const VIEWS = [
  { key: "",           label: "All",        stat: "total" },
  { key: "OPEN",       label: "Open",       stat: "open" },
  { key: "APPROVED",   label: "Approved",   stat: "approved" },
  { key: "REJECTED",   label: "Rejected",   stat: "rejected" },
  { key: "REOPENABLE", label: "Can reopen", stat: "reopenable" },
];

const fmtDate = (v) => (v ? new Date(v).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—");

function Metric({ label, value, accent, money, onClick, active }) {
  return (
    <button onClick={onClick} disabled={!onClick} style={{
      background: active ? accent : C.surface,
      border: `1px solid ${active ? accent : C.line}`,
      borderRadius: R.md, padding: "9px 15px",
      cursor: onClick ? "pointer" : "default",
      display: "flex", flexDirection: "column", gap: 2,
      textAlign: "left", minWidth: 96,
    }}>
      <span style={{
        fontSize: 20, fontWeight: 600, lineHeight: 1.1,
        color: active ? C.surface : money ? C.good : C.ink,
      }}>{money ? fmt(value) : (value ?? "—")}</span>
      <span style={{
        fontSize: 11, fontWeight: 500, whiteSpace: "nowrap",
        color: active ? "rgba(255,255,255,0.9)" : C.muted,
      }}>{label}</span>
    </button>
  );
}

export function ClaimSheetTab() {
  const { range, label: periodLabel } = useDateFilter();
  const isMobile = useIsMobile();

  const [rows, setRows]     = useState([]);
  const [total, setTotal]   = useState(0);
  const [stats, setStats]   = useState(null);
  const [issues, setIssues] = useState([]);
  const [loading, setLoading] = useState(false);
  const [page, setPage]     = useState(1);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [payFilter, setPayFilter]       = useState("");
  const [issueFilter, setIssueFilter]   = useState("");
  const [onlyUnlinked, setOnlyUnlinked] = useState(false);
  const [expanded, setExpanded]         = useState(null);

  const [uploading, setUploading] = useState(false);
  const [msg, setMsg]             = useState(null);
  const [dragging, setDragging]   = useState(false);
  const [relinking, setRelinking] = useState(false);
  const fileRef = useRef(null);

  // Status filters are all-time on purpose: a rejection you can still argue must
  // not vanish because the date bar is on this month.
  const ignorePeriod = !!statusFilter || !!payFilter || onlyUnlinked;

  const fetchList = useCallback(async () => {
    setLoading(true);
    try {
      const p = new URLSearchParams();
      p.set("page", page);
      p.set("page_size", PAGE_SIZE);
      if (search.trim())  p.set("q", search.trim());
      if (statusFilter)   p.set("ticket_status", statusFilter);
      if (payFilter)      p.set("payment", payFilter);
      if (issueFilter)    p.set("issue", issueFilter);
      if (onlyUnlinked)   p.set("linked", "no");
      if (!ignorePeriod) {
        if (range.date_from) p.set("date_from", range.date_from);
        if (range.date_to)   p.set("date_to", range.date_to);
      }
      const res  = await fetch(`${API}/claims/?${p}`);
      const data = await res.json();
      setRows(data.results || []);
      setTotal(data.total ?? 0);
      setStats(data.stats || null);
      setIssues(data.issues || []);
    } finally {
      setLoading(false);
    }
  }, [page, search, statusFilter, payFilter, issueFilter, onlyUnlinked, ignorePeriod, range.date_from, range.date_to]);

  useEffect(() => { fetchList(); }, [fetchList]);
  useEffect(() => { setPage(1); }, [search, statusFilter, payFilter, issueFilter, onlyUnlinked, range.date_from, range.date_to]);

  const handleFile = async (file) => {
    if (!file) return;
    const form = new FormData();
    form.append("file", file);
    setUploading(true);
    setMsg(null);
    try {
      const res  = await fetch(`${API}/claims/upload/`, { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setMsg({ type: "error", text: data.error || "Upload failed." });
        return;
      }
      const bits = [`${data.created} new`, `${data.updated} updated`];
      if (data.skipped) bits.push(`${data.skipped} skipped`);
      setMsg({
        type: "success",
        text: `Uploaded — ${bits.join(", ")}. ${data.linked} ticket(s) matched a return and had its claim status updated`
          + (data.unlinked ? `; ${data.unlinked} had no matching return yet.` : "."),
      });
      setStats(data.stats || stats);
      fetchList();
    } catch {
      setMsg({ type: "error", text: "Network error during upload." });
    } finally {
      setUploading(false);
    }
  };

  const relink = async () => {
    setRelinking(true);
    setMsg(null);
    try {
      const res  = await fetch(`${API}/claims/relink/`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) { setMsg({ type: "error", text: data.error || "Could not re-link." }); return; }
      setMsg({ type: "success", text: `Checked ${data.checked} unlinked ticket(s) — ${data.linked} now matched a return.` });
      setStats(data.stats || stats);
      fetchList();
    } catch {
      setMsg({ type: "error", text: "Network error." });
    } finally {
      setRelinking(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      {/* ── Header ── */}
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
            <Icon name="receipt" size={20} style={{ color: C.brand }} />
            <h1 style={{ fontSize: 20, fontWeight: 600, color: C.ink }}>Claim Sheet</h1>
          </div>
          <p style={{ fontSize: 12, color: C.faint, marginTop: 3 }}>
            Upload the supplier-panel ticket export — approvals, rejections and money land against your returns · {periodLabel}
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          {stats?.unlinked > 0 && (
            <Button onClick={relink} disabled={relinking} size="sm">
              {relinking ? <Spinner size={13} /> : <Icon name="link" size={16} style={{ verticalAlign: "-3px" }} />}
              &nbsp;Re-link {stats.unlinked}
            </Button>
          )}
          <Button onClick={() => fileRef.current?.click()} variant="primary" size="sm">
            <Icon name="upload" size={16} style={{ verticalAlign: "-3px" }} />&nbsp;Upload sheet
          </Button>
        </div>
      </div>

      {/* ── Dropzone ── */}
      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); handleFile(e.dataTransfer.files[0]); }}
        onClick={() => fileRef.current?.click()}
        style={{
          border: `2px dashed ${dragging ? C.brand : C.line}`,
          borderRadius: R.lg, padding: "22px 20px",
          background: dragging ? C.brandSoft : C.subtle,
          textAlign: "center", cursor: "pointer",
        }}
 >
        <input ref={fileRef} type="file" accept=".csv,.xlsx,.xls" style={{ display: "none" }}
          onChange={(e) => { handleFile(e.target.files[0]); e.target.value = ""; }} />
        {uploading ? (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 10 }}>
            <Spinner size={18} />
            <span style={{ color: C.muted, fontSize: 13 }}>Reading the sheet…</span>
          </div>
        ) : (
          <>
            <Icon name="upload" size={30} style={{ color: C.lineStrong, marginBottom: 4 }} />
            <p style={{ fontSize: 13, fontWeight: 500, color: C.ink2 }}>
              Drop <code>Supplier-…_Status-all_Created-from-…csv</code> here, or click to browse
            </p>
            <p style={{ fontSize: 12, color: C.faint, marginTop: 4, lineHeight: 1.6 }}>
              Matched on ticket id, so re-uploading an overlapping range updates rather than duplicates.
              Amounts and transaction ids are read out of the sheet's own wording. Your hand-written claim
              notes are never overwritten.
            </p>
          </>
        )}
      </div>

      {msg && (
        <div style={{
          padding: "11px 16px", borderRadius: R.md, fontSize: 13, fontWeight: 500,
          background: msg.type === "success" ? C.goodSoft : C.badSoft,
          color: msg.type === "success" ? C.good : C.bad,
          border: `1px solid ${msg.type === "success" ? C.goodLine : C.badLine}`,
          display: "flex", alignItems: "flex-start", gap: 8,
        }}>
          {msg.type === "success" ? <Icon name="checkCircle" size={16} style={{ flexShrink: 0 }} /> : <Icon name="alert" size={16} style={{ flexShrink: 0 }} />}
          <span style={{ flex: 1 }}>{msg.text}</span>
          <button onClick={() => setMsg(null)} style={{ background: "none", border: "none", cursor: "pointer", color: "inherit", fontSize: 16 }}>×</button>
        </div>
      )}

      {/* ── Money + counts ── */}
      {stats && (
        <>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Metric label="approved ₹" value={stats.amount_approved} accent={C.good} money />
            <Metric label="paid ₹" value={stats.amount_paid} accent={C.good} money
              onClick={() => { setPayFilter("PAID"); setStatusFilter(""); }} active={payFilter === "PAID"} />
            <Metric label="scheduled ₹" value={stats.amount_scheduled} accent={C.warn} money
              onClick={() => { setPayFilter("SCHEDULED"); setStatusFilter(""); }} active={payFilter === "SCHEDULED"} />
            <Metric label="tickets" value={stats.total} accent={C.brand}
              onClick={() => { setStatusFilter(""); setPayFilter(""); setOnlyUnlinked(false); }}
              active={!statusFilter && !payFilter && !onlyUnlinked} />
            <Metric label="rejected" value={stats.rejected} accent={C.bad}
              onClick={() => { setStatusFilter("REJECTED"); setPayFilter(""); }} active={statusFilter === "REJECTED"} />
            <Metric label="no return matched" value={stats.unlinked} accent={C.muted}
              onClick={() => { setOnlyUnlinked(true); setStatusFilter(""); setPayFilter(""); }} active={onlyUnlinked} />
          </div>

          {stats.reopenable > 0 && (
            <div style={{
              padding: "12px 18px", borderRadius: R.lg,
              background: C.warnSoft, border: `1px solid ${C.warnLine}`,
              color: C.warn, fontSize: 13, fontWeight: 500,
              display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap",
            }}>
              <Icon name="alert" size={20} style={{ color: C.warn }} />
              <span>{stats.reopenable} rejected claim(s) can still be reopened — their window hasn't closed yet.</span>
              <Button onClick={() => { setStatusFilter("REOPENABLE"); setPayFilter(""); }}
 variant="primary" size="sm" style={{ marginLeft: "auto" }}>Show them</Button>
            </div>
          )}

          {stats.unlinked > 0 && (
            <Alert tone="info">
              {stats.unlinked} ticket(s) have no matching return on file, so their claim status can't be
              written back yet. Upload the Returns export covering those dates, then hit <strong>Re-link</strong>.
            </Alert>
          )}
        </>
      )}

      {/* ── Views + filters ── */}
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div style={{ display: "inline-flex", background: C.sunken, borderRadius: R.md, padding: 3, border: `1px solid ${C.line}` }}>
          {VIEWS.map((v) => {
            const active = statusFilter === v.key && !payFilter && !onlyUnlinked;
            return (
              <button key={v.key || "all"}
                onClick={() => { setStatusFilter(v.key); setPayFilter(""); setOnlyUnlinked(false); }}
                style={{
                  border: "none", cursor: "pointer",
                  background: active ? C.surface : "transparent",
                  color: active ? C.ink : C.muted,
                  fontWeight: active ? 600 : 500, fontSize: 13,
                  padding: "6px 13px", borderRadius: R.md,
                }}>
                {v.label}{stats?.[v.stat] != null && <span style={{ opacity: 0.6 }}> {stats[v.stat]}</span>}
              </button>
            );
          })}
        </div>
        <Input value={search} onChange={(e) => setSearch(e.target.value)}
          placeholder="Search ticket / sub-order / SKU / txn id…"
 style={{ maxWidth: 290, flex: "1 1 190px" }} />
        <Select value={issueFilter} onChange={(e) => setIssueFilter(e.target.value)} style={{ maxWidth: 260 }}>
          <option value="">Any issue</option>
          {issues.map((i) => <option key={i} value={i}>{i}</option>)}
        </Select>
        {(statusFilter || payFilter || issueFilter || onlyUnlinked) && (
          <Button onClick={() => { setStatusFilter(""); setPayFilter(""); setIssueFilter(""); setOnlyUnlinked(false); }}
 size="sm">Clear</Button>
        )}
      </div>

      {/* ── Table ── */}
      <Card pad={false}>
        {loading ? (
          <Loading />
        ) : (
          <>

              <Table>
                <thead>
                  <tr>
                    {["Status", "Raised", "Issue", "Amount", "Payment", "Sub-order", "Return", "Reopen by", ""].map(h => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.length === 0 ? (
                    <tr><Td colSpan={9} muted style={{ textAlign: "center" }}>
                      {stats?.total ? "No tickets match these filters" : "No claim tickets yet — upload the supplier-panel export above"}
                    </Td></tr>
                  ) : rows.map((t, idx) => {
                    const meta = STATUS_META[t.ticket_status] || STATUS_META.OTHER;
                    const pay  = PAY_META[t.payment_state] || PAY_META.NONE;
                    const open = expanded === t.id;
                    return (
                      <React.Fragment key={t.id}>
                        <tr>
                          <Td nowrap>
                            <Badge tone={meta.tone}>{meta.label}</Badge>
                            {t.is_reopenable && (
                              <div style={{ fontSize: 11, color: C.warn, fontWeight: 600, marginTop: 2 }}>
                                can reopen
                              </div>
                            )}
                          </Td>
                          <Td nowrap>
                            {fmtDate(t.created_at_meesho)}
                            <div style={{ fontSize: 11, color: C.faint, fontFamily: MONO }}>{t.ticket_id}</div>
                          </Td>
                          <td style={{ maxWidth: 220 }}>
                            <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 210 }}
                              title={t.issue}>{t.issue || "—"}</div>
                          </td>
                          <Td strong nowrap tone={t.claim_amount ? "good" : undefined}>
                            {t.claim_amount ? fmt(t.claim_amount) : "—"}
                          </Td>
                          <Td nowrap>
                            {t.payment_state !== "NONE" ? (
                              <>
                                <Badge tone={pay.tone}>{pay.label}</Badge>
                                {t.settled_on && (
                                  <div style={{ fontSize: 11, color: C.faint, marginTop: 2 }}>
                                    {fmtDate(t.settled_on)}
                                  </div>
                                )}
                              </>
                            ) : <span style={{ color: C.lineStrong }}>—</span>}
                          </Td>
                          <td style={{ fontFamily: MONO, maxWidth: 160 }}>
                            <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 155 }}
                              title={t.suborder_no}>{t.suborder_no || "—"}</div>
                          </td>
                          <td>
                            {t.linked_return ? (
                              <Badge tone="good">matched</Badge>
                            ) : (
                              <Badge>not on file</Badge>
                            )}
                          </td>
                          <Td nowrap>
                            {t.reopen_validity ? (
                              <>
                                {fmtDate(t.reopen_validity)}
                                {t.days_to_reopen != null && (
                                  <div style={{ fontSize: 11, fontWeight: 600, color: t.days_to_reopen >= 0 ? C.warn : C.faint }}>
                                    {t.days_to_reopen >= 0 ? `${t.days_to_reopen}d left` : "closed"}
                                  </div>
                                )}
                              </>
                            ) : "—"}
                          </Td>
                          <td>
                            <Button onClick={() => setExpanded(open ? null : t.id)} size="sm">
                              {open ? "Hide" : "Why"}
                            </Button>
                          </td>
                        </tr>
                        {open && (
                          <tr>
                            <td colSpan={9}>
                              <div style={{ fontSize: 11, fontWeight: 600, color: C.faint, marginBottom: 6 }}>
                                What Meesho said
                              </div>
                              <div style={{ fontSize: 13, color: C.ink2, lineHeight: 1.65, maxWidth: 900 }}>
                                {t.last_update_text || <span style={{ color: C.lineStrong }}>No update recorded.</span>}
                              </div>
                              {t.transaction_id && (
                                <div style={{ fontSize: 12, color: C.muted, marginTop: 8 }}>
                                  transaction id: {t.transaction_id}
                                </div>
                              )}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </Table>


            {total > PAGE_SIZE && (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "11px 18px", borderTop: `1px solid ${C.sunken}` }}>
                <span style={{ fontSize: 12, color: C.faint }}>
                  {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of {total}
                </span>
                <div style={{ display: "flex", gap: 6 }}>
                  <Button icon="back" onClick={() => setPage(p => p - 1)} disabled={page === 1}
 size="sm">Prev</Button>
                  <span style={{ fontSize: 12, color: C.muted, padding: "0 6px", alignSelf: "center" }}>Page {page} / {totalPages}</span>
                  <Button iconRight="next" onClick={() => setPage(p => p + 1)} disabled={page >= totalPages}
 size="sm">Next</Button>
                </div>
              </div>
            )}
          </>
        )}
      </Card>
    </div>
  );
}
