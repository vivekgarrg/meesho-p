import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  Alert, Badge, Button, Card, Columns, Count, EmptyState, Field, FieldGrid, IconButton, Input, List, ListRow, Loading, Modal, PageHeader,
  SearchInput, SectionTitle, Select, Stack, Stat, StatGrid, Tabs, Textarea, Toolbar, confirm, dayLabel, toast,
} from "../../ui";
import "./employees.css";
import { API } from "../../lib/apiBase";
import { useAuth } from "../../contexts/AuthContext";

const todayStr = () => new Date().toISOString().slice(0, 10);

const fmt2 = (n) =>
  n === null || n === undefined || n === ""
    ? "₹0.00"
    : `₹${Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Salary figures read better without paise — the rupee is the unit people
// actually think in when they say "he's on thirty thousand".
const fmt0 = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;

/** 'YYYY-MM' for the month n months before the current one. */
function shiftMonth(ym, n) {
  const [y, m] = ym.split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
}
const thisMonth = () => new Date().toISOString().slice(0, 7);
/** Salary runs in arrears, so the month you land on is the one just finished. */
const lastMonth = () => shiftMonth(thisMonth(), -1);

function monthLabel(ym) {
  const [y, m] = ym.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleString("en-IN", { month: "long", year: "numeric" });
}
/** The last N months, newest first, as 'YYYY-MM'. */
function recentMonths(n) {
  const cur = thisMonth();
  return Array.from({ length: n }, (_, i) => shiftMonth(cur, -i));
}

const STATUS_OPTIONS = [
  { value: "active", label: "Active" },
  { value: "inactive", label: "Inactive" },
];
const SALARY_TYPE_OPTIONS = [
  { value: "fixed_monthly", label: "Fixed monthly" },
  { value: "piecework", label: "Piecework" },
  { value: "daily_wage", label: "Daily wage" },
  { value: "other", label: "Other" },
];
const PAYMENT_TYPE_OPTIONS = [
  { value: "salary", label: "Salary" },
  { value: "advance", label: "Advance" },
  { value: "bonus", label: "Bonus" },
  { value: "reimbursement", label: "Reimbursement" },
  { value: "spent", label: "Spent (owner draw)" },
  { value: "other", label: "Other" },
];
const METHOD_OPTIONS = [
  { value: "cash", label: "Cash" },
  { value: "upi", label: "UPI" },
  { value: "bank_transfer", label: "Bank transfer" },
  { value: "cheque", label: "Cheque" },
  { value: "other", label: "Other" },
];
// Values match Python's date.weekday(), which is what the server compares against.
const WEEKDAY_OPTIONS = [
  { value: 0, label: "Monday" }, { value: 1, label: "Tuesday" }, { value: 2, label: "Wednesday" },
  { value: 3, label: "Thursday" }, { value: 4, label: "Friday" }, { value: 5, label: "Saturday" },
  { value: 6, label: "Sunday" },
];
const weekdayLabel = (v) =>
  v === null || v === undefined || v === "" ? "—" : (WEEKDAY_OPTIONS.find((w) => w.value === Number(v))?.label ?? "—");

// Attendance statuses. `short` is what fits in a calendar cell.
const ATTENDANCE_STATUSES = [
  { value: "present",      label: "Present",      short: "P",  tone: "good" },
  { value: "half_day",     label: "Half day",     short: "½",  tone: "warn" },
  { value: "paid_leave",   label: "Paid leave",   short: "PL", tone: "info" },
  { value: "unpaid_leave", label: "Unpaid leave", short: "UL", tone: "bad" },
  { value: "absent",       label: "Absent",       short: "A",  tone: "bad" },
];
const statusMeta = (v) => ATTENDANCE_STATUSES.find((s) => s.value === v);

// Mirrors EmployeeAttendance.EXTRA_PAY_REASON_CHOICES on the server.
const EXTRA_PAY_REASONS = [
  { value: "sunday",   label: "Sunday / weekly-off working" },
  { value: "holiday",  label: "Holiday working" },
  { value: "overtime", label: "Overtime" },
  { value: "other",    label: "Other" },
];

/** "2 Sundays, 1 overtime" — the short form of a payslip's extra_pay_breakdown. */
function extraPaySummary(breakdown) {
  if (!breakdown?.length) return "";
  const short = { sunday: "Sunday", holiday: "holiday", overtime: "overtime", other: "other", "": "unspecified" };
  return breakdown.map((b) => {
    const word = short[b.reason] ?? b.reason;
    return `${b.days} ${word}${b.reason === "sunday" && b.days !== 1 ? "s" : ""}`;
  }).join(", ");
}

// ── Shared field schemas (declarative, same shape used across BusinessProfile) ──
const ADDRESS_FIELDS = [
  { key: "address_line1", label: "Address line 1" },
  { key: "address_line2", label: "Address line 2" },
  { key: "city", label: "City" },
  { key: "state", label: "State" },
  { key: "pincode", label: "Pincode" },
];
const BANK_FIELDS = [
  { key: "account_holder_name", label: "Account holder name" },
  { key: "bank_name", label: "Bank name" },
  { key: "account_number", label: "Account number" },
  { key: "ifsc_code", label: "IFSC code" },
  { key: "upi_id", label: "UPI ID" },
];

const emptyEmployee = () => ({
  full_name: "", phone: "", email: "", designation: "", department: "",
  date_of_joining: "", date_of_leaving: "", status: "active", salary_type: "fixed_monthly",
  monthly_salary: "", weekly_off_day: "", paid_leave_per_month: "0",
  address_line1: "", address_line2: "", city: "", state: "", pincode: "",
  account_holder_name: "", bank_name: "", account_number: "", ifsc_code: "", upi_id: "",
  emergency_contact_name: "", emergency_contact_phone: "", notes: "",
});
const emptyOwner = () => ({
  name: "", phone: "", email: "", pan: "",
  address_line1: "", address_line2: "", city: "", state: "", pincode: "",
  account_holder_name: "", bank_name: "", account_number: "", ifsc_code: "", upi_id: "",
  ownership_percent: "", notes: "",
});
const emptyPayment = () => ({
  amount: "", paid_on: todayStr(), payment_type: "salary",
  salary_month: lastMonth(), method: "cash", reference: "", note: "",
});

const options = (list) => list.map((o) => <option key={o.value} value={o.value}>{o.label}</option>);
const listDate = (iso) => (iso ? dayLabel(iso) : "—");

/** Inputs for a list of { key, label, type }. */
function Fields({ fields, values, onChange }) {
  return (
    <FieldGrid min={200}>
      {fields.map(({ key, label, type, required, options: list, placeholder, ...input }) => (
        <Field key={key} label={label} required={required} style={type === "textarea" ? { gridColumn: "1 / -1" } : undefined}>
          {type === "textarea" ? <Textarea value={values[key] ?? ""} onChange={(e) => onChange(key, e.target.value)} />
            : list ? <Select value={values[key] ?? ""} onChange={(e) => onChange(key, e.target.value)}>{placeholder !== undefined && <option value="">{placeholder}</option>}{options(list)}</Select>
              : <Input type={type || "text"} placeholder={placeholder} value={values[key] ?? ""} onChange={(e) => onChange(key, e.target.value)} {...input} />}
        </Field>
      ))}
    </FieldGrid>
  );
}

const FormSection = ({ title, hint, children }) => <section className="ui-formsection"><SectionTitle small desc={hint}>{title}</SectionTitle>{children}</section>;

const MonthPicker = ({ value, onChange, months = 12, ...rest }) => (
  <Select aria-label="Month" value={value} onChange={(e) => onChange(e.target.value)} style={{ width: 180 }} {...rest}>
    {recentMonths(months).map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
  </Select>
);

/** Every dialog here ends the same way: cancel, save, and the reason it couldn't. */
const FormModal = ({ title, size, onClose, onSave, saving, err, extra, children }) => (
  <Modal open onClose={onClose} title={title} size={size} busy={saving}
    footer={<>{extra}<Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={onSave} loading={saving}>Save</Button></>}>
    <Stack gap={20}>{children}{err && <Alert tone="bad">{err}</Alert>}</Stack>
  </Modal>
);

// ── Employee add/edit dialog ──
function EmployeeFormDialog({ open, initial, onClose, onSaved }) {
  const [form, setForm] = useState(emptyEmployee());
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (open) {
      const base = initial ? { ...emptyEmployee(), ...initial } : emptyEmployee();
      // The server sends null for "no weekly off"; a select needs "".
      setForm({ ...base, weekly_off_day: base.weekly_off_day ?? "" });
      setErr("");
    }
  }, [open, initial]);

  const setField = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const save = async () => {
    if (!(form.full_name || "").trim()) return setErr("Name is required.");
    setSaving(true); setErr("");
    try {
      const isEdit = !!(initial && initial.id);
      const url = isEdit ? `${API}/employees/${initial.id}/` : `${API}/employees/`;
      const res = await fetch(url, {
        method: isEdit ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Save failed");
      onSaved();
      onClose();
    } catch (e) {
      setErr(e.message || "Could not save the employee.");
    } finally { setSaving(false); }
  };

  if (!open) return null;
  return (
    <FormModal title={initial && initial.id ? "Edit employee" : "Add employee"} size="lg" onClose={onClose} onSave={save} saving={saving} err={err}>
      <FormSection title="Identity">
        <Fields values={form} onChange={setField} fields={[{ key: "full_name", label: "Full name", required: true }, { key: "phone", label: "Phone" }, { key: "email", label: "Email" }]} />
      </FormSection>
      <FormSection title="Employment">
        <Fields values={form} onChange={setField} fields={[
          { key: "designation", label: "Designation" }, { key: "department", label: "Department" },
          { key: "status", label: "Status", options: STATUS_OPTIONS }, { key: "salary_type", label: "Salary type", options: SALARY_TYPE_OPTIONS },
          { key: "date_of_joining", label: "Date of joining", type: "date" }, { key: "date_of_leaving", label: "Date of leaving", type: "date" },
        ]} />
      </FormSection>
      <FormSection title="Payroll terms" hint="The day rate is the monthly salary divided by the days in that month, so a clean month pays exactly the figure below. Weekly offs and holidays are paid days.">
        <Fields values={form} onChange={setField} fields={[
          { key: "monthly_salary", label: "Monthly salary (₹)", type: "number", min: 0, placeholder: "0" },
          { key: "weekly_off_day", label: "Weekly off", options: WEEKDAY_OPTIONS, placeholder: "No fixed weekly off" },
          { key: "paid_leave_per_month", label: "Paid leave a month (days)", type: "number", min: 0, step: 0.5 },
        ]} />
      </FormSection>
      <FormSection title="Address"><Fields fields={ADDRESS_FIELDS} values={form} onChange={setField} /></FormSection>
      <FormSection title="Bank details"><Fields fields={BANK_FIELDS} values={form} onChange={setField} /></FormSection>
      <FormSection title="Emergency contact">
        <Fields values={form} onChange={setField} fields={[{ key: "emergency_contact_name", label: "Name" }, { key: "emergency_contact_phone", label: "Phone" }]} />
      </FormSection>
      <Fields fields={[{ key: "notes", label: "Notes", type: "textarea" }]} values={form} onChange={setField} />
    </FormModal>
  );
}

// ── Owner add/edit dialog ──
function OwnerFormDialog({ open, initial, onClose, onSaved }) {
  const [form, setForm] = useState(emptyOwner());
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (open) { setForm(initial ? { ...emptyOwner(), ...initial } : emptyOwner()); setErr(""); }
  }, [open, initial]);

  const setField = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const save = async () => {
    if (!(form.name || "").trim()) return setErr("Name is required.");
    setSaving(true); setErr("");
    try {
      const isEdit = !!(initial && initial.id);
      const url = isEdit ? `${API}/owners/${initial.id}/` : `${API}/owners/`;
      const res = await fetch(url, {
        method: isEdit ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Save failed");
      onSaved();
      onClose();
    } catch (e) {
      setErr(e.message || "Could not save the owner.");
    } finally { setSaving(false); }
  };

  if (!open) return null;
  return (
    <FormModal title={initial && initial.id ? "Edit owner" : "Add owner"} size="md" onClose={onClose} onSave={save} saving={saving} err={err}>
      <FormSection title="Identity">
        <Fields values={form} onChange={setField} fields={[
          { key: "name", label: "Name", required: true }, { key: "phone", label: "Phone" }, { key: "email", label: "Email" }, { key: "pan", label: "PAN" },
          { key: "ownership_percent", label: "Ownership %", type: "number" },
        ]} />
      </FormSection>
      <FormSection title="Address"><Fields fields={ADDRESS_FIELDS} values={form} onChange={setField} /></FormSection>
      <FormSection title="Bank details"><Fields fields={BANK_FIELDS} values={form} onChange={setField} /></FormSection>
      <Fields fields={[{ key: "notes", label: "Notes", type: "textarea" }]} values={form} onChange={setField} />
    </FormModal>
  );
}

// ── Holiday dialog: business-wide by default, or scoped to one person ──
function HolidayFormDialog({ open, employees, onClose, onSaved }) {
  const [form, setForm] = useState({ date: todayStr(), name: "", employee_id: "" });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => { if (open) { setForm({ date: todayStr(), name: "", employee_id: "" }); setErr(""); } }, [open]);

  const save = async () => {
    if (!form.name.trim()) return setErr("Give the holiday a name.");
    setSaving(true); setErr("");
    try {
      const res = await fetch(`${API}/employees/holidays/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, employee_id: form.employee_id || null }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Could not save the holiday.");
      onSaved(); onClose();
    } catch (e) { setErr(e.message); } finally { setSaving(false); }
  };

  if (!open) return null;
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <FormModal title="Add holiday" size="sm" onClose={onClose} onSave={save} saving={saving} err={err}>
      <Field label="Date" required><Input type="date" value={form.date} onChange={set("date")} /></Field>
      <Field label="Name" required><Input value={form.name} placeholder="e.g. Diwali, or shop closed" onChange={set("name")} /></Field>
      <Field label="Applies to" hint="Pick one person to give them a holiday the rest of the team doesn't get.">
        <Select value={form.employee_id} onChange={set("employee_id")}><option value="">Everyone</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.full_name}</option>)}</Select>
      </Field>
    </FormModal>
  );
}

