'use client'

import { useEffect, useRef, useState, useTransition, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import { Check } from 'lucide-react'
import { updateClientCategory, updateClientVolunteer } from '@/app/actions/clients'
import { CLIENT_CATEGORIES, clientTypeLabel } from '@/lib/client-fields'
import { useMounted } from '@/lib/useMounted'

const OPTIONS: Array<{ value: string | null; label: string }> = [
  ...CLIENT_CATEGORIES.map((c) => ({ value: c.value as string, label: c.label as string })),
  { value: null, label: 'None' },
]

export default function QuickCategory({ clientId, category, volunteer }: { clientId: string; category: string | null; volunteer: boolean }) {
  const [current, setCurrent] = useState(category)
  const [isVolunteer, setIsVolunteer] = useState(volunteer)
  const [open, setOpen] = useState(false)
  const [pending, startTransition] = useTransition()
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const mounted = useMounted()
  const btnRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  // Follow the prop when the server sends a new value (another tab, Tui),
  // adjusted during render rather than in an effect, which rendered twice.
  const [seenCategory, setSeenCategory] = useState(category)
  if (category !== seenCategory) { setSeenCategory(category); setCurrent(category) }
  const [seenVolunteer, setSeenVolunteer] = useState(volunteer)
  if (volunteer !== seenVolunteer) { setSeenVolunteer(volunteer); setIsVolunteer(volunteer) }

  useLayoutEffect(() => {
    if (!open || !btnRef.current) return
    const r = btnRef.current.getBoundingClientRect()
    setPos({ top: r.bottom + 4, left: r.right - 190 })
  }, [open])

  useEffect(() => {
    if (!open) return
    function onClick(e: MouseEvent) {
      if (btnRef.current?.contains(e.target as Node)) return
      if (menuRef.current?.contains(e.target as Node)) return
      setOpen(false)
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', onClick)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onClick)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  function choose(next: string | null) {
    setOpen(false)
    if (next === current) return
    const prev = current
    setCurrent(next)
    startTransition(async () => {
      const res = await updateClientCategory(clientId, next)
      if (res && 'error' in res) setCurrent(prev)
    })
  }

  function toggleVolunteer() {
    setOpen(false)
    const next = !isVolunteer
    setIsVolunteer(next)
    startTransition(async () => {
      const res = await updateClientVolunteer(clientId, next)
      if (res && 'error' in res) setIsVolunteer(!next)
    })
  }

  const label = clientTypeLabel(current, isVolunteer)

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen((v) => !v) }}
        className={label ? 'badge badge-accent' : 'badge badge-muted'}
        style={{ cursor: 'pointer', opacity: pending ? 0.6 : 1 }}
        aria-haspopup="listbox"
        aria-expanded={open}
        title="Click to change type"
      >
        {label ?? 'Set type'}
      </button>

      {open && pos && mounted && createPortal(
        <div
          ref={menuRef}
          className="custom-select-menu"
          role="listbox"
          style={{ position: 'fixed', top: pos.top, left: pos.left, width: 190, zIndex: 1000 }}
        >
          <div style={{ maxHeight: 240, overflowY: 'auto', padding: 4 }}>
            {OPTIONS.map((o) => {
              const isSel = o.value === current
              return (
                <button
                  key={o.value ?? '__none__'}
                  type="button"
                  role="option"
                  aria-selected={isSel}
                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); choose(o.value) }}
                  className="custom-select-option"
                  data-selected={isSel}
                >
                  <span style={{ flex: 1, textAlign: 'left' }}>{o.label}</span>
                  {isSel && <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />}
                </button>
              )
            })}
            {/* Volunteer rides along with the type, not instead of it. */}
            <div className="custom-select-divider" role="separator" />
            <button
              type="button"
              role="option"
              aria-selected={isVolunteer}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); toggleVolunteer() }}
              className="custom-select-option"
              data-selected={isVolunteer}
            >
              <span style={{ flex: 1, textAlign: 'left' }}>Volunteer (unpaid)</span>
              {isVolunteer && <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />}
            </button>
          </div>
        </div>,
        document.body
      )}
    </>
  )
}
