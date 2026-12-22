import React, { useMemo, useState } from "react";
import { C, Card, Input, MONO, R, Stat, StatGrid, Table, Td, Th, fmt, useIsMobile } from "../../ui";
import { useDateFilter } from "../../contexts/DateFilterContext";
import { useFlipkartApi } from "./FlipkartShared";

/*
 * Returns → Flipkart, for the orders placed in the period picked above:
 *   how many came back and who sent them (the customer, or the courier — never
 *   delivered), the SKUs that come back most, why, and every returned item.
 * Server: flipkart_views.flipkart_returns.
 */

const KIND = {
  customer: { label: "Customer return", color: C.bad, bg: C.badSoft },
  courier: { label: "Courier return", color: C.brand, bg: C.brandSoft },
  unknown: { label: "Not known yet", color: C.muted, bg: C.sunken },
};
const n = (v) => Number(v || 0).toLocaleString("en-IN");
const day = (iso) => (iso ? new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short" }) : "—");
const nice = (r) => String(r || "").replace(/_/g, " ").replace(/\b([a-z])/g, (m) => m.toUpperCase());
const rateColor = (r) => (r == null ? C.faint : r >= 30 ? C.bad : r >= 15 ? C.warn : C.good);

function Kind({ kind }) {
  const k = KIND[kind] || KIND.unknown;
  return <span style={{ fontSize: 12, fontWeight: 600, color: k.color, background: k.bg, padding: "2px 8px", borderRadius: R.full, whiteSpace: "nowrap" }}>{k.label}</span>;
}

/** Kept, sent back by the customer, brought back by the courier — one bar. */
function SplitBar({ kept, customer, courier }) {
  const total = kept + customer + courier;
  if (!total) return <div style={{ height: 8, borderRadius: R.sm, background: C.sunken }} />;
  const w = (v) => `${(100 * v) / total}%`;
  return (
    <div role="img" aria-label={`${kept} kept, ${customer} customer returns, ${courier} courier returns`}
      style={{ display: "flex", height: 8, borderRadius: R.sm, overflow: "hidden", background: C.sunken, gap: kept && (customer || courier) ? 2 : 0 }}>
      {kept > 0 && <span style={{ width: w(kept), background: C.goodLine }} />}
      {customer > 0 && <span style={{ width: w(customer), background: KIND.customer.color }} />}
      {courier > 0 && <span style={{ width: w(courier), background: KIND.courier.color }} />}
    </div>
  );
}

export function FlipkartReturns() {
  const mobile = useIsMobile();
  const { label } = useDateFilter();
  const { data: d, loading, error, reload } = useFlipkartApi("/flipkart-returns/");
  const [kind, setKind] = useState("all");
  const [q, setQ] = useState("");
  const [showAllSkus, setShowAllSkus] = useState(false);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (d?.returns || []).filter((r) =>
      (kind === "all" || (kind === "coming" ? r.status === "RETURN_REQUESTED" : r.kind === kind))
      && (!needle || [r.sku, r.title, r.order_id, r.order_item_id, r.return_id, r.tracking_id, r.reason].some((v) => String(v || "").toLowerCase().includes(needle))));
  }, [d, kind, q]);

  if (error) return <Card role="alert" style={{ color: C.bad, fontWeight: 600 }}>{error} <button onClick={reload} style={{ marginLeft: 8 }}>Retry</button></Card>;
  if (!d) return <div style={{ padding: 60, textAlign: "center", color: C.faint, fontWeight: 500 }}>{loading ? "Loading Flipkart returns…" : ""}</div>;

  const t = d.totals;
  const skus = d.by_sku.filter((s) => s.returns > 0);
  const shownSkus = showAllSkus ? skus : skus.slice(0, 10);
  const maxReason = Math.max(1, ...d.reasons.map((r) => r.count));
  const chips = [
    ["all", `All · ${t.returns}`], ["customer", `Customer · ${t.customer}`], ["courier", `Courier · ${t.courier}`],
    ["coming", `On the way back · ${t.return_requested}`],
  ];

  if (!t.items) {
    return <Card style={{ padding: 28, textAlign: "center", color: C.muted }}>No Flipkart orders for {label}. They're read from Seller Hub, or uploaded on Upload Data.</Card>;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0, opacity: loading ? 0.6 : 1 }}>
      <div style={{ fontSize: 13, color: C.muted }}>
        Flipkart orders placed in <b style={{ color: C.ink2 }}>{label}</b> · {n(t.items)} items. A return counts against the order's period; ones Flipkart is still bringing back are included.
      </div>

      <StatGrid>
        <Stat label="Customer return %" value={t.customer_rate == null ? "—" : `${t.customer_rate}%`} sub={`${n(t.customer)} of ${n(t.delivered + t.customer)} that reached a customer`} tone={rateColor(t.customer_rate)} />
        <Stat label="All returns" value={n(t.returns)} sub={`${t.return_rate ?? "—"}% of ${n(t.delivered + t.returns)} that ended`} tone="bad" />
        <Stat label="Courier returns" value={n(t.courier)} sub="never delivered (RTO)" tone={KIND.courier.color} />
        <Stat label="On the way back" value={n(t.return_requested)} sub={`${n(t.return_cancelled)} return${t.return_cancelled === 1 ? "" : "s"} cancelled`} tone="warn" />
        <Stat label="Returns' payments" value={fmt(t.returns_net)} sub="what Flipkart paid on them, net" tone={t.returns_net < 0 ? "bad" : "good"} />
      </StatGrid>

      <div style={{ display: "grid", gap: 16, gridTemplateColumns: mobile ? "1fr" : "minmax(0, 3fr) minmax(0, 2fr)", alignItems: "start" }}>
        {/* Worst SKUs */}
        <Card pad={false}>
          <div style={{ padding: "14px 16px", borderBottom: `1px solid ${C.sunken}` }}>
            <div style={{ fontWeight: 700, fontSize: 16, color: C.ink }}>SKUs that come back most</div>
            <div style={{ fontSize: 12, color: C.muted }}>
              Worst return % first (SKUs with fewer than {d.min_ended} ended items last) · <span style={{ color: C.good }}>■</span> kept{" "}
              <span style={{ color: KIND.customer.color }}>■</span> customer <span style={{ color: KIND.courier.color }}>■</span> courier
            </div>
          </div>
          {skus.length === 0 ? <div style={{ padding: 20, color: C.muted, fontSize: 13 }}>No returns in {label}.</div> : (
            <div style={{ overflowX: "auto" }}>
              <Table>
                <thead>
                  <tr>
                    <th>SKU</th>
                    <th style={{ minWidth: 140 }}>Kept · returned</th>
                    <Th num>Return %</Th>
                    <Th num>Payments</Th>
                  </tr>
                </thead>
                <tbody>
                  {shownSkus.map((s) => (
                    <tr key={s.sku} style={{ opacity: s.enough ? 1 : 0.65 }}>
                      <td style={{ maxWidth: 260 }}>
                        <div style={{ fontFamily: MONO, fontWeight: 600, color: C.ink }}>{s.sku}</div>
                        <div style={{ fontSize: 12, color: C.muted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={s.title}>{s.title}</div>
                      </td>
                      <td>
                        <SplitBar kept={s.delivered} customer={s.customer} courier={s.returns - s.customer} />
                        <div style={{ fontSize: 12, color: C.muted, marginTop: 3 }}>{s.delivered} kept · {s.customer} customer · {s.returns - s.customer} courier</div>
                      </td>
                      <Td num strong style={{ color: rateColor(s.return_rate) }}>
                        {s.return_rate == null ? "—" : `${s.return_rate}%`}
                      </Td>
                      <Td num tone={s.returns_net < 0 ? "bad" : undefined}>{fmt(s.returns_net)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
              {skus.length > 10 && (
                <button onClick={() => setShowAllSkus(!showAllSkus)} style={{ margin: 12, border: "none", background: "none", color: C.flipkart, fontWeight: 600, cursor: "pointer" }}>
                  {showAllSkus ? "Show the worst 10" : `Show all ${skus.length} SKUs`}
                </button>
              )}
            </div>
          )}
        </Card>

        {/* Reasons */}
        <Card>
          <div style={{ fontWeight: 700, fontSize: 16, color: C.ink }}>Why they come back</div>
          <div style={{ fontSize: 12, color: C.muted, marginBottom: 10 }}>Flipkart's reason, and its detail</div>
          {d.reasons.length === 0 ? <div style={{ fontSize: 13, color: C.muted }}>No returns in {label}.</div> : d.reasons.slice(0, 12).map((r) => (
            <div key={r.reason} style={{ marginBottom: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 13 }}>
                <span style={{ fontWeight: 600, color: r.reason === "Not given" ? C.faint : C.ink }}>{nice(r.reason)}</span>
                <span style={{ fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{r.count}</span>
              </div>
              <div style={{ height: 6, borderRadius: 3, background: C.sunken, marginTop: 3 }}>
                <div style={{ width: `${(100 * r.count) / maxReason}%`, height: "100%", borderRadius: 3, background: r.reason === "Not given" ? C.lineStrong : C.flipkart }} />
              </div>
              {r.subs.length > 0 && (
                <div style={{ fontSize: 12, color: C.muted, marginTop: 3 }}>{r.subs.map((x) => `${nice(x.sub)} · ${x.count}`).join("  ·  ")}</div>
              )}
            </div>
          ))}
        </Card>
      </div>

      {/* Every returned item */}
      <Card pad={false}>
        <div style={{ padding: "14px 16px", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", borderBottom: `1px solid ${C.sunken}` }}>
          <div style={{ fontWeight: 700, fontSize: 16, color: C.ink, marginRight: "auto" }}>Returned items</div>
          <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
            {chips.map(([k, l]) => (
              <button key={k} onClick={() => setKind(k)} aria-pressed={kind === k}
                style={{ border: `1px solid ${kind === k ? C.flipkart : C.line}`, background: kind === k ? C.flipkart : C.surface, color: kind === k ? C.onBrand : C.ink2,
                  borderRadius: R.full, padding: "5px 12px", fontSize: 13, fontWeight: 600, cursor: "pointer" }}>{l}</button>
            ))}
          </div>
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search SKU, order, return id, tracking…" aria-label="Search returns"
 style={{ width: mobile ? "100%" : 280 }} />
        </div>
        {rows.length === 0 ? <div style={{ padding: 20, color: C.muted, fontSize: 13 }}>Nothing matches.</div> : (
          <div style={{ overflowX: "auto" }}>
            <Table>
              <thead>
                <tr>
                  {["Item", "Who", "Reason", "Ordered", "Delivered", "Return", "Courier", "Payments"].map((h, i) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.order_item_id}>
                    <td style={{ maxWidth: 260 }}>
                      <div style={{ fontFamily: MONO, fontWeight: 600 }}>{r.sku}{r.quantity > 1 ? ` × ${r.quantity}` : ""}</div>
                      <div style={{ fontSize: 11, color: C.muted, fontFamily: MONO }}>{r.order_id}</div>
                    </td>
                    <td>
                      <Kind kind={r.kind} />
                      {r.status === "RETURN_REQUESTED" && <div style={{ fontSize: 11, color: C.warn, fontWeight: 600, marginTop: 3 }}>on the way back</div>}
                    </td>
                    <td style={{ maxWidth: 220 }}>
                      <div style={{ fontWeight: 600, color: r.reason ? C.ink : C.faint }}>{r.reason ? nice(r.reason) : "Not given"}</div>
                      {r.sub_reason && r.sub_reason !== r.reason && <div style={{ fontSize: 11, color: C.muted }}>{nice(r.sub_reason)}</div>}
                    </td>
                    <Td nowrap>{day(r.order_date)}</Td>
                    <Td nowrap tone={undefined}>{r.delivery_date ? day(r.delivery_date) : "never"}</Td>
                    <Td nowrap>{day(r.return_date)}</Td>
                    <Td nowrap>
                      <div>{r.courier || "—"}</div>
                      {r.tracking_id && <div style={{ fontSize: 11, color: C.muted, fontFamily: MONO }}>{r.tracking_id}</div>}
                    </Td>
                    <Td num tone={r.net == null ? undefined : r.net < 0 ? "bad" : undefined}>
                      {r.net == null ? "not paid yet" : fmt(r.net)}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            {d.listed < t.returns && <div style={{ padding: 12, fontSize: 12, color: C.muted }}>The newest {d.listed} of {t.returns} — pick a shorter period above to see the rest.</div>}
          </div>
        )}
      </Card>
    </div>
  );
}
