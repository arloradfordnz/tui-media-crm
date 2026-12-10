'use client'

import { ChevronUp, ChevronDown } from 'lucide-react'

// A small whole-number field with the app's own up and down arrows, in place
// of the browser's spin buttons (globals.css hides those on every number input).
export default function NumberStepper({
  value,
  onChange,
  min = 0,
  max = 99,
  label,
}: {
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
  /** Accessible name; the visible label sits beside it. */
  label: string
}) {
  const set = (n: number) => onChange(Math.min(max, Math.max(min, n)))
  return (
    <div className="stepper" role="group" aria-label={label}>
      <input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={value}
        onChange={(e) => set(parseInt(e.target.value) || 0)}
        onFocus={(e) => e.target.select()}
        aria-label={label}
        className="stepper-input"
        style={{ width: `${Math.max(String(value).length, 1) + 1}ch` }}
      />
      <div className="stepper-arrows">
        <button type="button" className="stepper-btn" onClick={() => set(value + 1)} disabled={value >= max} aria-label={`More ${label.toLowerCase()}`}>
          <ChevronUp className="w-3 h-3" />
        </button>
        <button type="button" className="stepper-btn" onClick={() => set(value - 1)} disabled={value <= min} aria-label={`Fewer ${label.toLowerCase()}`}>
          <ChevronDown className="w-3 h-3" />
        </button>
      </div>
    </div>
  )
}
