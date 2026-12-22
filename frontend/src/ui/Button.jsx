import React from "react";
import { Link } from "react-router-dom";
import { Icon } from "./Icon";

const cx = (...c) => c.filter(Boolean).join(" ");

/**
 * The only button. One `primary` per view — the thing most people came to do.
 *   variant  primary | secondary (default) | soft | quiet | danger | dangerSolid | link
 *   size     sm | md | lg
 *   icon / iconRight   names from Icon.jsx
 *   loading  shows a spinner, keeps its width, can't be pressed again
 *   to / href  the same look as a link (route / outside address)
 *   as="label"  around a hidden file input
 */
export const Button = React.forwardRef(function Button(
  { variant = "secondary", size = "md", icon, iconRight, loading = false, block = false, active = false, to, href, as, className, children, disabled, type, ...rest }, ref,
) {
  const cls = cx("ui-btn", `ui-btn--${variant}`, `ui-btn--${size}`, block && "ui-btn--block", active && "is-active",
    loading && "is-loading", !children && children !== 0 && "ui-btn--icon", className);
  const glyph = size === "lg" ? 20 : size === "sm" ? 16 : 18;
  const inner = (
    <>
      {loading && <span className="ui-spin ui-btn__spin" aria-hidden />}
      {icon && (typeof icon === "string" ? <Icon name={icon} size={glyph} /> : icon)}
      {(children || children === 0) && <span className="ui-btn__label">{children}</span>}
      {iconRight && <Icon name={iconRight} size={glyph} />}
    </>
  );
  if (to && !disabled) return <Link ref={ref} to={to} className={cls} {...rest}>{inner}</Link>;
  if (href && !disabled) return <a ref={ref} href={href} className={cls} {...rest}>{inner}</a>;
  if (as) { const Tag = as; return <Tag ref={ref} className={cls} aria-disabled={disabled || undefined} {...rest}>{inner}</Tag>; }
  return (
    <button ref={ref} type={type || "button"} className={cls} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {inner}
    </button>
  );
});

/** A button that is only an icon. `label` is what a screen reader and the tooltip say. */
export const IconButton = React.forwardRef(function IconButton({ icon, label, variant = "quiet", size = "md", ...rest }, ref) {
  return <Button ref={ref} variant={variant} size={size} icon={icon} aria-label={label} title={label} {...rest} />;
});

/** Buttons side by side, wrapping on a narrow screen. */
export function Actions({ children, align = "start", className, style }) {
  return <div className={cx("ui-actions", align !== "start" && `ui-actions--${align}`, className)} style={style}>{children}</div>;
}
