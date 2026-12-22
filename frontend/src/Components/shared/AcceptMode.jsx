import React from "react";
import { Alert, OptionCard, SectionTitle, Select } from "../../ui";

/*
 * How an automation accepts orders, as a plain choice (Meesho's and Flipkart's
 * automation cards). `every` is the accept interval in minutes; 0 means
 * "together": nothing is accepted between label times — each labels run accepts
 * every pending order first, then downloads and prints the labels, in one go.
 */
export function AcceptMode({ every, choices, onChange, disabled, labelTimes = [] }) {
  const together = !every;
  const intervals = choices.filter((m) => m > 0);
  return (
    <div>
      <SectionTitle small>How orders are accepted</SectionTitle>
      <div className="ui-options">
        <OptionCard checked={together} disabled={disabled} onChange={() => onChange(0)} title="Accept and print together"
          hint="Only at the label times: every pending order is accepted, then its label downloaded and printed, in one run." />
        <OptionCard checked={!together} disabled={disabled} onChange={() => onChange(intervals.includes(30) ? 30 : intervals[0])} title="Accept on an interval"
          hint="Orders are accepted all day. Labels are printed at the label times.">
          {!together && (
            <Select value={every} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} onClick={(e) => e.stopPropagation()} aria-label="How often" style={{ marginTop: 10 }}>
              {intervals.map((m) => <option key={m} value={m}>{m < 60 ? `Every ${m} minutes` : m === 60 ? "Every hour" : `Every ${m / 60} hours`}</option>)}
            </Select>
          )}
        </OptionCard>
      </div>
      {together && labelTimes.length === 0 && <Alert tone="bad" compact style={{ marginTop: 8 }}>Add a label time below. Until then nothing is accepted by itself.</Alert>}
    </div>
  );
}
