import React from "react";
import { Icon } from "./Icon";
import { toneOf } from "./tokens";

const cx = (...c) => c.filter(Boolean).join(" ");

/**
 * A panel. With a title it gets the standard header (title, description, actions).
 *   pad       true (default) | false for a table or list that runs edge to edge
 *   tone      brand | good | bad | warn | info — a tinted panel, for a state only
 *   onClick   makes the whole panel a button
 */
export const Card = React.forwardRef(function Card(
  { title, desc, actions, pad = true, tone, onClick, className, bodyStyle, children, as, ...rest }, ref,
) {
  const Tag = as || (onClick ? "button" : "section");
  const head = title || actions;
  const some = React.Children.toArray(children).length > 0;   // a card can be its header alone
  return (
    <Tag ref={ref} onClick={onClick} type={onClick && !as ? "button" : undefined}
      className={cx("ui-card", tone && `ui-card--${tone}`, onClick && "ui-card--click", !pad && "ui-card--flush", head && "ui-card--headed", className)} {...rest}>
      {head && <CardHeader title={title} desc={desc} actions={actions} />}
      {head ? some && <div className="ui-card__body" style={bodyStyle}>{children}</div> : children}
    </Tag>
  );
});

export function CardHeader({ title, desc, actions, icon }) {
  return (
    <header className="ui-card__head">
      <div className="ui-card__titles">
        <h2 className="ui-card__title">{icon && <Icon name={icon} />}{title}</h2>
        {desc && <p className="ui-card__desc">{desc}</p>}
      </div>
      {actions && <div className="ui-actions ui-actions--end">{actions}</div>}
    </header>
  );
}

/** A heading for a group of cards, or a smaller one inside a card (`small`). */
export function SectionTitle({ children, desc, actions, count, small = false, style }) {
  return (
    <div className={cx("ui-section", small && "ui-section--small")} style={style}>
      <div className="ui-card__titles">
        {small ? <h3>{children}{count !== undefined && <Count>{count}</Count>}</h3> : <h2>{children}{count !== undefined && <Count>{count}</Count>}</h2>}
        {desc && <p className="ui-card__desc">{desc}</p>}
      </div>
      {actions && <div className="ui-actions ui-actions--end">{actions}</div>}
    </div>
  );
}

export function Count({ children, tone }) {
  return <span className={cx("ui-count", tone && `ui-count--${tone}`)}>{children}</span>;
}

/**
 * Figures in one ruled strip, like a line of a ledger: label, number, note.
 * Put <Stat>s in a <StatGrid>; a Stat with onClick filters or leads somewhere.
 */
export function StatGrid({ children, min = 160, style, className }) {
  return <div className={cx("ui-stats", className)} style={{ "--stat-min": `${min}px`, ...style }}>{children}</div>;
}

export function Stat({ label, value, sub, tone, icon, onClick, active = false, hint, loading = false, children }) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag type={onClick ? "button" : undefined} onClick={onClick} title={hint} aria-pressed={onClick ? active : undefined}
      className={cx("ui-stat", onClick && "ui-stat--click", active && "is-active")}>
      <span className="ui-stat__label">{icon && <Icon name={icon} size={16} />}{label}</span>
      {loading ? <span className="ui-skel" style={{ height: 24, width: "60%" }} />
        : <span className={cx("ui-stat__value", typeof value === "string" && /^[−+\-]?[₹\d]/.test(value) && "is-figure")} style={tone ? { color: toneOf(tone).fg } : undefined}>{value ?? "—"}</span>}
      {sub && <span className="ui-stat__sub">{sub}</span>}
      {children}
    </Tag>
  );
}

/**
 * The one number a page is about — net profit, say — with what it's made of beside it.
 *   figures  [{ label, value, tone? }]   children  badges under the number
 */
export function Headline({ label, value, tone, figures = [], aside, children, style }) {
  return (
    <section className="ui-card ui-headline" style={style}>
      <div className="ui-headline__main">
        <span className="ui-headline__label">{label}{aside}</span>
        <strong className="ui-headline__value" style={tone ? { color: toneOf(tone).fg } : undefined}>{value}</strong>
        {children && <div className="ui-row" style={{ gap: 6, flexWrap: "wrap" }}>{children}</div>}
      </div>
      {figures.length > 0 && (
        <dl className="ui-headline__figures">
          {figures.map((f) => <div key={f.label}><dt>{f.label}</dt><dd style={f.tone ? { color: toneOf(f.tone).fg } : undefined}>{f.value}</dd></div>)}
        </dl>
      )}
    </section>
  );
}

/** Vertical and wrapping-horizontal spacing, so screens don't invent their own. */
export function Stack({ gap = 16, children, className, style, as: Tag = "div", ...rest }) {
  return <Tag className={cx("ui-stack", className)} style={{ gap, ...style }} {...rest}>{children}</Tag>;
}
export function Row({ gap = 8, align = "center", justify, wrap = true, children, className, style, ...rest }) {
  return (
    <div className={cx("ui-row", className)} style={{ gap, alignItems: align, justifyContent: justify, flexWrap: wrap ? "wrap" : "nowrap", ...style }} {...rest}>{children}</div>
  );
}
/** Equal columns at least `min` wide, as many as fit. */
export function Grid({ min = 280, gap = 16, children, className, style }) {
  return <div className={cx("ui-grid", className)} style={{ "--grid-min": `${min}px`, gap, ...style }}>{children}</div>;
}
