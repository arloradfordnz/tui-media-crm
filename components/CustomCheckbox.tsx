import { Check } from 'lucide-react'

// The one checkbox in the CRM, drawn like the ticks in Tui's question popups
// instead of the browser's own. It is still a real checkbox underneath, so it
// posts with a form ('on' when ticked), takes the keyboard and reads out
// properly; only the box drawn on top is ours. Use this, never a bare
// <input type="checkbox">.
export default function CustomCheckbox({
  label,
  className = '',
  ...input
}: { label: React.ReactNode } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  return (
    <label className={`custom-checkbox ${className}`}>
      <input type="checkbox" {...input} />
      <span className="custom-checkbox-box" aria-hidden="true"><Check strokeWidth={3} /></span>
      <span>{label}</span>
    </label>
  )
}
