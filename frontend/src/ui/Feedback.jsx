import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";
import { Button, IconButton } from "./Button";

const cx = (...c) => c.filter(Boolean).join(" ");
const TONE_ICON = { good: "checkCircle", bad: "error", warn: "alert", info: "info", brand: "info", neutral: "info" };

/** Something the reader should know, in the page. `actions` sit at the right. */
export function Alert({ tone = "info", title, children, actions, onClose, icon, compact = false, style }) {
  return (
    <div className={cx("ui-alert", `ui-alert--${tone}`, compact && "ui-alert--compact")} role={tone === "bad" ? "alert" : "status"} style={style}>
      {icon !== false && <Icon name={icon || TONE_ICON[tone] || "info"} size={18} />}
      <div className="ui-alert__text">{title && <b>{title}</b>}{children && <div>{children}</div>}</div>
      {actions && <div className="ui-actions">{actions}</div>}
      {onClose && <IconButton icon="close" label="Dismiss" size="sm" onClick={onClose} />}
    </div>
  );
}

/** Nothing to show: say why, and what to do next. */
export function EmptyState({ icon = "inbox", title, children, action, compact = false, style }) {
  return (
    <div className={cx("ui-empty", compact && "ui-empty--compact")} style={style}>
      <span className="ui-empty__icon"><Icon name={icon} size={compact ? 20 : 26} /></span>
      {title && <h3>{title}</h3>}
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

/** It didn't load: what happened, and a way to try again. */
export function ErrorState({ title = "This didn't load", message, onRetry, compact = false, style }) {
  return (
    <div className={cx("ui-empty ui-empty--error", compact && "ui-empty--compact")} role="alert" style={style}>
      <span className="ui-empty__icon"><Icon name="error" size={compact ? 20 : 26} /></span>
      <h3>{title}</h3>
      {message && <p>{String(message)}</p>}
      {onRetry && <Button size="sm" icon="refresh" onClick={onRetry}>Try again</Button>}
    </div>
  );
}

/**
 * In place of a page or card whose first answer hasn't come: a placeholder while
 * it's asked for, an error with a retry once it has failed. Never spins forever.
 *   if (!data) return <Waiting failed={failed} onRetry={load} skeleton />;
 */
export function Waiting({ failed, onRetry, skeleton = false, title, children }) {
  if (failed) return <div className="ui-card"><ErrorState title={title} message="The server didn't answer properly. Nothing is lost." onRetry={onRetry} /></div>;
  return skeleton ? <PageSkeleton /> : <Loading>{children}</Loading>;
}

export function Spinner({ size = 18, label }) {
  return <span className="ui-spin" style={{ width: size, height: size }} role={label ? "status" : undefined} aria-label={label} aria-hidden={label ? undefined : true} />;
}

export function Loading({ children = "Loading…", compact = false, style }) {
  return <div className={cx("ui-loading", compact && "ui-loading--compact")} role="status" style={style}><Spinner size={compact ? 16 : 22} /><span>{children}</span></div>;
}

/** Grey shapes where content will be, so the page doesn't jump when it arrives. */
export function Skeleton({ height = 16, width = "100%", style }) {
  return <span className="ui-skel" style={{ height, width, ...style }} aria-hidden />;
}
export function SkeletonRows({ rows = 6, height = 18 }) {
  return (
    <div className="ui-skelrows" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => <Skeleton key={i} height={height} width={`${96 - ((i * 13) % 34)}%`} />)}
    </div>
  );
}
/** The usual page while it loads: figures, then a table. */
export function PageSkeleton({ stats = 4, rows = 8 }) {
  return (
    <div className="ui-stack" style={{ gap: 16 }} role="status" aria-label="Loading">
      {stats > 0 && <div className="ui-stats" style={{ "--stat-min": "160px" }}>{Array.from({ length: stats }, (_, i) => <div className="ui-stat" key={i}><Skeleton height={12} width="55%" /><Skeleton height={24} width="70%" /></div>)}</div>}
      <div className="ui-card"><SkeletonRows rows={rows} /></div>
    </div>
  );
}