// ── Day editor: the one place attendance and extra pay get typed in ──
function DayEditorDialog({ open, employee, date, existing, onClose, onSaved }) {
  const [form, setForm] = useState({ status: "present", overtime_hours: "", extra_pay: "", extra_pay_reason: "", note: "" });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  // Monday = 0, matching weekly_off_day. Extra pay on a Sunday or on this
  // person's own weekly off is almost always "worked their day off".
  const weekday = date ? (new Date(`${date}T00:00:00`).getDay() + 6) % 7 : null;
  const isSunday = weekday === 6;
  const isOwnWeekOff = employee?.weekly_off_day !== null && employee?.weekly_off_day !== undefined
    && weekday === Number(employee.weekly_off_day);
  const suggestedReason = isSunday || isOwnWeekOff ? "sunday" : "overtime";

  useEffect(() => {
    if (!open) return;
    setForm({
      status: existing?.status || "present",
      overtime_hours: existing?.overtime_hours ?? "",
      extra_pay: existing?.extra_pay ?? "",
      extra_pay_reason: existing?.extra_pay_reason || suggestedReason,
      note: existing?.note || "",
    });
    setErr("");
  }, [open, existing]); // eslint-disable-line

  const hasExtraPay = Number(form.extra_pay) > 0;

  const save = async () => {
    if (Number(form.extra_pay) < 0) { setErr("Extra pay can't be negative."); return; }
    if (hasExtraPay && !form.extra_pay_reason) { setErr("Pick what the extra pay is for."); return; }
    setSaving(true); setErr("");
    try {
      const res = await fetch(`${API}/employees/attendance/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          employee_id: employee.id, date,
          status: form.status,
          overtime_hours: form.overtime_hours || 0,
          extra_pay: form.extra_pay || 0,
          extra_pay_reason: hasExtraPay ? form.extra_pay_reason : "",
          note: form.note,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Could not save.");
      onSaved(); onClose();
    } catch (e) { setErr(e.message); } finally { setSaving(false); }
  };

  const clear = async () => {
    if (!existing) return onClose();
    setSaving(true);
    try {
      await fetch(`${API}/employees/attendance/${existing.id}/`, { method: "DELETE" });
      onSaved(); onClose();
    } finally { setSaving(false); }
  };

  if (!open) return null;

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <FormModal title={`${employee?.full_name}, ${dayLabel(date)}`} size="sm" onClose={onClose} onSave={save} saving={saving} err={err}
      extra={existing && <Button variant="quiet" onClick={clear} disabled={saving} style={{ marginRight: "auto" }}>Clear day</Button>}>
      <Field label="Attendance"><Select value={form.status} onChange={set("status")}>{options(ATTENDANCE_STATUSES)}</Select></Field>
      <FieldGrid min={140}>
        <Field label="Extra hours worked"><Input type="number" min="0" step="0.5" value={form.overtime_hours} onChange={set("overtime_hours")} placeholder="0" /></Field>
        <Field label="Extra pay (₹)"><Input type="number" min="0" value={form.extra_pay} onChange={set("extra_pay")} placeholder="0" /></Field>
      </FieldGrid>
      {(isSunday || isOwnWeekOff) && (
        <Alert tone="warn">{isOwnWeekOff ? `This is ${employee?.full_name}'s weekly off` : "This is a Sunday"}. If they came in, enter the agreed amount as extra pay.</Alert>
      )}
      <Field label="Extra pay is for" required={hasExtraPay} hint="Extra pay is mainly for working on a Sunday or the person's weekly off. It is paid on top of the month's salary, shows on the payslip by reason, and counts as salary cost when salaries are deducted from profit.">
        <Select value={form.extra_pay_reason} disabled={!hasExtraPay} onChange={set("extra_pay_reason")}>{options(EXTRA_PAY_REASONS)}</Select>
      </Field>
      <Field label="Note" optional><Input value={form.note} onChange={set("note")} /></Field>
    </FormModal>
  );
}

