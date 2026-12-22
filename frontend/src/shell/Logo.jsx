import React from "react";

/** The Rudam mark. */
export function Logo({ size = 30 }) {
  return <span className="sh-logo" style={{ width: size, height: size, fontSize: Math.round(size * 0.52) }} aria-hidden>R</span>;
}
