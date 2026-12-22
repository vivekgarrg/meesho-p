import React, { useState } from "react";
import { Button, Card, Chip, EmptyState, FilterChips, Headline, IconButton, Input, Loading, Modal, Money, Row, Segmented, Tabs } from "../../ui";

/*
 * What the Meesho and Flipkart SKU analyses share: the row of views over the
 * list, the profit figure, and the window that opens on one SKU.
 */

export const pct = (n, d) => (d > 0 ? Math.round((n / d) * 100) : 0);
export const rateTone = (p) => (p >= 70 ? "good" : p >= 45 ? "warn" : "bad");

/** All · Profitable · In loss · … with counts, and SKU / Parent SKU at the right. */
export function SkuViews({ views, view, onView, groupBy, onGroupBy, groups }) {
  return (
    <Row justify="space-between" gap={12}>
      <FilterChips label="Show" value={view} onChange={onView} options={views.filter(Boolean).map((v) => ({ value: v.id, label: v.label, count: v.count, tone: v.tone }))} />
      <Row gap={10}>
        {groupBy === "parent" && <span className="ui-muted ui-small">{groups} parent group{groups === 1 ? "" : "s"} · a SKU with no parent is its own group</span>}
        <Segmented label="Group by" value={groupBy} onChange={onGroupBy} options={[{ value: "sku", label: "By SKU" }, { value: "parent", label: "By parent" }]} />
      </Row>
    </Row>
  );
}

/** Which months the open report covers: all time, a month, or two dates. */
export function MonthChips({ months, month, onSelect, toRange, short }) {
  const [custom, setCustom] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  return (
    <div className="ui-stack" style={{ gap: 10 }}>
      <div className="ui-chips" role="group" aria-label="Period">
        <Chip active={month === null} onClick={() => onSelect(null, {})}>All time</Chip>
        {months.slice(0, 12).map((m) => <Chip key={m} active={month === m} onClick={() => onSelect(m, toRange(m))}>{short(m)}</Chip>)}
        <Chip active={custom || month === "custom"} onClick={() => setCustom((s) => !s)} icon="calendar">Dates</Chip>
      </div>
      {custom && (
        <Row>
          <Input type="date" size="sm" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} style={{ width: 150 }} />
          <span className="ui-muted">to</span>
          <Input type="date" size="sm" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} style={{ width: 150 }} />
          <Button size="sm" variant="primary" disabled={!from || !to} onClick={() => { onSelect("custom", { date_from: from, date_to: to }); setCustom(false); }}>Show</Button>
        </Row>
      )}
    </div>
  );
}

/**
 * The window on one SKU (or one parent): its net profit, a period, and its tabs.
 *   period  the control that picks the period     empty  nothing sold in it
 */
export function SkuReportModal({ title, desc, scope, net, label, figures, tabs, tab, onTab, period, loading, error, empty, onClose, children }) {
  const [full, setFull] = useState(false);
  return (
    <Modal open onClose={onClose} title={title} desc={desc} size={full ? "full" : "xl"}
      actions={<IconButton icon={full ? "minus" : "open"} label={full ? "Smaller window" : "Fill the screen"} onClick={() => setFull((v) => !v)} />}
      top={<Tabs tabs={tabs} value={tab} onChange={onTab} label="Report" />}>
      <div className="ui-stack" style={{ gap: 16, minHeight: 360 }}>
        {scope}
        {period}
        {error || (loading ? <Loading>Loading {label}…</Loading>
          : empty ? <EmptyState icon="chart" title={`Nothing settled for ${label}`}>Pick another period above.</EmptyState>
            : (
              <>
                {tab === "overview" && (
                  <Headline label={`Net profit · ${label}`} value={<Money value={net} style={{ fontWeight: 700 }} />} figures={figures} />
                )}
                {children}
              </>
            ))}
      </div>
    </Modal>
  );
}

/** The chart of the products that move the total most. */
export function ImpactCard({ count, parent, children }) {
  return (
    <Card title={`Biggest movers · top ${count} ${parent ? "parents" : "SKUs"}`} desc={`Profit in green, loss in red. Click a bar to ${parent ? "see its SKUs" : "open the SKU"}.`}>{children}</Card>
  );
}
