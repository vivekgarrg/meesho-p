import React from "react";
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
export function EmptyRow({ colSpan, children = "Nothing here yet.", ...rest }) {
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
export function Thumb({ src, size = 40, alt = "", onClick }) {
  const [broken, setBroken] = React.useState(false);
  React.useEffect(() => { setBroken(false); }, [src]);
  const style = { width: size, height: size };
  if (!src || broken) return <span className="ui-thumb ui-thumb--none" style={style} aria-hidden><Icon name="image" size={Math.round(size * 0.45)} /></span>;
  return <img className="ui-thumb" src={src} alt={alt} loading="lazy" decoding="async" referrerPolicy="no-referrer" style={{ ...style, cursor: onClick ? "zoom-in" : undefined }} onError={() => setBroken(true)} onClick={onClick} />;
}

/** Photo, SKU and name — how a product looks in any list. */
export function ProductCell({ src, sku, name, meta, size = 40, onImage }) {
  return (
    <div className="ui-product">
      <Thumb src={src} size={size} onClick={onImage} />
      <div className="ui-product__text">
        {sku && <span className="ui-product__sku">{sku}</span>}
        {name && <span className="ui-product__name">{name}</span>}
        {meta && <span className="ui-product__meta">{meta}</span>}
      </div>
    </div>
  );
}
