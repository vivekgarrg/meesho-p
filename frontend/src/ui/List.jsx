import React from "react";
import { Thumb } from "./Table";

/** Rows of things — orders, transfers, files — where a table would be too wide. Goes inside a flush Card. */
export function List({ children, empty = "Nothing here.", maxHeight, style }) {
  const some = React.Children.toArray(children).length > 0;
  return <div className="ui-list" style={{ ...(maxHeight ? { maxHeight, overflowY: "auto" } : null), ...style }}>{some ? children : <p className="ui-list__empty">{empty}</p>}</div>;
}

/**
 * One row: a picture, what it is, and on the right what matters about it.
 *   image  a url, or `true` for the empty frame   lead  anything before it (a tick-box, a date)
 *   right  a figure or state   actions  buttons   tone  "good" | "bad" | "warn" tints the row
 */
export function ListRow({ image, lead, title, sub, right, actions, children, tone, active = false, onClick, size = 44, style }) {
  const cls = ["ui-list__row", tone && `is-${tone}`, active && "is-active", onClick && "is-click"].filter(Boolean).join(" ");
  const body = (
    <>
      {lead}
      {image !== undefined && <Thumb src={image === true ? null : image} size={size} />}
      <div className="ui-list__main">
        {title && <div className="ui-list__title">{title}</div>}
        {sub && <div className="ui-list__sub">{sub}</div>}
        {children}
      </div>
      {right && <div className="ui-list__right">{right}</div>}
      {actions && <div className="ui-actions" onClick={(e) => e.stopPropagation()}>{actions}</div>}
    </>
  );
  return onClick
    ? <div role="button" tabIndex={0} className={cls} style={style} aria-pressed={active} onClick={onClick} onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onClick(e); } }}>{body}</div>
    : <div className={cls} style={style}>{body}</div>;
}
