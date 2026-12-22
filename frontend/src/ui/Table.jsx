import React from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";
import { EmptyState } from "./Feedback";

const cx = (...c) => c.filter(Boolean).join(" ");

/**
 * A table that scrolls inside its own box. Write plain <thead>/<tbody>/<tr>;
 * use <Th> and <Td> for numbers (`num`), sorting and quieter text.
 *   dense      tighter rows
 *   maxHeight  scrolls down too, with the header staying put
 *   minWidth   below this the table scrolls sideways rather than squeezing
 */
export function Table({ children, dense = false, maxHeight, minWidth, className, style, wrapStyle, ...rest }) {
  return (
    <div className={cx("ui-tablewrap", maxHeight && "ui-tablewrap--tall")} style={{ maxHeight, ...wrapStyle }} tabIndex={0} role="region" aria-label={rest["aria-label"] || "Table"}>
      <table className={cx("ui-table", dense && "ui-table--dense", className)} style={{ minWidth, ...style }} {...rest}>{children}</table>
    </div>
  );
}

export function Th({ num = false, sort, onSort, children, className, ...rest }) {
  return (
    <th scope="col" className={cx(num && "is-num", className)} aria-sort={sort === "asc" ? "ascending" : sort === "desc" ? "descending" : undefined} {...rest}>
      {onSort ? (
        <button type="button" className={cx("ui-sort", sort && "is-on")} onClick={onSort}>
          {children}<Icon name={sort === "asc" ? "up" : sort === "desc" ? "down" : "sort"} size={15} />
        </button>
      ) : children}
    </th>
  );
}

export function Td({ num = false, muted = false, strong = false, nowrap = false, tone, children, className, ...rest }) {
  return <td className={cx(num && "is-num", muted && "is-muted", strong && "is-strong", nowrap && "is-nowrap", tone && `is-${tone}`, className)} {...rest}>{children}</td>;
}

/** The one row of a table with nothing in it. */
export function EmptyRow({ cols, colSpan = cols, children = "Nothing here yet.", ...rest }) {
  return <tr className="ui-table__empty"><td colSpan={colSpan}><EmptyState compact {...rest}>{children}</EmptyState></td></tr>;
}

/** "1–25 of 340" and Previous / Next. Shows nothing when everything fits on one page. */
export function Pagination({ page, pageSize, total, onChange, always = false }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (!always && pages <= 1) return null;
  return (
    <nav className="ui-pager" aria-label="Pages">
      <span>{Math.min((page - 1) * pageSize + 1, total).toLocaleString("en-IN")}–{Math.min(page * pageSize, total).toLocaleString("en-IN")} of {total.toLocaleString("en-IN")}</span>
      <div>
        <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" disabled={page <= 1} onClick={() => onChange(page - 1)}><Icon name="left" size={16} /><span className="ui-btn__label">Previous</span></button>
        <span className="ui-pager__page">Page {page} of {pages}</span>
        <button type="button" className="ui-btn ui-btn--secondary ui-btn--sm" disabled={page >= pages} onClick={() => onChange(page + 1)}><span className="ui-btn__label">Next</span><Icon name="right" size={16} /></button>
      </div>
    </nav>
  );
}

/** A product's photo, or a quiet placeholder. */
export function Thumb({ src, size = 40, alt = "", onClick, zoom = false }) {
  const [broken, setBroken] = React.useState(false);
  const [at, setAt] = React.useState(null);      // where the enlarged picture sits while the pointer is over a `zoom` thumbnail
  React.useEffect(() => { setBroken(false); }, [src]);
  const style = { width: size, height: size };
  if (!src || broken) return <span className="ui-thumb ui-thumb--none" style={style} aria-hidden><Icon name="image" size={Math.round(size * 0.45)} /></span>;
  const place = (e) => {
    const r = e.currentTarget.getBoundingClientRect(), w = 300;
    setAt({ left: r.right + 12 + w < window.innerWidth ? r.right + 12 : Math.max(8, r.left - 12 - w),
      top: Math.min(Math.max(8, r.top + r.height / 2 - w / 2), window.innerHeight - w - 8) });
  };
  return (
    <>
      <img className="ui-thumb" src={src} alt={alt} loading="lazy" decoding="async" referrerPolicy="no-referrer" style={{ ...style, cursor: onClick || zoom ? "zoom-in" : undefined }}
        onError={() => setBroken(true)} onClick={onClick} onMouseEnter={zoom ? place : undefined} onMouseLeave={zoom ? () => setAt(null) : undefined} />
      {at && createPortal(<img className="ui-zoomed" src={src} alt="" style={at} />, document.body)}
    </>
  );
}

/** What can be done with the ticked rows — in reach at the foot of the screen while any are ticked. */
export function SelectionBar({ count, note, onClear, disabled, children }) {
  if (!count) return null;
  return (
    <div role="region" aria-label="Selected rows" className="ui-selected">
      <b>{count.toLocaleString("en-IN")} selected</b>
      {note && <span>{note}</span>}
      <div className="ui-actions ui-actions--end">
        {onClear && <button type="button" className="ui-selected__clear" onClick={onClear} disabled={disabled}>Clear</button>}
        {children}
      </div>
    </div>
  );
}

/** Photo, SKU and name — how a product looks in any list. */
export function ProductCell({ src, sku, name, meta, size = 40, onImage, zoom = false, noImage = false }) {
  return (
    <div className="ui-product">
      {!noImage && <Thumb src={src} size={size} onClick={onImage} zoom={zoom} />}
      <div className="ui-product__text">
        {sku && <span className="ui-product__sku">{sku}</span>}
        {name && <span className="ui-product__name">{name}</span>}
        {meta && <span className="ui-product__meta">{meta}</span>}
      </div>
    </div>
  );
}

/**
 * A table from a list of columns, for plain read-only lists.
 *   cols  [{ label, render(row), num, muted, strong, nowrap, tone, width }]   tone may be a function of the row
 */
export function Columns({ cols, rows, empty = "Nothing in this period.", rowKey, onRow, rowActive, sort, onSort, ...rest }) {
  return (
    <Table {...rest}>
      <thead><tr>{cols.map((c, i) => <Th key={i} num={c.num} sort={sort && c.sort === sort.by ? sort.dir : undefined} onSort={c.sort && onSort ? () => onSort(c.sort) : undefined} style={c.width ? { width: c.width, minWidth: c.width } : undefined}>{c.label}</Th>)}</tr></thead>
      <tbody>
        {rows.length === 0 && <EmptyRow cols={cols.length}>{empty}</EmptyRow>}
        {rows.map((r, ri) => (
          <tr key={rowKey ? rowKey(r, ri) : ri} onClick={onRow ? () => onRow(r) : undefined} className={[onRow && "is-click", rowActive?.(r) && "is-active"].filter(Boolean).join(" ") || undefined}>
            {cols.map((c, i) => <Td key={i} num={c.num} muted={c.muted} strong={c.strong} nowrap={c.nowrap} tone={typeof c.tone === "function" ? c.tone(r) : c.tone}>{c.render(r)}</Td>)}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
