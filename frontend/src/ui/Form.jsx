import React, { useId, useRef, useState } from "react";
import { Button } from "./Button";
import { Icon } from "./Icon";

const cx = (...c) => c.filter(Boolean).join(" ");

export const Input = React.forwardRef(function Input({ size = "md", mono = false, invalid = false, className, ...rest }, ref) {
  return <input ref={ref} className={cx("ui-input", size !== "md" && `ui-input--${size}`, mono && "ui-input--mono", invalid && "is-invalid", className)} aria-invalid={invalid || undefined} {...rest} />;
});

export const Textarea = React.forwardRef(function Textarea({ mono = false, invalid = false, className, ...rest }, ref) {
  return <textarea ref={ref} className={cx("ui-input ui-input--area", mono && "ui-input--mono", invalid && "is-invalid", className)} aria-invalid={invalid || undefined} {...rest} />;
});

/** <Select options={[{ value, label }]} /> or plain <option> children. */
export const Select = React.forwardRef(function Select({ size = "md", invalid = false, options, className, children, style, ...rest }, ref) {
  return (
    <span className={cx("ui-select", size !== "md" && `ui-select--${size}`, invalid && "is-invalid", className)} style={style}>
      <select ref={ref} aria-invalid={invalid || undefined} {...rest}>
        {options ? options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>) : children}
      </select>
      <Icon name="down" size={18} />
    </span>
  );
});

/** A search field with a clear button. */
export function SearchInput({ value, onChange, placeholder = "Search…", label, size = "md", style, className, ...rest }) {
  return (
    <span className={cx("ui-search", size !== "md" && `ui-search--${size}`, className)} style={style}>
      <Icon name="search" size={18} />
      <input type="text" inputMode="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={label || placeholder}
        onKeyDown={(e) => { if (e.key === "Escape" && value) { e.stopPropagation(); onChange(""); } }} {...rest} />
      {value && <button type="button" aria-label="Clear search" onClick={() => onChange("")}><Icon name="close" size={16} /></button>}
    </span>
  );
}

/** A label above a control, with a hint or an error under it. The control gets the label's id by itself. */
export function Field({ label, hint, error, required = false, optional = false, children, style, className }) {
  const id = useId();
  const child = React.Children.count(children) === 1 && React.isValidElement(children) && !children.props.id
    ? React.cloneElement(children, { id }) : children;
  return (
    <div className={cx("ui-field", className)} style={style}>
      {label && <label className="ui-field__label" htmlFor={id}>{label}{required && <i aria-hidden> *</i>}{optional && <em> optional</em>}</label>}
      {child}
      {error ? <span className="ui-field__error" role="alert">{error}</span> : hint ? <span className="ui-field__hint">{hint}</span> : null}
    </div>
  );
}

/** Fields side by side, as many as fit. */
/** Fields side by side. fill: a row of few fields keeps their width instead of stretching. */
export function FieldGrid({ min = 200, fill = false, children, style }) {
  return <div className={cx("ui-grid ui-fields", fill && "ui-fields--fill")} style={{ "--grid-min": `${min}px`, ...style }}>{children}</div>;
}

export function Checkbox({ checked, onChange, label, hint, indeterminate = false, disabled, children, className, style, ...rest }) {
  const text = label ?? children;
  return (
    <label className={cx("ui-check", disabled && "is-disabled", className)} style={style}>
      <input type="checkbox" checked={!!checked} disabled={disabled} onChange={(e) => onChange?.(e.target.checked, e)}
        ref={(el) => { if (el) el.indeterminate = indeterminate; }} {...rest} />
      {(text || hint) && <span>{text}{hint && <small>{hint}</small>}</span>}
    </label>
  );
}

export function Radio({ checked, onChange, label, hint, name, disabled, style }) {
  return (
    <label className={cx("ui-check", disabled && "is-disabled")} style={style}>
      <input type="radio" name={name} checked={!!checked} disabled={disabled} onChange={() => onChange?.()} />
      <span>{label}{hint && <small>{hint}</small>}</span>
    </label>
  );
}

/** One of a few ways of working, as a card: a title, what it means, and its own settings below when picked. */
export function OptionCard({ checked, onChange, title, hint, name, disabled, children }) {
  return (
    <label className={cx("ui-option", checked && "is-on", disabled && "is-disabled")}>
      <input type="radio" name={name} checked={!!checked} disabled={disabled} onChange={() => onChange?.()} />
      <span style={{ minWidth: 0, flex: 1 }}><b>{title}</b>{hint && <small>{hint}</small>}{children}</span>
    </label>
  );
}

/** On / off, effective straight away (a checkbox is for something saved later). */
export function Switch({ checked, onChange, label, hint, disabled, tone = "brand", title, "aria-label": ariaLabel }) {
  return (
    <label className={cx("ui-switch", disabled && "is-disabled")} title={title}>
      <input type="checkbox" role="switch" checked={!!checked} disabled={disabled} aria-label={ariaLabel} onChange={(e) => onChange?.(e.target.checked, e)} />
      <i className={`ui-switch__track ui-switch__track--${tone}`} aria-hidden />
      {(label || hint) && <span>{label}{hint && <small>{hint}</small>}</span>}
    </label>
  );
}

/** Drop files here, or press to choose them. */
export function FileDrop({ onFiles, accept, multiple = false, title = "Drop a file here, or choose one", hint, icon = "upload", busy = false, busyText = "Uploading…", disabled = false, file, compact = false, children, inputProps, style }) {
  const ref = useRef(null);
  const [over, setOver] = useState(false);
  const take = (list) => { const files = Array.from(list || []); if (files.length) onFiles(multiple ? files : files.slice(0, 1)); };
  const off = disabled || busy;
  return (
    <div className={cx("ui-drop", over && "is-over", off && "is-disabled", compact && "ui-drop--compact")} style={style}
      role="button" tabIndex={off ? -1 : 0} aria-disabled={off}
      onClick={() => !off && ref.current?.click()}
      onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && !off) { e.preventDefault(); ref.current?.click(); } }}
      onDragOver={(e) => { e.preventDefault(); if (!off) setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); if (!off) take(e.dataTransfer.files); }}>
      <input ref={ref} type="file" accept={accept} multiple={multiple} hidden onClick={(e) => e.stopPropagation()}
        onChange={(e) => { take(e.target.files); e.target.value = ""; }} {...inputProps} />
      {busy ? <span className="ui-spin" aria-hidden /> : <Icon name={file ? "doc" : icon} size={compact ? 20 : 26} />}
      <span className="ui-drop__title">{busy ? busyText : file || title}</span>
      {hint && <span className="ui-drop__hint">{hint}</span>}
      {children}
    </div>
  );
}

/** A button that opens the file chooser. Takes Button's props; onFiles gets an array. */
export function FileButton({ onFiles, accept, multiple = false, children, ...rest }) {
  const ref = useRef(null);
  return (
    <>
      <Button {...rest} onClick={() => ref.current?.click()}>{children}</Button>
      <input ref={ref} type="file" accept={accept} multiple={multiple} hidden onChange={(e) => { const files = Array.from(e.target.files || []); e.target.value = ""; if (files.length) onFiles(files); }} />
    </>
  );
}
