import React from "react";
import { Icon } from "./Icon";
import { toast } from "./Feedback";
import { toneOf } from "./tokens";
import { words } from "./format";

/** A short state or category: <Badge tone="good">Delivered</Badge> */
export function Badge({ tone = "neutral", icon, dot = false, title, children, style, onClick }) {
  const Tag = onClick ? "button" : "span";
  return (
    <Tag type={onClick ? "button" : undefined} onClick={onClick} title={title} className={`ui-badge ui-badge--${tone}`} style={style}>
      {dot && <i className="ui-dot" aria-hidden />}
      {icon && <Icon name={icon} size={13} />}
      {children}
    </Tag>
  );
}

/** A dot with its word — a state in running text or a table, never colour alone. */
export function StatusDot({ tone = "neutral", children, title }) {
  return (
    <span className="ui-status" style={{ color: tone === "neutral" ? undefined : toneOf(tone).fg }} title={title}>
      <i className="ui-dot" style={{ background: toneOf(tone).solid }} aria-hidden />{children}
    </span>
  );
}

/* Order states → tone and words, the same on every screen. */
const ORDER_TONES = {
  DELIVERED: "good", SHIPPED: "info", READY_TO_SHIP: "info", PENDING: "warn", HOLD: "warn", ON_HOLD: "warn",
  RTO: "bad", RTO_COMPLETE: "bad", RETURN: "bad", RETURNED: "bad", PREMIUM_RETURN: "bad", RETURN_REQUESTED: "warn", EXCHANGE: "info",
  CANCELLED: "neutral", LOST: "bad", CLAIM: "brand",
};
export function OrderStatus({ status, label }) {
  if (!status) return <span className="ui-faint">—</span>;
  const key = String(status).trim().toUpperCase().replace(/[\s-]+/g, "_");
  return <Badge tone={ORDER_TONES[key] || "neutral"}>{label || words(status)}</Badge>;
}

/** An id, SKU or code: monospaced, never broken across lines, copied when pressed if `copy`. */
export function Code({ children, muted = false, copy = false, title, style, wrap = false }) {
  const cls = `ui-code${muted ? " ui-code--muted" : ""}${wrap ? " ui-code--wrap" : ""}`;
  if (!copy) return <span className={cls} title={title} style={style}>{children}</span>;
  const text = copy === true ? String(children) : copy;
  const press = async (e) => {
    e.stopPropagation();
    try { await navigator.clipboard.writeText(text); toast("Copied."); } catch { toast("Couldn't copy it. Select the text and copy it by hand.", "bad"); }
  };
  return (
    <button type="button" className={`${cls} ui-code--copy`} style={style} title={title || "Copy"}
      onClick={press}>
      {children}<Icon name="copy" size={13} />
    </button>
  );
}