/** A month grid. Weekly offs and holidays render as non-working; the rest
 *  default to worked, matching how the server reads an empty register. */
function AttendanceCalendar({ month, employee, attendance, holidays, canEdit, onPickDay }) {
  const [y, m] = month.split("-").map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const attByDate = useMemo(() => Object.fromEntries(attendance.map((a) => [a.date, a])), [attendance]);
  const holByDate = useMemo(() => Object.fromEntries(holidays.map((h) => [h.date, h])), [holidays]);

  // Monday-first, matching the weekly-off values.
  const firstCol = (new Date(y, m - 1, 1).getDay() + 6) % 7;
  const cells = [...Array(firstCol).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => i + 1)];

  return (
    <div>
      <div className="att-grid att-grid--head" aria-hidden>{["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <span key={d}>{d}</span>)}</div>
      <div className="att-grid">
        {cells.map((day, i) => {
          if (day === null) return <span key={`pad-${i}`} />;
          const iso = `${month}-${String(day).padStart(2, "0")}`;
          const holiday = holByDate[iso];
          const isWeekOff = employee?.weekly_off_day !== null && employee?.weekly_off_day !== undefined
            && ((new Date(y, m - 1, day).getDay() + 6) % 7) === Number(employee.weekly_off_day);
          const att = attByDate[iso];
          const meta = att && att.status !== "present" ? statusMeta(att.status) : null;
          const [tone, mark, word] = holiday ? ["brand", "H", holiday.name] : isWeekOff ? ["off", "off", "Weekly off"] : meta ? [meta.tone, meta.short, meta.label] : ["", "", ""];
          const hasExtra = att && Number(att.extra_pay) > 0;
          const about = [word, hasExtra ? `+${fmt0(att.extra_pay)} ${EXTRA_PAY_REASONS.find((r) => r.value === att.extra_pay_reason)?.label || "extra pay"}` : "", att?.note || ""].filter(Boolean).join(", ");
          const Cell = canEdit ? "button" : "div";
          return (
            <Cell key={iso} className={`att-day${tone ? ` att-day--${tone}` : ""}`} title={about || undefined}
              {...(canEdit && { type: "button", onClick: () => onPickDay(iso, att), "aria-label": [dayLabel(iso), about].filter(Boolean).join(", ") })}>
              <b>{day}</b>{mark && <span>{mark}</span>}{hasExtra && <em>+{fmt0(att.extra_pay)}</em>}
            </Cell>
          );
        })}
      </div>
      <div className="att-key">
        {[{ short: "H", label: "Holiday", tone: "brand" }, { short: "off", label: "Weekly off", tone: "off" }, ...ATTENDANCE_STATUSES.filter((x) => x.value !== "present")].map((x) => (
          <span key={x.label}><b className={`att-day--${x.tone}`}>{x.short}</b>{x.label}</span>
        ))}
        <span>Unmarked days count as worked.</span>
      </div>
    </div>
  );
}

/** One line of the payslip: what, how much, and how that was worked out. */
const PayLine = ({ label, note, value, tone, total }) => (
  <div className={total ? "is-total" : undefined}><dt>{label}{note && <small>{note}</small>}</dt><dd className={tone ? `ui-${tone}` : undefined}>{value}</dd></div>
);

/** The payslip breakdown — how the month's number was arrived at. */
function PayslipBreakdown({ slip }) {
  if (!slip) return null;
  if (!slip.employed) return <EmptyState compact icon="calendar" title={`Not employed in ${monthLabel(slip.month)}`} />;
  const warnIf = (v, tone) => (Number(v) > 0 ? tone : undefined);
  const extra = [extraPaySummary(slip.extra_pay_breakdown), Number(slip.overtime_hours) > 0 ? `${slip.overtime_hours} extra hours` : ""].filter(Boolean).join(", ");
  return (
    <div className="ui-halves">
      <section>
        <SectionTitle small>Days</SectionTitle>
        <dl className="ui-lines">
          <PayLine label="Days in month" value={slip.days_in_month} />
          <PayLine label="Days employed" value={slip.eligible_days} note={slip.eligible_days !== slip.days_in_month ? "part of the month" : ""} />
          <PayLine label="Worked" value={slip.present_days} />
          <PayLine label="Weekly offs" value={slip.week_off_days} note="paid" />
          <PayLine label="Holidays" value={slip.holiday_days} note="paid" />
          <PayLine label="Paid leave" value={slip.paid_leave_days} note={Number(slip.paid_leave_honoured) < Number(slip.paid_leave_days) ? `${slip.paid_leave_honoured} within the allowance` : ""} />
          <PayLine label="Half days" value={slip.half_days} tone={warnIf(slip.half_days, "warn")} />
          <PayLine label="Unpaid leave" value={slip.unpaid_leave_days} tone={warnIf(slip.unpaid_leave_days, "bad")} />
          <PayLine label="Absent" value={slip.absent_days} tone={warnIf(slip.absent_days, "bad")} />
          <PayLine label="Loss of pay" value={`${slip.lop_days} days`} tone={warnIf(slip.lop_days, "bad")} total />
          <PayLine label="Payable days" value={slip.payable_days} total />
        </dl>
      </section>
      <section>
        <SectionTitle small>Money</SectionTitle>
        <dl className="ui-lines">
          <PayLine label="Monthly salary" value={fmt2(slip.monthly_salary)} />
          <PayLine label="Day rate" value={fmt2(slip.day_rate)} note={`salary ÷ ${slip.days_in_month} days`} />
          <PayLine label="Earned salary" value={fmt2(slip.earned_salary)} note={`${slip.payable_days} × day rate`} total />
          <PayLine label="Extra pay" value={`+${fmt2(slip.extra_pay)}`} note={extra || "Sunday or weekly-off working, overtime"} tone={warnIf(slip.extra_pay, "good")} />
          {(slip.extra_pay_breakdown || []).map((b) => <PayLine key={b.reason || "unspecified"} label={b.label} value={`+${fmt2(b.amount)}`} note={`part of extra pay, ${b.days} ${b.days === 1 ? "day" : "days"}`} />)}
          <PayLine label="Net payable" value={fmt2(slip.net_payable)} total />
          <PayLine label="Already settled" value={`−${fmt2(slip.settled)}`} note={Number(slip.advances) > 0 ? `including ${fmt2(slip.advances)} advance` : ""} />
          <PayLine label="Still due" value={fmt2(slip.due)} tone={Number(slip.due) > 0 ? "bad" : "good"} total />
          {Number(slip.bonus) > 0 && <PayLine label="Bonus paid separately" value={fmt2(slip.bonus)} note="not part of salary" />}
        </dl>
      </section>
    </div>
  );
}

// ── Employee detail: payslip + attendance + payment ledger ──
function EmployeeDetailDialog({ open, employee, canEdit, startSpent, onClose, onChanged }) {
  const [tab, setTab] = useState("payslip");
  const [month, setMonth] = useState(lastMonth());
  const [slip, setSlip] = useState(null);
  const [payments, setPayments] = useState([]);
  const [loading, setLoading] = useState(false);
  const [form, setForm] = useState(emptyPayment());
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const [dayEdit, setDayEdit] = useState(null);

  const load = useCallback(async () => {
    if (!employee) return;
    setLoading(true);
    try {
      const [slipR, payR] = await Promise.all([
        fetch(`${API}/employees/${employee.id}/payroll/?month=${month}`).then((r) => (r.ok ? r.json() : null)),
        fetch(`${API}/employees/${employee.id}/payments/`).then((r) => r.json()),
      ]);
      setSlip(slipR);
      setPayments(payR.results || []);
    } finally { setLoading(false); }
  }, [employee, month]);

  useEffect(() => { if (open) { load(); setErr(""); } }, [open, load]);
  // "Record spent" from the list opens straight on Payments with the type preset.
  useEffect(() => {
    if (open) {
      setTab(startSpent ? "payments" : "payslip");
      setMonth(lastMonth());
      setForm(startSpent ? { ...emptyPayment(), payment_type: "spent" } : emptyPayment());
    }
  }, [open, employee, startSpent]);

  const recordPayment = async (override) => {
    const body = { ...form, ...(override || {}) };
    const amount = Number(body.amount);
    if (!amount || amount <= 0) return setErr("Enter a valid amount.");
    if (!body.paid_on) return setErr("Date is required.");
    setSaving(true); setErr("");
    try {
      const res = await fetch(`${API}/employees/${employee.id}/payments/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || "Could not record payment.");
      setForm(emptyPayment());
      await load();
      onChanged();
    } catch (e) {
      setErr(e.message);
    } finally { setSaving(false); }
  };

  const deletePayment = async (id) => {
    if (!(await confirm({ title: "Delete this payment?", action: "Delete", danger: true }))) return;
    await fetch(`${API}/employees/payments/${id}/`, { method: "DELETE" });
    load();
    onChanged();
  };

  if (!employee) return null;
  const totalPaid = payments.reduce((s, p) => s + Number(p.amount || 0), 0);
  const due = Number(slip?.due || 0);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const settles = form.payment_type === "salary" || form.payment_type === "advance";   // the rest are money on top of a month

  return (
    <Modal open={open} onClose={onClose} size="lg" title={employee.full_name}
      desc={[employee.designation, employee.department, `${fmt0(employee.monthly_salary)} a month`,
        employee.weekly_off_day !== null && employee.weekly_off_day !== undefined && `off on ${weekdayLabel(employee.weekly_off_day)}`].filter(Boolean).join(", ")}
      footer={<Button onClick={onClose}>Close</Button>}>
      <Stack gap={16}>
        <Tabs value={tab} onChange={setTab} tabs={[
          { key: "payslip", label: "Payslip", icon: "receipt" }, { key: "attendance", label: "Attendance", icon: "calendar" }, { key: "payments", label: "Payments", icon: "payments" },
        ]} />
        {tab !== "payments" && (
          <>
            <Toolbar right={canEdit && due > 0 && (
              <Button variant="primary" loading={saving} onClick={() => recordPayment({ amount: slip.due, salary_month: month, payment_type: "salary", paid_on: todayStr() })}>
                Pay {fmt2(slip.due)} for {monthLabel(month)}
              </Button>
            )}>
              <MonthPicker value={month} onChange={setMonth} />
            </Toolbar>
            {slip?.employed && (
              <StatGrid>
                <Stat label="Net payable" value={fmt2(slip.net_payable)} />
                <Stat label="Still due" value={fmt2(slip.due)} tone={due > 0 ? "bad" : "good"} />
              </StatGrid>
            )}
            {err && <Alert tone="bad">{err}</Alert>}
          </>
        )}
        {loading ? <Loading /> : tab === "payslip" ? <PayslipBreakdown slip={slip} /> : tab === "attendance" ? (
          <AttendanceCalendar month={month} employee={employee} attendance={slip?.attendance || []} holidays={slip?.holidays || []} canEdit={canEdit}
            onPickDay={(iso, att) => setDayEdit({ date: iso, existing: att })} />
        ) : (
          <>
            {canEdit && (
              <Card title="Record a payment" desc={'Salary is paid in arrears: money paid on the 1st settles the month before, which is what "For month" starts at.'}>
                <form onSubmit={(e) => { e.preventDefault(); recordPayment(); }}>
                  <Stack gap={14}>
                    <FieldGrid min={150}>
                      <Field label="Amount (₹)" required><Input type="number" value={form.amount} onChange={set("amount")} /></Field>
                      <Field label="Paid on" required><Input type="date" value={form.paid_on} onChange={set("paid_on")} /></Field>
                      <Field label="Type"><Select value={form.payment_type} onChange={set("payment_type")}>{options(PAYMENT_TYPE_OPTIONS)}</Select></Field>
                      {settles && <Field label="For month"><MonthPicker value={form.salary_month} onChange={(v) => setForm((f) => ({ ...f, salary_month: v }))} style={undefined} /></Field>}
                      <Field label="Method"><Select value={form.method} onChange={set("method")}>{options(METHOD_OPTIONS)}</Select></Field>
                      <Field label="Reference" optional><Input value={form.reference} onChange={set("reference")} placeholder="UTR or cheque no." /></Field>
                    </FieldGrid>
                    {form.payment_type === "spent" && <Alert tone="info">Money the owner took out of the business. It isn't salary, and lowers profit only when "Deduct owner spent" is on in Business profile.</Alert>}
                    {err && <Alert tone="bad">{err}</Alert>}
                    <div><Button type="submit" variant="primary" icon="add" loading={saving}>Add payment</Button></div>
                  </Stack>
                </form>
              </Card>
            )}
            <Card pad={false} title="Payment history" desc={payments.length ? `${fmt2(totalPaid)} in all` : undefined}>
              <Columns dense rows={payments} rowKey={(p) => p.id} empty="No payments recorded yet." minWidth={620} cols={[
                { label: "Paid on", nowrap: true, render: (p) => listDate(p.paid_on) },
                { label: "For month", nowrap: true, render: (p) => (p.salary_month ? monthLabel(p.salary_month) : "—") },
                { label: "Type", render: (p) => PAYMENT_TYPE_OPTIONS.find((o) => o.value === p.payment_type)?.label || p.payment_type },
                { label: "Method", render: (p) => METHOD_OPTIONS.find((o) => o.value === p.method)?.label || p.method },
                { label: "Reference", muted: true, render: (p) => p.reference || "—" },
                { label: "Amount", num: true, strong: true, render: (p) => fmt2(p.amount) },
                ...(canEdit ? [{ label: "", num: true, width: 48, render: (p) => <IconButton icon="trash" label="Delete this payment" size="sm" onClick={() => deletePayment(p.id)} /> }] : []),
              ]} />
            </Card>
          </>
        )}
      </Stack>
      <DayEditorDialog open={!!dayEdit} employee={employee} date={dayEdit?.date} existing={dayEdit?.existing} onClose={() => setDayEdit(null)} onSaved={() => { load(); onChanged(); }} />
    </Modal>
  );
}

// ── Main tab ──
export function EmployeesTab() {
  const { user } = useAuth();
  const canEdit = user?.role === "super_admin";

  const [employees, setEmployees] = useState([]);
  const [owners, setOwners] = useState([]);
  const [summary, setSummary] = useState(null);
  const [register, setRegister] = useState(null);
  const [holidays, setHolidays] = useState([]);
  const [salaryDue, setSalaryDue] = useState(null);
  const [payrollMonth, setPayrollMonth] = useState(lastMonth());
  const [loading, setLoading] = useState(true);
  const [payingId, setPayingId] = useState(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");

  const [empDialogOpen, setEmpDialogOpen] = useState(false);
  const [editingEmp, setEditingEmp] = useState(null);
  const [detailEmp, setDetailEmp] = useState(null);
  const [detailSpent, setDetailSpent] = useState(false);
  const [holidayDialogOpen, setHolidayDialogOpen] = useState(false);

  const [ownerDialogOpen, setOwnerDialogOpen] = useState(false);
  const [editingOwner, setEditingOwner] = useState(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (search) qs.set("search", search);
      if (statusFilter) qs.set("status", statusFilter);
      const [empR, ownerR, sumR, dueR] = await Promise.all([
        fetch(`${API}/employees/?${qs}`).then((r) => r.json()),
        fetch(`${API}/owners/`).then((r) => r.json()),
        fetch(`${API}/employees/summary/`).then((r) => r.json()),
        fetch(`${API}/employees/salary-due/`).then((r) => (r.ok ? r.json() : null)),
      ]);
      setEmployees(empR.results || []);
      setOwners(ownerR.results || []);
      setSummary(sumR);
      setSalaryDue(dueR);
    } finally { setLoading(false); }
  }, [search, statusFilter]);

  // The payroll run and holiday list follow the month picker, not the search
  // box, so they reload on their own rather than with the directory.
  const loadPayroll = useCallback(async () => {
    const [regR, holR] = await Promise.all([
      fetch(`${API}/employees/payroll/?month=${payrollMonth}`).then((r) => (r.ok ? r.json() : null)),
      fetch(`${API}/employees/holidays/?month=${payrollMonth}`).then((r) => (r.ok ? r.json() : null)),
    ]);
    setRegister(regR);
    setHolidays(holR?.results || []);
  }, [payrollMonth]);

  useEffect(() => { loadAll(); }, [loadAll]);
  useEffect(() => { loadPayroll(); }, [loadPayroll]);

  const refreshEverything = useCallback(() => { loadAll(); loadPayroll(); }, [loadAll, loadPayroll]);

  const payRow = async (row) => {
    setPayingId(row.employee_id);
    try {
      const res = await fetch(`${API}/employees/${row.employee_id}/payments/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: row.due, paid_on: todayStr(), payment_type: "salary",
          salary_month: payrollMonth, method: "cash",
        }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => null);
        toast(d?.error || "Could not record the payment.", "bad");
        return;
      }
      refreshEverything();
    } finally { setPayingId(null); }
  };

  const deleteEmployee = async (emp) => {
    if (!(await confirm({ title: `Delete ${emp.full_name}?`, action: "Delete", danger: true }))) return;
    const res = await fetch(`${API}/employees/${emp.id}/`, { method: "DELETE" });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      toast(data?.error || "Could not delete employee.", "bad");
      return;
    }
    refreshEverything();
  };

  const deleteOwner = async (owner) => {
    if (!(await confirm({ title: `Delete ${owner.name}?`, action: "Delete", danger: true }))) return;
    await fetch(`${API}/owners/${owner.id}/`, { method: "DELETE" });
    loadAll();
  };

  const deleteHoliday = async (h) => {
    if (!(await confirm({ title: `Remove "${h.name}" on ${dayLabel(h.date)}?`, action: "Remove", danger: true }))) return;
    await fetch(`${API}/employees/holidays/${h.id}/`, { method: "DELETE" });
    refreshEverything();
  };

  const monthlyWageBill = employees
    .filter((e) => e.status === "active")
    .reduce((s, e) => s + Number(e.monthly_salary || 0), 0);
  const totalDue = Number(salaryDue?.total_due || 0);

  const openEmployee = (emp, spent = false) => { setDetailSpent(spent); setDetailEmp(emp); };
  const totals = register?.totals;

  return (
    <Stack>
      <PageHeader title="Employees & payroll" desc="Who works here, their attendance, and what each month's salary comes to."
        actions={canEdit && <Button variant="primary" icon="add" onClick={() => { setEditingEmp(null); setEmpDialogOpen(true); }}>Add employee</Button>} />
      {summary && (
        <StatGrid>
          <Stat label="Active employees" value={summary.active_employees} />
          <Stat label="Monthly wage bill" value={fmt0(monthlyWageBill)} sub="Active employees, full month" />
          <Stat label="Salary due" value={fmt2(totalDue)} tone={totalDue > 0 ? "bad" : undefined}
            sub={totalDue > 0 ? `${salaryDue.employee_count} ${salaryDue.employee_count === 1 ? "person" : "people"}, from ${monthLabel(salaryDue.oldest_month)}` : "Every closed month is settled"} />
          <Stat label="Paid this month" value={fmt2(summary.total_paid_this_month)} sub={`${fmt2(summary.total_paid_all_time)} all time`} />
          <Stat label="Owner spent this month" value={fmt2(summary.spent_this_month)} sub={`${fmt2(summary.spent_all_time)} all time`} />
        </StatGrid>
      )}

      {loading && !summary ? <Card><Loading /></Card> : (
        <>
          <Card pad={false} title="Payroll run" actions={<MonthPicker value={payrollMonth} onChange={setPayrollMonth} />}
            desc={register?.is_closed ? `${monthLabel(payrollMonth)} has ended. This is what's owed for it.` : `${monthLabel(payrollMonth)} is still running. These figures become payable on the 1st.`}>
            <Columns rows={register?.results || []} rowKey={(r) => r.employee_id} minWidth={960} empty={`Nobody was on the payroll in ${monthLabel(payrollMonth)}.`}
              onRow={(r) => { const emp = employees.find((e) => e.id === r.employee_id); if (emp) openEmployee(emp); }} cols={[
                { label: "Name", render: (r) => <><strong>{r.employee_name}</strong>{r.designation && <div className="ui-small ui-muted">{r.designation}</div>}</>, foot: "Total" },
                { label: "Salary", num: true, render: (r) => fmt0(r.monthly_salary) },
                { label: "Payable days", num: true, render: (r) => <>{r.payable_days}<span className="ui-muted"> of {r.eligible_days}</span></> },
                { label: "Loss of pay", num: true, tone: (r) => (Number(r.lop_days) > 0 ? "bad" : undefined), render: (r) => r.lop_days },
                { label: "Earned", num: true, render: (r) => fmt0(r.earned_salary), foot: totals && fmt0(totals.earned_salary) },
                { label: "Extra pay", num: true, foot: totals && (Number(totals.extra_pay) > 0 ? `+${fmt0(totals.extra_pay)}` : "—"),
                  render: (r) => (Number(r.extra_pay) > 0 ? <><span className="ui-good">+{fmt0(r.extra_pay)}</span>{r.extra_pay_breakdown?.length > 0 && <div className="ui-small ui-muted">{extraPaySummary(r.extra_pay_breakdown)}</div>}</> : "—") },
                { label: "Net payable", num: true, strong: true, render: (r) => fmt0(r.net_payable), foot: totals && fmt0(totals.net_payable) },
                { label: "Settled", num: true, muted: true, render: (r) => fmt0(r.settled), foot: totals && fmt0(totals.settled) },
                { label: "Due", num: true, strong: true, tone: (r) => (Number(r.due) > 0 ? "bad" : "good"), render: (r) => fmt0(r.due), foot: totals && fmt0(totals.due) },
                { label: "", num: true, render: (r) => canEdit && Number(r.due) > 0 && (
                  <Button variant="soft" size="sm" loading={payingId === r.employee_id} onClick={(e) => { e.stopPropagation(); payRow(r); }}>Pay</Button>
                ) },
              ]} />
            <div className="ui-foot">
              <span>Extra pay is for a Sunday or weekly off worked, a holiday, or overtime. Enter it on the day, in the employee's attendance.{" "}
                {register && (register.deducted_from_profit ? "Salaries, with extra pay, are deducted from this business's profit." : "Salaries aren't deducted from profit. Turn that on in Business profile, under Profit calculation.")}</span>
            </div>
          </Card>

          <Card pad={false} title={<>Employees <Count>{employees.length}</Count></>}>
            <Toolbar inCard right={(
              <Select aria-label="Status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}><option value="">All statuses</option>{options(STATUS_OPTIONS)}</Select>
            )}>
              <SearchInput value={search} onChange={setSearch} placeholder="Search name, phone or role" />
            </Toolbar>
            <Columns rows={employees} rowKey={(e) => e.id} minWidth={960} onRow={(e) => openEmployee(e)} empty={search || statusFilter ? "No employees match." : "No employees yet. Press Add employee to add one."} cols={[
              { label: "Name", render: (e) => <><strong>{e.full_name}</strong>{e.designation && <div className="ui-small ui-muted">{e.designation}</div>}</> },
              { label: "Status", render: (e) => <Badge tone={e.status === "active" ? "good" : "neutral"}>{e.status === "active" ? "Active" : "Inactive"}</Badge> },
              { label: "Monthly salary", num: true, render: (e) => (Number(e.monthly_salary) > 0 ? fmt0(e.monthly_salary) : <span className="ui-muted">Not set</span>) },
              { label: "Weekly off", muted: true, render: (e) => weekdayLabel(e.weekly_off_day) },
              { label: "Paid leave", num: true, muted: true, render: (e) => (Number(e.paid_leave_per_month) > 0 ? `${Number(e.paid_leave_per_month)} a month` : "—") },
              { label: "Total paid", num: true, strong: true, render: (e) => fmt2(e.total_paid) },
              { label: "Last payment", nowrap: true, muted: true, render: (e) => listDate(e.last_payment_date) },
              { label: "Owner spent", num: true, render: (e) => (Number(e.spent) > 0 ? fmt2(e.spent) : "—") },
              { label: "", num: true, nowrap: true, render: (e) => canEdit && (
                <span className="ui-actions" style={{ justifyContent: "flex-end", flexWrap: "nowrap" }} role="presentation" onClick={(ev) => ev.stopPropagation()}>
                  <Button size="sm" onClick={() => openEmployee(e, true)}>Record spent</Button>
                  <IconButton icon="edit" label={`Edit ${e.full_name}`} size="sm" onClick={() => { setEditingEmp(e); setEmpDialogOpen(true); }} />
                  <IconButton icon="trash" label={`Delete ${e.full_name}`} size="sm" onClick={() => deleteEmployee(e)} />
                </span>
              ) },
            ]} />
          </Card>

          <div className="ui-halves">
            <Card pad={false} title={<>Holidays in {monthLabel(payrollMonth)} <Count>{holidays.length}</Count></>} actions={canEdit && <Button size="sm" icon="add" onClick={() => setHolidayDialogOpen(true)}>Add holiday</Button>}>
              {holidays.length === 0 ? <EmptyState compact icon="calendar" title="No holidays this month">Weekly offs are set for each employee and don't need listing here.</EmptyState> : (
                <List>
                  {holidays.map((h) => (
                    <ListRow key={h.id} title={h.name} sub={`${dayLabel(h.date)}, ${h.scope === "business" ? "everyone" : h.employee_name}`}
                      actions={canEdit && <IconButton icon="trash" label={`Remove ${h.name}`} size="sm" onClick={() => deleteHoliday(h)} />} />
                  ))}
                </List>
              )}
            </Card>
            <Card pad={false} title={<>Owners <Count>{owners.length}</Count></>} actions={canEdit && <Button size="sm" icon="add" onClick={() => { setEditingOwner(null); setOwnerDialogOpen(true); }}>Add owner</Button>}>
              {owners.length === 0 ? <EmptyState compact icon="person" title="No owner details yet" /> : (
                <List>
                  {owners.map((o) => (
                    <ListRow key={o.id} title={<>{o.name}{o.ownership_percent && <> <Badge>{o.ownership_percent}%</Badge></>}</>}
                      sub={[o.phone, o.email, o.pan && `PAN ${o.pan}`, [o.city, o.state].filter(Boolean).join(", "), o.bank_name && `${o.bank_name}${o.account_number ? ` ending ${String(o.account_number).slice(-4)}` : ""}`].filter(Boolean).join(" | ")}
                      actions={canEdit && (
                        <>
                          <IconButton icon="edit" label={`Edit ${o.name}`} size="sm" onClick={() => { setEditingOwner(o); setOwnerDialogOpen(true); }} />
                          <IconButton icon="trash" label={`Delete ${o.name}`} size="sm" onClick={() => deleteOwner(o)} />
                        </>
                      )} />
                  ))}
                </List>
              )}
            </Card>
          </div>
        </>
      )}

      <EmployeeFormDialog open={empDialogOpen} initial={editingEmp} onClose={() => setEmpDialogOpen(false)} onSaved={refreshEverything} />
      <OwnerFormDialog open={ownerDialogOpen} initial={editingOwner} onClose={() => setOwnerDialogOpen(false)} onSaved={loadAll} />
      <HolidayFormDialog open={holidayDialogOpen} employees={employees} onClose={() => setHolidayDialogOpen(false)} onSaved={refreshEverything} />
      <EmployeeDetailDialog open={!!detailEmp} employee={detailEmp} canEdit={canEdit} startSpent={detailSpent} onClose={() => setDetailEmp(null)} onChanged={refreshEverything} />
    </Stack>
  );
}
