'use client'

import { useEffect, useRef, useState, useTransition, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import { Check } from 'lucide-react'
import { updateJobStatus } from '@/app/actions/jobs'
import { statusLabel, statusBadgeClass } from '@/lib/format'
import { useMounted } from '@/lib/useMounted'

const OPTIONS = ['enquiry', 'booked', 'editing', 'review', 'delivered', 'cancelled']

export default function QuickStatus({ jobId, status }: { jobId: string; status: string }) {
  const [current, setCurrent] = useState(status)
  const [open, setOpen] = useState(false)
  const [pending, startTransition] = useTransition()
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const mounted = useMounted()
  const btnRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  // Follow the prop when the server sends a new value (another tab, Tui),
  // adjusted during render rather than in an effect, which rendered twice.
  const [seenStatus, setSeenStatus] = useState(status)
  if (status !== seenStatus) { setSeenStatus(status); setCurrent(status) }

  useLayoutEffect(() => {
    if (!open || !btnRef.current) return
    const r = btnRef.current.getBoundingClientRect()
    const menuWidth = 180
    const estimatedMenuHeight = OPTIONS.length * 36 + 20
    let top = r.bottom + 4
    let left = r.right - menuWidth
    if (left < 8) left = 8
    if (left + menuWidth > window.innerWidth - 8) left = window.innerWidth - menuWidth - 8
    if (top + estimatedMenuHeight > window.innerHeight - 8) {
      top = r.top - estimatedMenuHeight - 4
      if (top < 8) top = 8
    }
    setPos({ top, left })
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

  function choose(next: string) {
    setOpen(false)
    if (next === current) return
    const prev = current
    setCurrent(next)
    startTransition(async () => {
      try {
        await updateJobStatus(jobId, next)
      } catch {
        setCurrent(prev)
      }
    })
  }

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen((v) => !v) }}
        className={`badge ${statusBadgeClass(current)}`}
        style={{ cursor: 'pointer', opacity: pending ? 0.6 : 1 }}
        aria-haspopup="listbox"
        aria-expanded={open}
        title="Click to change status"
      >
        {statusLabel(current)}
      </button>

      {open && pos && mounted && createPortal(
        <div
          ref={menuRef}
          className="custom-select-menu"
          role="listbox"
          style={{ position: 'fixed', top: pos.top, left: pos.left, width: 180, zIndex: 1000 }}
        >
          <div style={{ maxHeight: 320, overflowY: 'auto', padding: 4 }}>
            {OPTIONS.map((o) => {
              const isSel = o === current
              return (
                <button
                  key={o}
                  type="button"
                  role="option"
                  aria-selected={isSel}
                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); choose(o) }}
                  className="custom-select-option"
                  data-selected={isSel}
                >
                  <span style={{ flex: 1, textAlign: 'left' }}>{statusLabel(o)}</span>
                  {isSel && <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />}
                </button>
              )
            })}
          </div>
        </div>,
        document.body
      )}
    </>
  )
}
