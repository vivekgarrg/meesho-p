import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  Button, C, Card, Icon, Input, Loading, MONO, R, Select, Spinner, Stat, StatusDot, Table, Td, ago, dayLabel, num, useIsMobile,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { Link } from "react-router-dom";
import { Photo } from "./OrderScanTab";

/*
 * Meesho → Returns & OTPs. The delivery OTP each courier needs to hand returns
 * back (as the panel's Returns page shows them), for every business on the
 * desk — searchable by AWB, with when each expires. Below, the returns by
 * status, kept in the Returns & Claims table by the sync every 10 minutes.
 */

const remaining = (iso, now) => {
  if (!iso) return { text: "no expiry given", tone: "neutral" };
  const ms = new Date(iso) - now;
  if (ms <= 0) return { text: "expired", tone: "bad" };
  const m = Math.round(ms / 60000);
  const text = m < 60 ? `expires in ${m} min` : `expires in ${Math.floor(m / 60)} h ${m % 60} min`;
  return { text, tone: m < 30 ? "warn" : "good" };
};

function OtpCard({ o, now, highlight, showBiz }) {
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const left = remaining(o.expires_at, now);
  const copy = async () => {
    try { await navigator.clipboard.writeText(o.otp); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked */ }
  };
  return (
    <Card style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0, border: `1px solid ${highlight ? C.brand : C.line}` }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        {o.courier_icon ? <img src={o.courier_icon} alt="" style={{ width: 28, height: 28, objectFit: "contain", borderRadius: R.sm }} />
          : <Icon name="truck" size={18} />}
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontWeight: 600, fontSize: 14, color: C.ink }}>{o.courier}</div>
          {showBiz && <div style={{ fontSize: 12, color: C.muted }}>{o.business_name}</div>}
        </div>
        <span style={{ fontSize: 12, color: C.muted }}>{num(o.shipments)} parcel{o.shipments === 1 ? "" : "s"}</span>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <span aria-label={`${o.kind} ${o.otp.split("").join(" ")}`} style={{ fontSize: 34, fontWeight: 700,
          color: left.tone === "bad" ? C.faint : C.ink, textDecoration: left.tone === "bad" ? "line-through" : "none" }}>{o.otp || "—"}</span>
        <Button icon="check" onClick={copy} disabled={!o.otp} size="sm">{copied ? "Copied" : "Copy"}</Button>
      </div>
      <StatusDot tone={left.tone}>{left.text}</StatusDot>
      {o.awbs.length > 0 && (
        <div>
          <button onClick={() => setOpen((v) => !v)} style={{ border: "none", background: "none", padding: 0, cursor: "pointer", color: C.brand, fontWeight: 600, fontSize: 13 }}>
            {open || highlight ? "Hide AWBs" : `Show ${o.awbs.length} AWB${o.awbs.length === 1 ? "" : "s"}`}
          </button>
          {(open || highlight) && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
              {o.awbs.map((a) => (
                <span key={a} style={{ fontSize: 12, padding: "2px 8px", borderRadius: R.sm,
                  background: highlight && a.toUpperCase().includes(highlight) ? C.brandSoft : C.subtle, border: `1px solid ${C.line}` }}>{a}</span>
              ))}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}


const STAGES = [
  { key: "in_transit", label: "In transit", icon: "truck", tone: () => "info", sub: "On their way back" },
  { key: "out_for_delivery", label: "Out for delivery", icon: "pin", tone: (n) => (n ? "warn" : "neutral"), sub: "Expect them today — have the OTP ready" },
  { key: "delivered", label: "Delivered", icon: "checkCircle", tone: () => "good", sub: "Back with you — check and claim" },
  { key: "lost", label: "Lost", icon: "help", tone: (n) => (n ? "bad" : "neutral"), sub: "Meesho settles these" },
  { key: "disposed", label: "Disposed", icon: "trash", tone: () => "neutral", sub: "Not coming back" },
];
// The date that matters in each status, as a column.
const KEY_DATE = {
  in_transit: ["Expected back", (x) => x.expected], out_for_delivery: ["Expected back", (x) => x.expected],
  delivered: ["Delivered", (x) => x.delivered], lost: ["Lost on", (x) => x.closed_at], disposed: ["Disposed on", (x) => x.closed_at],
};
const CLAIM_TONE = { NOT_REQUIRED: "neutral", UNREVIEWED: "warn", REQUIRED: "bad", RAISED: "info", APPROVED: "good", REJECTED: "bad" };

function ReturnsTable({ stage, accounts, multi }) {
  const isMobile = useIsMobile();
  const [q, setQ] = useState("");
  const [biz, setBiz] = useState("all");
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => { setPage(1); setOpen(null); }, [stage, q, biz]);
  useEffect(() => {
    let stop = false;
    const t = setTimeout(async () => {
      setLoading(true);
      const p = new URLSearchParams({ stage, page: String(page) });
      if (q.trim()) p.set("q", q.trim());
      if (biz !== "all") p.set("business", biz);
      const r = await fetch(`${API}/meesho-orders/returns/list/?${p}`).catch(() => null);
      if (!stop && r?.ok) setData(await r.json());
      if (!stop) setLoading(false);
    }, q ? 250 : 0);
    return () => { stop = true; clearTimeout(t); };
  }, [stage, q, biz, page]);

  const label = STAGES.find((s) => s.key === stage).label;
  const [dateLabel, dateOf] = KEY_DATE[stage];
  const pages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;
  const cols = ["Return", ...(multi && biz === "all" ? ["Business"] : []), "Product", "Courier", "Status", dateLabel, "Claim", ""];

  return (
    <Card title={`${label} returns`} desc={data ? `${num(data.total)} return${data.total === 1 ? "" : "s"}${q ? ` matching “${q}”` : ""}` : "Loading…"} pad={false}
      actions={
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {multi && (
            <Select value={biz} onChange={(e) => setBiz(e.target.value)} size="sm">
              <option value="all">All businesses</option>
              {accounts.map((a) => <option key={a.business_id} value={String(a.business_id)}>{a.business_name}</option>)}
            </Select>
          )}
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search sub-order, AWB, SKU, courier…" aria-label="Search returns"
 style={{ width: isMobile ? "100%" : 240 }} />
        </div>
      }>
      <div style={{ overflowX: "auto", opacity: loading ? 0.6 : 1, transition: "opacity .15s" }}>
        <Table>
          <thead><tr>{cols.map((h) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>
            {data && data.returns.length === 0 && (
              <tr><Td colSpan={cols.length} muted style={{ textAlign: "center" }}>
                {q ? "Nothing matches that search." : `No ${label.toLowerCase()} returns.`}
              </Td></tr>
            )}
            {data?.returns.map((x) => {
              const isOpen = open === x.id;
              return (
                <React.Fragment key={x.id}>
                  <tr onClick={() => setOpen(isOpen ? null : x.id)} style={{ cursor: "pointer", background: isOpen ? C.subtle : undefined }}>
                    <Td nowrap>
                      <div style={{ fontFamily: MONO, fontWeight: 600 }}>{x.suborder_no}</div>
                      <div style={{ fontSize: 12, color: C.muted }}>{x.type || "—"}{x.awb ? <> · <span style={{ fontFamily: MONO }}>{x.awb}</span></> : null}</div>
                    </Td>
                    {multi && biz === "all" && <td>{x.business_name}</td>}
                    <td style={{ maxWidth: 320 }}>
                      <div style={{ display: "flex", gap: 10, alignItems: "center", minWidth: 0 }}>
                        <Photo url={x.image_url} fallback={x.image_fallback_url} size={40} />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontFamily: MONO, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{x.sku || "—"}</div>
                          <div style={{ fontSize: 12, color: C.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{x.product}</div>
                        </div>
                      </div>
                    </td>
                    <Td nowrap>{x.courier || "—"}</Td>
                    <Td nowrap>
                      {x.meesho_status || "—"}{x.attempts ? <div style={{ fontSize: 12, color: C.muted }}>{typeof x.attempts === "number" ? `${x.attempts} attempt${x.attempts === 1 ? "" : "s"}` : x.attempts}</div> : null}
                    </Td>
                    <Td nowrap>{dayLabel(dateOf(x))}</Td>
                    <Td nowrap><StatusDot tone={CLAIM_TONE[x.claim_status] || "neutral"}>{x.claim_label}</StatusDot></Td>
                    <Td muted>{<Icon name={isOpen ? "down" : "right"} size={16} />}</Td>
                  </tr>
                  {isOpen && (
                    <tr><td colSpan={cols.length}>
                      <div style={{ display: "grid", gap: "8px 24px", gridTemplateColumns: isMobile ? "1fr" : "repeat(3, minmax(0, 1fr))", fontSize: 13 }}>
                        {[
                          ["Order", x.order_no], ["Variation · qty", `${x.variation || "—"} · ${x.qty}`], ["Return type", `${x.type || "—"}${x.sub_type ? ` (${x.sub_type})` : ""}`],
                          ["Dispatched", dayLabel(x.dispatch_date)], ["Return created", dayLabel(x.created)], ["Expected back", dayLabel(x.expected)],
                          ["Delivered back", dayLabel(x.delivered)], ["Lost / disposed", x.closed_at ? dayLabel(x.closed_at) : "—"], ["Price type", x.price_type || "—"],
                          ["Reason", x.reason || "—"], ["Customer said", x.detailed_reason || "—"], ["Meesho note", x.note || "—"],
                        ].map(([k, val]) => (
                          <div key={k}><div style={{ fontSize: 11, fontWeight: 600, color: C.muted }}>{k}</div>
                            <div style={{ color: C.ink }}>{val || "—"}</div></div>
                        ))}
                      </div>
                      <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
                        {x.tracking_link && <Button href={x.tracking_link} target="_blank" rel="noreferrer" size="sm">Track with {x.courier || "courier"} </Button>}
                        {x.proof_of_delivery && /^https?:/.test(x.proof_of_delivery) && <Button href={x.proof_of_delivery} target="_blank" rel="noreferrer" size="sm">Proof of delivery ↗</Button>}
                        <Button to="/returns" size="sm">Claim in Returns &amp; Claims</Button>
                        {x.synced_at && <span style={{ fontSize: 12, color: C.faint, alignSelf: "center" }}>read from Meesho {ago(x.synced_at)}</span>}
                      </div>
                    </td></tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </Table>
      </div>
      {data && data.total > data.page_size && (
        <div style={{ padding: 10, display: "flex", gap: 8, justifyContent: "center", alignItems: "center", fontSize: 13 }}>
          <Button icon="back" disabled={page <= 1} onClick={() => setPage(page - 1)} size="sm">Previous</Button>
          Page {page} of {pages}
          <Button iconRight="next" disabled={page >= pages} onClick={() => setPage(page + 1)} size="sm">Next</Button>
        </div>
      )}
    </Card>
  );
}

// part: "otps" (couriers' delivery OTPs), "returns" (every return by status), or both.
export function MeeshoReturnsTab({ part = "both" }) {
  const isMobile = useIsMobile();
  const [data, setData] = useState(null);
  const [q, setQ] = useState("");
  const [biz, setBiz] = useState("all");
  const [now, setNow] = useState(() => new Date());
  const [note, setNote] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [stage, setStage] = useState("in_transit");

  const load = useCallback(async () => {
    const r = await fetch(`${API}/meesho-orders/returns/`).catch(() => null);
    if (r?.ok) setData(await r.json());
  }, []);
  const reading = data?.accounts.some((a) => ["QUEUED", "RUNNING"].includes(a.last_run?.status));
  useEffect(() => {
    load();
    const t = setInterval(load, reading ? 5000 : 60000);
    return () => clearInterval(t);
  }, [load, reading]);
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 30000); return () => clearInterval(t); }, []);

  const refresh = async () => {
    setRefreshing(true); setNote(null);
    const r = await fetch(`${API}/meesho-orders/returns/refresh/`, { method: "POST" }).catch(() => null);
    setRefreshing(false);
    if (!r?.ok) { const d = r ? await r.json().catch(() => ({})) : {}; setNote(d.error || "Couldn't start a refresh."); }
    load();
  };

  const needle = q.replace(/\s+/g, "").toUpperCase();
  const otps = useMemo(() => (data?.otps || []).filter((o) => biz === "all" || String(o.business_id) === biz), [data, biz]);
  const matches = needle ? otps.filter((o) => o.awbs.some((a) => a.toUpperCase().includes(needle)) || o.courier.toUpperCase().includes(needle)) : otps;

  if (!data) return <Loading />;
  const multi = data.accounts.length > 1;
  const r = data.returns;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
        <p style={{ fontSize: 13, color: C.muted, margin: 0, maxWidth: 760 }}>
          {part === "otps" ? "The OTP each courier needs to hand returns back to you, for every business — read from Meesho every 10 minutes."
            : <>{part === "both" ? "The OTP each courier needs to hand returns back to you, for every business — and every" : "Every"} return by status, kept in{" "}
              <Link to="/returns" style={{ color: C.brand, fontWeight: 600 }}>Returns &amp; Claims</Link> by the sync every 10 minutes.</>}
        </p>
        <Button icon="refresh" onClick={refresh} disabled={refreshing || reading} variant="primary" style={{ minWidth: 160 }}>
          {reading ? <><Spinner size={14} />Reading…</> : "Refresh now"}
        </Button>
      </div>
      {note && <div role="alert" style={{ fontSize: 13, fontWeight: 600, color: C.bad }}>{note}</div>}

      {part !== "returns" && <Card title="Delivery OTPs" desc="Give the courier the OTP for its returns. Search an AWB to find which OTP it needs."
        actions={
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {multi && (
              <Select value={biz} onChange={(e) => setBiz(e.target.value)} size="sm">
                <option value="all">All businesses</option>
                {data.accounts.map((a) => <option key={a.business_id} value={String(a.business_id)}>{a.business_name}</option>)}
              </Select>
            )}
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search AWB or courier…" aria-label="Search AWB or courier"
 style={{ width: isMobile ? "100%" : 220 }} />
          </div>
        }>
        {otps.length === 0 ? (
          <div style={{ fontSize: 13, color: C.muted, padding: "8px 0" }}>No courier OTPs right now — they appear when a courier has returns to hand over.</div>
        ) : matches.length === 0 ? (
          <div style={{ fontSize: 13, color: C.muted, padding: "8px 0" }}>No OTP covers “{q}”. The return may not be out for delivery yet — press Refresh now.</div>
        ) : (
          <div style={{ display: "grid", gap: 12, gridTemplateColumns: isMobile ? "minmax(0, 1fr)" : "repeat(auto-fill, minmax(260px, 1fr))" }}>
            {matches.map((o) => (
              <OtpCard key={`${o.business_id}-${o.courier}`} o={o} now={now} highlight={needle && o.awbs.some((a) => a.toUpperCase().includes(needle)) ? needle : ""}
                showBiz={multi && biz === "all"} />
            ))}
          </div>
        )}
      </Card>}

      {part !== "otps" && <>
      <div role="tablist" aria-label="Returns by status" style={{ display: "grid", gap: 12, gridTemplateColumns: isMobile ? "repeat(2, minmax(0, 1fr))" : "repeat(5, minmax(0, 1fr))" }}>
        {STAGES.map((st) => (
          <Stat key={st.key} label={st.label} value={num(r[st.key])} sub={st.sub} onClick={() => setStage(st.key)} active={stage === st.key} tone={st.tone(r[st.key])} />
        ))}
      </div>

      <ReturnsTable stage={stage} accounts={data.accounts} multi={multi} />
      </>}

      <Card title="Last read from Meesho" pad={false}
        actions={<Button to="/returns" size="sm">Open Returns &amp; Claims</Button>}>

          <Table>
            <thead><tr>{["Business", "Returns", "OTPs"].map((h) => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>
              {data.accounts.map((a) => (
                <tr key={a.business_id}>
                  <Td strong>{a.business_name}</Td>
                  <td>
                    {a.last_run ? (["QUEUED", "RUNNING"].includes(a.last_run.status) ? <StatusDot tone="info">reading now…</StatusDot>
                      : <StatusDot tone={a.last_run.status === "OK" ? "good" : "bad"}>{ago(a.last_run.finished_at || a.last_run.queued_at)} — {a.last_run.message}</StatusDot>)
                      : <StatusDot>not read yet</StatusDot>}
                  </td>
                  <Td nowrap><StatusDot tone={a.otps_read_at ? "good" : "neutral"}>{ago(a.otps_read_at)}</StatusDot></Td>
                </tr>
              ))}
            </tbody>
          </Table>

      </Card>
    </div>
  );
}