/** A bar for progress or a share. `value` is 0–100. */
export function Meter({ value, tone = "brand", height = 6, label, style }) {
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  return <span className="ui-meter" role="progressbar" aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100} aria-label={label} style={{ height, ...style }}><i className={`ui-meter--${tone}`} style={{ width: `${v}%` }} /></span>;
}

/** One whole split into its parts. parts: [{ label, value, color }]; `legend` names them underneath with their numbers. */
export function SplitBar({ parts, height = 8, legend = false, format = (v) => v.toLocaleString("en-IN") }) {
  const some = parts.filter((p) => p.value > 0);
  return (
    <div className="ui-split">
      <div role="img" aria-label={some.map((p) => `${p.label} ${format(p.value)}`).join(", ") || "Nothing yet"} className="ui-split__bar" style={{ height }}>
        {some.map((p) => <i key={p.label} title={`${p.label}: ${format(p.value)}`} style={{ flex: p.value, background: p.color }} />)}
      </div>
      {legend && <div className="ui-split__legend">{parts.map((p) => <span key={p.label}><i style={{ background: p.color }} aria-hidden />{p.label} <b>{format(p.value)}</b></span>)}</div>}
    </div>
  );
}

/** Horizontal bars: label, bar, value. rows: [{ key?, label, value, tone?, color?, tooltip?, sub?, parts? }] — `parts` splits the bar, as in SplitBar. */
export function BarList({ rows, tone = "info", color, format = (v) => (v ?? 0).toLocaleString("en-IN"), onRow }) {
  const max = Math.max(1, ...rows.map((r) => r.value || 0));
  return (
    <div className="ui-bars" role="list">
      {rows.map((r) => {
        const Tag = onRow ? "button" : "div";
        return (
          <Tag key={r.key || r.label} role={onRow ? undefined : "listitem"} type={onRow ? "button" : undefined} className="ui-bars__row" onClick={onRow ? () => onRow(r) : undefined} title={r.tooltip || `${r.label}: ${format(r.value)}`}>
            <span className="ui-bars__label">{r.label}{r.sub && <small>{r.sub}</small>}</span>
            {r.parts ? <span style={{ width: `${Math.max(r.value ? 2 : 0, (100 * (r.value || 0)) / max)}%` }}><SplitBar parts={r.parts} /></span> : <span className="ui-meter" style={{ height: 8 }}><i className={r.color || color ? undefined : `ui-meter--${r.tone || tone}`} style={{ width: `${Math.max(r.value ? 2 : 0, (100 * (r.value || 0)) / max)}%`, background: r.color || color || undefined }} /></span>}
            <span className="ui-bars__value">{format(r.value)}</span>
          </Tag>
        );
      })}
    </div>
  );
}

// ── Toasts ───────────────────────────────────────────────────────────────────
const listeners = new Set();
let nextId = 1;

/** toast("Saved") · toast("Couldn't save — try again", "bad"). Callable from anywhere. */
export function toast(message, tone = "good", ms = tone === "bad" ? 8000 : 4000) {
  const t = { id: nextId++, message, tone, ms };
  listeners.forEach((l) => l(t));
}

/** Mounted once, in App. */
export function ToastHost() {
  const [items, setItems] = useState([]);
  useEffect(() => {
    const add = (t) => {
      setItems((s) => [...s.slice(-3), t]);
      setTimeout(() => setItems((s) => s.filter((x) => x.id !== t.id)), t.ms);
    };
    listeners.add(add);
    return () => listeners.delete(add);
  }, []);
  return createPortal(
    <div className="ui-toasts" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={`ui-toast ui-toast--${t.tone}`}>
          <Icon name={TONE_ICON[t.tone] || "info"} size={18} />
          <span>{t.message}</span>
          <button type="button" aria-label="Dismiss" onClick={() => setItems((s) => s.filter((x) => x.id !== t.id))}><Icon name="close" size={16} /></button>
        </div>
      ))}
    </div>,
    document.body,
  );
}
