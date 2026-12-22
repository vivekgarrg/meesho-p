import React, { useState, useEffect, useCallback } from "react";
import {
  Alert, Button, Card, Code, Columns, Count, EmptyRow, Icon, Loading, Pagination, ProductCell, Row, SearchInput, SectionTitle, Select,
  Stack, Stat, StatGrid, StatusDot, Table, Td, Th, Toolbar, Waiting, ago, dayLabel, num, words,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { Link } from "react-router-dom";
import { Photo } from "../shared/ScanDesk";

/*
 * Meesho → Returns: every return by status, kept in the Returns & Claims table by
 * the sync every 10 minutes. The couriers' OTPs are their own page, MeeshoOtps.
 */

const STAGES = [
  { key: "in_transit", label: "In transit", sub: "On their way back" },
  { key: "out_for_delivery", label: "Out for delivery", tone: "warn", sub: "Expect them today, with the OTP ready" },
  { key: "delivered", label: "Delivered", sub: "Back with you. Check and claim" },
  { key: "lost", label: "Lost", tone: "bad", sub: "Meesho settles these" },
  { key: "disposed", label: "Disposed", sub: "Not coming back" },
];
// The date that matters in each status, as a column.
const KEY_DATE = {
  in_transit: ["Expected back", (x) => x.expected], out_for_delivery: ["Expected back", (x) => x.expected],
  delivered: ["Delivered", (x) => x.delivered], lost: ["Lost on", (x) => x.closed_at], disposed: ["Disposed on", (x) => x.closed_at],
};
const CLAIM_TONE = { NOT_REQUIRED: "neutral", UNREVIEWED: "warn", REQUIRED: "bad", RAISED: "info", APPROVED: "good", REJECTED: "bad" };

function ReturnsTable({ stage, accounts, multi }) {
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
  const showBiz = multi && biz === "all";
  const cols = showBiz ? 7 : 6;
  const facts = (x) => [
    ["Order", x.order_no], ["Variation and quantity", `${x.variation || "—"}, ${x.qty}`], ["Return type", `${x.type || "—"}${x.sub_type ? ` (${x.sub_type})` : ""}`],
    ["Dispatched", dayLabel(x.dispatch_date)], ["Return created", dayLabel(x.created)], ["Expected back", dayLabel(x.expected)],
    ["Delivered back", dayLabel(x.delivered)], ["Lost or disposed", x.closed_at ? dayLabel(x.closed_at) : "—"], ["Price type", x.price_type || "—"],
    ["Reason", x.reason || "—"], ["Customer said", x.detailed_reason || "—"], ["Meesho note", x.note || "—"],
  ];

  return (
    <Card pad={false} title={<>{label} returns {data && <Count>{num(data.total)}</Count>}</>}>
      <Toolbar inCard>
        <SearchInput value={q} onChange={setQ} placeholder="Order, AWB, SKU or courier" aria-label="Search returns" />
        {multi && (
          <Select value={biz} onChange={(e) => setBiz(e.target.value)} aria-label="Business">
            <option value="all">All businesses</option>
            {accounts.map((a) => <option key={a.business_id} value={String(a.business_id)}>{a.business_name}</option>)}
          </Select>
        )}
      </Toolbar>
      {!data ? <Loading /> : (
        <Table style={{ opacity: loading ? 0.6 : 1 }}>
          <thead><tr><Th>Return</Th>{showBiz && <Th>Business</Th>}<Th>Product</Th><Th>Courier</Th><Th>Status</Th><Th>{dateLabel}</Th><Th>Claim</Th></tr></thead>
          <tbody>
            {data.returns.length === 0 && <EmptyRow cols={cols}>{q ? "No return matches that search." : `No ${label.toLowerCase()} returns.`}</EmptyRow>}
            {data.returns.map((x) => {
              const isOpen = open === x.id;
              return (
                <React.Fragment key={x.id}>
                  <tr onClick={() => setOpen(isOpen ? null : x.id)} aria-expanded={isOpen} className={isOpen ? "is-click is-open" : "is-click"}>
                    <Td nowrap>
                      <Row gap={8} wrap={false}><Icon name={isOpen ? "down" : "right"} size={18} />
                        <div><Code>{x.suborder_no}</Code><div className="ui-muted ui-small">{x.type || "—"}{x.awb ? <>, <Code muted>{x.awb}</Code></> : null}</div></div></Row>
                    </Td>
                    {showBiz && <Td>{x.business_name}</Td>}
                    <Td><Row gap={10} wrap={false}><Photo url={x.image_url} fallback={x.image_fallback_url} size={40} /><ProductCell noImage sku={x.sku || "—"} name={x.product} /></Row></Td>
                    <Td nowrap>{x.courier || "—"}</Td>
                    <Td nowrap>{words(x.meesho_status) || "—"}{x.attempts ? <div className="ui-muted ui-small">{typeof x.attempts === "number" ? `${x.attempts} attempt${x.attempts === 1 ? "" : "s"}` : x.attempts}</div> : null}</Td>
                    <Td nowrap>{dayLabel(dateOf(x))}</Td>
                    <Td nowrap><StatusDot tone={CLAIM_TONE[x.claim_status] || "neutral"}>{x.claim_label}</StatusDot></Td>
                  </tr>
                  {isOpen && (
                    <tr className="is-sub"><Td colSpan={cols}>
                      <dl className="ui-facts">{facts(x).map(([k, val]) => <div key={k}><dt>{k}</dt><dd>{val || "—"}</dd></div>)}</dl>
                      <Row style={{ marginTop: 14 }}>
                        {x.tracking_link && <Button href={x.tracking_link} target="_blank" rel="noreferrer" size="sm" iconRight="open">Track with {x.courier || "courier"}</Button>}
                        {x.proof_of_delivery && /^https?:/.test(x.proof_of_delivery) && <Button href={x.proof_of_delivery} target="_blank" rel="noreferrer" size="sm" iconRight="open">Proof of delivery</Button>}
                        <Button to="/returns" size="sm">Claim in Returns &amp; Claims</Button>
                        {x.synced_at && <span className="ui-muted ui-small">Read from Meesho {ago(x.synced_at)}</span>}
                      </Row>
                    </Td></tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </Table>
      )}
      {data && <Pagination page={page} pageSize={data.page_size} total={data.total} onChange={setPage} />}
    </Card>
  );
}

export function MeeshoReturnsTab() {
  const [data, setData] = useState(null);
  const [note, setNote] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [stage, setStage] = useState("in_transit");
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch(`${API}/meesho-orders/returns/`).catch(() => null);
    setFailed(!r?.ok);
    if (r?.ok) setData(await r.json());
  }, []);
  const reading = data?.accounts.some((a) => ["QUEUED", "RUNNING"].includes(a.last_run?.status));
  useEffect(() => {
    load();
    const t = setInterval(load, reading ? 5000 : 60000);
    return () => clearInterval(t);
  }, [load, reading]);

  const refresh = async () => {
    setRefreshing(true); setNote(null);
    const r = await fetch(`${API}/meesho-orders/returns/refresh/`, { method: "POST" }).catch(() => null);
    setRefreshing(false);
    if (!r?.ok) { const d = r ? await r.json().catch(() => ({})) : {}; setNote(d.error || "Couldn't start a refresh."); }
    load();
  };

  if (!data) return <Waiting failed={failed} onRetry={load} />;
  const r = data.returns;

  return (
    <Stack>
      <SectionTitle desc={<>Read from Meesho every 10 minutes, and kept in <Link to="/returns">Returns &amp; Claims</Link>.</>}
        actions={<Button icon="refresh" onClick={refresh} loading={refreshing || reading}>{reading ? "Reading…" : "Refresh"}</Button>}>Returns by status</SectionTitle>
      {note && <Alert tone="bad">{note}</Alert>}

      <StatGrid min={150}>
        {STAGES.map((st) => (
          <Stat key={st.key} label={st.label} value={num(r[st.key])} sub={st.sub} onClick={() => setStage(st.key)} active={stage === st.key} tone={r[st.key] ? st.tone : undefined} />
        ))}
      </StatGrid>

      <ReturnsTable stage={stage} accounts={data.accounts} multi={data.accounts.length > 1} />

      <Card title="Last read from Meesho" pad={false}>
        <Columns rows={data.accounts} rowKey={(a) => a.business_id} cols={[
          { label: "Business", strong: true, render: (a) => a.business_name },
          { label: "Returns", render: (a) => (!a.last_run ? <StatusDot>Not read yet</StatusDot>
            : ["QUEUED", "RUNNING"].includes(a.last_run.status) ? <StatusDot tone="info">Reading now…</StatusDot>
              : <StatusDot tone={a.last_run.status === "OK" ? "good" : "bad"}>{ago(a.last_run.finished_at || a.last_run.queued_at)}. {a.last_run.message}</StatusDot>) },
          { label: "OTPs", nowrap: true, render: (a) => <StatusDot tone={a.otps_read_at ? "good" : "neutral"}>{ago(a.otps_read_at)}</StatusDot> },
        ]} />
      </Card>
    </Stack>
  );
}
