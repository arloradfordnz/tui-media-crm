'use client'

import CustomSelect from '@/components/CustomSelect'

// Times of day in 15-minute steps, as the form value "HH:MM" (what a native
// <input type="time"> posts) with a 12-hour label. The native time input
// opens the operating system's own picker; this is the app's dropdown.
const OPTIONS = [{ value: '', label: 'No time' }].concat(
  Array.from({ length: 96 }, (_, i) => {
    const h = Math.floor(i / 4)
    const m = (i % 4) * 15
    const value = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
    const label = `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`
    return { value, label }
  }),
)

export default function TimeSelect({ name, defaultValue = '' }: { name: string; defaultValue?: string }) {
  return <CustomSelect name={name} defaultValue={defaultValue} options={OPTIONS} placeholder="No time" searchable />
}
