import React, { useState, useEffect, useCallback } from "react";
import {
  Alert, Badge, Button, Card, Code, EmptyState, FileDrop, FilterChips, IconButton, Loading, Pagination, SearchInput, Select, Stack, Stat,
  StatGrid, StatusDot, Table, Td, Th, Toolbar, fmt, num,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { useDateFilter } from "../../contexts/DateFilterContext";

const PAGE_SIZE = 40;

const STATUS_META = {
  OPEN:     { label: "Open",     tone: "info" },
  APPROVED: { label: "Approved", tone: "good" },
  REJECTED: { label: "Rejected", tone: "bad" },
  OTHER:    { label: "Other",    tone: "neutral" },
};

const PAY_META = {
  PAID:      { label: "Paid",      tone: "good" },
  SCHEDULED: { label: "Scheduled", tone: "warn" },
};

const VIEWS = [
  { key: "",           label: "All",        stat: "total" },
  { key: "OPEN",       label: "Open",       stat: "open" },
  { key: "APPROVED",   label: "Approved",   stat: "approved" },
  { key: "REJECTED",   label: "Rejected",   stat: "rejected" },
  { key: "REOPENABLE", label: "Can reopen", stat: "reopenable" },
];

const fmtDate = (v) => (v ? new Date(v).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—");

export function ClaimSheetTab() {
  const { range, label: periodLabel } = useDateFilter();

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
  const [relinking, setRelinking] = useState(false);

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
        text: `Uploaded: ${bits.join(", ")}. ${data.linked} matched a return, and its claim status is updated`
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
      setMsg({ type: "success", text: `Checked ${data.checked} tickets without a return: ${data.linked} now matched one.` });
      setStats(data.stats || stats);
      fetchList();
    } catch {
      setMsg({ type: "error", text: "Network error." });
    } finally {
      setRelinking(false);
    }
  };

  const show = (patch) => { setStatusFilter(patch.status || ""); setPayFilter(patch.pay || ""); setOnlyUnlinked(!!patch.unlinked); };
  const plain = !statusFilter && !payFilter && !onlyUnlinked;
  const filtered = !plain || !!issueFilter;

  return (
    <Stack>
      <Card title="Upload the claim sheet" desc="The ticket export from Meesho's supplier panel. Approvals, rejections and money land against your returns.">
        <FileDrop accept=".csv,.xlsx,.xls" busy={uploading} busyText="Reading the sheet…" onFiles={([f]) => handleFile(f)} title="Drop the sheet here, or choose it"
          hint="Its name looks like Supplier-…_Status-all_Created-from-…csv. Tickets are matched by id, so uploading an overlapping range updates them instead of adding them twice. Your own claim notes are never overwritten." />
      </Card>

      {msg && <Alert tone={msg.type === "success" ? "good" : "bad"} onClose={() => setMsg(null)}>{msg.text}</Alert>}

      {stats && (
        <>
          <StatGrid min={140}>
            <Stat label="All tickets" value={num(stats.total)} onClick={() => show({})} active={plain} />
            <Stat label="Approved" value={fmt(stats.amount_approved)} tone={stats.amount_approved ? "good" : undefined} sub={`${num(stats.approved ?? 0)} tickets`} onClick={() => show({ status: "APPROVED" })} active={statusFilter === "APPROVED"} />
            <Stat label="Paid" value={fmt(stats.amount_paid)} onClick={() => show({ pay: "PAID" })} active={payFilter === "PAID"} />
            <Stat label="Payment scheduled" value={fmt(stats.amount_scheduled)} onClick={() => show({ pay: "SCHEDULED" })} active={payFilter === "SCHEDULED"} />
            <Stat label="Rejected" value={num(stats.rejected)} tone={stats.rejected ? "bad" : undefined} onClick={() => show({ status: "REJECTED" })} active={statusFilter === "REJECTED"} />
            <Stat label="No return matched" value={num(stats.unlinked)} tone={stats.unlinked ? "warn" : undefined} onClick={() => show({ unlinked: true })} active={onlyUnlinked} />
          </StatGrid>
          {stats.reopenable > 0 && (
            <Alert tone="warn" title={`${stats.reopenable} rejected ${stats.reopenable === 1 ? "claim" : "claims"} can still be reopened`} actions={<Button size="sm" onClick={() => show({ status: "REOPENABLE" })}>Show them</Button>}>
              Their window hasn't closed yet.</Alert>
          )}
          {stats.unlinked > 0 && (
            <Alert tone="info" title={`${stats.unlinked} ${stats.unlinked === 1 ? "ticket has" : "tickets have"} no matching return yet`} actions={<Button size="sm" icon="link" onClick={relink} loading={relinking}>Match again</Button>}>
              Their claim status can't be written back. Upload the returns export covering those dates, then match again.</Alert>
          )}
        </>
      )}

      <Card pad={false} title="Tickets" desc={ignorePeriod ? "All dates, whatever the period above" : periodLabel}>
        <Toolbar inCard>
          <FilterChips label="Tickets by status" value={plain || statusFilter ? statusFilter : null} onChange={(v) => show({ status: v })} options={VIEWS.map((v) => ({ value: v.key, label: v.label, count: stats?.[v.stat] }))} />
          <SearchInput value={search} onChange={setSearch} placeholder="Search ticket, sub-order, SKU or transaction" />
          <Select value={issueFilter} onChange={(e) => setIssueFilter(e.target.value)} aria-label="Issue" style={{ maxWidth: 260 }}>
            <option value="">Any issue</option>
            {issues.map((i) => <option key={i} value={i}>{i}</option>)}
          </Select>
          {filtered && <Button variant="quiet" size="sm" onClick={() => { show({}); setIssueFilter(""); }}>Clear</Button>}
        </Toolbar>
        {loading ? <Loading /> : rows.length === 0 ? (
          stats?.total ? <EmptyState compact icon="search" title="No tickets match these filters" /> : <EmptyState compact icon="receipt" title="No claim tickets yet">Upload the supplier panel's export above.</EmptyState>
        ) : (
          <Table minWidth={980}>
            <thead><tr><Th aria-label="Open" /><Th>Status</Th><Th>Raised</Th><Th>Issue</Th><Th num>Amount</Th><Th>Payment</Th><Th>Sub-order</Th><Th>Return</Th><Th>Reopen by</Th></tr></thead>
            <tbody>
              {rows.map((t) => {
                const meta = STATUS_META[t.ticket_status] || STATUS_META.OTHER;
                const pay = PAY_META[t.payment_state];
                const open = expanded === t.id;
                const toggle = () => setExpanded(open ? null : t.id);
                return (
                  <React.Fragment key={t.id}>
                    <tr className={`is-click${open ? " is-open" : ""}`} onClick={toggle}>
                      <Td><IconButton size="sm" icon={open ? "down" : "right"} label={open ? "Hide what Meesho said" : "What Meesho said"} aria-expanded={open} onClick={(e) => { e.stopPropagation(); toggle(); }} /></Td>
                      <Td nowrap><span className="ui-twoline"><Badge tone={meta.tone}>{meta.label}</Badge>{t.is_reopenable && <small>Can be reopened</small>}</span></Td>
                      <Td nowrap><span className="ui-twoline">{fmtDate(t.created_at_meesho)}<Code muted>{t.ticket_id}</Code></span></Td>
                      <Td><span className="ui-ellipsis" style={{ maxWidth: 220 }} title={t.issue}>{t.issue || "—"}</span></Td>
                      <Td num strong nowrap>{t.claim_amount ? fmt(t.claim_amount) : "—"}</Td>
                      <Td nowrap>{pay ? <span className="ui-twoline"><Badge tone={pay.tone}>{pay.label}</Badge>{t.settled_on && <small>{fmtDate(t.settled_on)}</small>}</span> : "—"}</Td>
                      <Td nowrap>{t.suborder_no ? <Code>{t.suborder_no}</Code> : "—"}</Td>
                      <Td nowrap><StatusDot tone={t.linked_return ? "good" : "neutral"}>{t.linked_return ? "Matched" : "Not on file"}</StatusDot></Td>
                      <Td nowrap>{t.reopen_validity ? <span className="ui-twoline">{fmtDate(t.reopen_validity)}{t.days_to_reopen != null && <small>{t.days_to_reopen >= 0 ? `${t.days_to_reopen} days left` : "Closed"}</small>}</span> : "—"}</Td>
                    </tr>
                    {open && (
                      <tr className="is-sub"><Td colSpan={9}>
                        <strong className="ui-label">What Meesho said</strong>
                        <p style={{ maxWidth: "90ch" }}>{t.last_update_text || "No update recorded."}</p>
                        {t.transaction_id && <p className="ui-small ui-muted">Transaction <Code>{t.transaction_id}</Code></p>}
                      </Td></tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </Table>
        )}
        {!loading && <Pagination page={page} pageSize={PAGE_SIZE} total={total} onChange={setPage} />}
      </Card>
    </Stack>
  );
}
