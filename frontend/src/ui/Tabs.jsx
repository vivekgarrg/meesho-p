import React, { useEffect, useRef } from "react";
import { Icon } from "./Icon";

const cx = (...c) => c.filter(Boolean).join(" ");

/** On a phone a row of tabs scrolls sideways: keep the one you are on in view. */
function useShowActive(value, count) {
  const ref = useRef(null);
  useEffect(() => {
    const box = ref.current, on = box?.querySelector(".is-on");
    if (!on || box.scrollWidth <= box.clientWidth) return;
    const b = box.getBoundingClientRect(), o = on.getBoundingClientRect();
    if (o.left < b.left || o.right > b.right) box.scrollLeft += o.left - b.left - (b.width - o.width) / 2;
  }, [value, count]);
  return ref;
}

/**
 * The sections of a page: a line of tabs under the page title.
 * tabs: [{ key, label, icon?, count?, hidden?, tone? }]
 */
export function Tabs({ tabs, value, onChange, right, style, label = "Sections" }) {
  const shown = tabs.filter((t) => !t.hidden);
  const list = useShowActive(value, shown.length);
  return (
    <div className="ui-tabs" style={style}>
      <div ref={list} role="tablist" aria-label={label} className="ui-tabs__list">
        {shown.map((t) => (
          <button key={t.key} role="tab" type="button" aria-selected={t.key === value} className={cx("ui-tab", t.key === value && "is-on")} onClick={() => onChange(t.key)}>
            {t.icon && <Icon name={t.icon} size={17} />}
            {t.label}
            {t.count != null && <span className="ui-count">{t.count}</span>}
          </button>
        ))}
      </div>
      {right && <div className="ui-tabs__right">{right}</div>}
    </div>
  );
}

/**
 * Two to five ways to see the same thing (chart / table, 7 / 30 / 90 days).
 * options: [{ value, label, icon?, count?, title?, disabled? }] or plain strings
 */
export function Segmented({ options, value, onChange, size = "md", label, disabled = false, block = false, style }) {
  return (
    <div role="group" aria-label={label} className={cx("ui-seg", `ui-seg--${size}`, block && "ui-seg--block")} style={style}>
      {options.map((raw) => {
        const o = typeof raw === "object" ? raw : { value: raw, label: String(raw) };
        const on = o.value === value;
        return (
          <button key={String(o.value)} type="button" aria-pressed={on} disabled={disabled || o.disabled} title={o.title} className={cx(on && "is-on", o.tone && `is-${o.tone}`)} onClick={() => onChange(o.value)}>
            {o.icon && <Icon name={o.icon} size={16} />}{o.label}{o.count != null && <span className="ui-count">{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Filters over a list, each with its count. One choice by default; `multi` for a Set or array of values.
 * options: [{ value, label, count?, tone?, icon?, title? }]
 */
export function FilterChips({ options, value, onChange, multi = false, label = "Filter", style }) {
  const has = (v) => (multi ? (value instanceof Set ? value.has(v) : (value || []).includes(v)) : value === v);
  return (
    <div role="group" aria-label={label} className="ui-chips" style={style}>
      {options.filter((o) => !o.hidden).map((o) => (
        <Chip key={String(o.value)} active={has(o.value)} onClick={() => onChange(o.value)} count={o.count} tone={o.tone} icon={o.icon} title={o.title} disabled={o.disabled}>{o.label}</Chip>
      ))}
    </div>
  );
}

export function Chip({ active = false, onClick, count, tone, icon, title, disabled, onRemove, children, style }) {
  return (
    <button type="button" className={cx("ui-chip", active && "is-on")} aria-pressed={active} onClick={onClick || onRemove} title={title} disabled={disabled} style={style}>
      {tone && <i className={`ui-dot ui-dot--${tone}`} aria-hidden />}
      {icon && <Icon name={icon} size={15} />}
      {children}
      {count != null && <b>{typeof count === "number" ? count.toLocaleString("en-IN") : count}</b>}
      {onRemove && <Icon name="close" size={14} />}
    </button>
  );
}

/** Search on the left, filters after it, actions at the right end; wraps on a phone. */
export function Toolbar({ children, right, inCard = false, style }) {
  return (
    <div className={`ui-toolbar${inCard ? " ui-toolbar--card" : ""}`} style={style}>
      {children}
      {right && <div className="ui-actions ui-actions--end ui-toolbar__right">{right}</div>}
    </div>
  );
}
