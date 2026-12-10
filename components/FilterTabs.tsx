'use client'

import { useRouter, useSearchParams, usePathname } from 'next/navigation'
import { useTransition, useState } from 'react'
import CustomSelect from './CustomSelect'

export type FilterOption = { value: string; label: string }

export default function FilterTabs({
  options,
  paramName = 'status',
  defaultValue,
}: {
  options: FilterOption[]
  paramName?: string
  defaultValue?: string
}) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const current = params.get(paramName) ?? defaultValue ?? options[0]?.value
  const [optimistic, setOptimistic] = useState(current)
  const [pending, startTransition] = useTransition()

  // Follow the prop when the server sends a new value (another tab, Tui),
  // adjusted during render rather than in an effect, which rendered twice.
  const [seenCurrent, setSeenCurrent] = useState(current)
  if (current !== seenCurrent) { setSeenCurrent(current); setOptimistic(current) }

  function onSelect(value: string) {
    if (value === optimistic) return
    setOptimistic(value)
    const next = new URLSearchParams(params.toString())
    if (defaultValue !== undefined && value === defaultValue) {
      next.delete(paramName)
    } else {
      next.set(paramName, value)
    }
    const qs = next.toString()
    startTransition(() => {
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
    })
  }

  return (
    <div style={{ opacity: pending ? 0.7 : 1, transition: 'opacity 100ms ease' }}>
      {/* Mobile: dropdown */}
      <div className="sm:hidden w-full">
        <CustomSelect
          value={optimistic}
          onChange={onSelect}
          options={options}
        />
      </div>
      {/* Desktop: underline tabs. The hiding lives on a wrapper: .page-tabs
          sets display itself, and an unlayered rule in globals.css beats a
          Tailwind utility, so "hidden" on the same element did nothing and
          phones showed the dropdown AND the tabs. */}
      <div className="hidden sm:block">
      <div className="page-tabs" style={{ marginBottom: 0 }}>
        {options.map((o) => {
          const active = o.value === optimistic
          return (
            <button
              key={o.value}
              type="button"
              onClick={() => onSelect(o.value)}
              className={`page-tab ${active ? 'active' : ''}`}
            >
              {o.label}
            </button>
          )
        })}
      </div>
      </div>
    </div>
  )
}
