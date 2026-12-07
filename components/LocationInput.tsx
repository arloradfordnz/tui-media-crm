'use client'

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MapPin, Loader2 } from 'lucide-react'
import { useMounted } from '@/lib/useMounted'

export type LocationPick = { id: string | null; main: string; secondary: string; text: string }
type Suggestion = { id: string; main: string; secondary: string }

type Props = {
  /** Called when Arlo picks a suggestion, or presses Enter / leaves the field on typed text. */
  onPick: (pick: LocationPick, sessionToken: string) => void
  /** Controlled text, for forms that hold the value themselves (new job page). */
  value?: string
  onTextChange?: (text: string) => void
  defaultValue?: string
  placeholder?: string
  autoFocus?: boolean
  disabled?: boolean
  /** Fire onPick on blur with whatever was typed. Off for the "add" row so an
   *  accidental click away doesn't save half an address. */
  commitOnBlur?: boolean
}

function newSession() {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : String(Math.random()).slice(2)
}

/**
 * Address field with a Google-Maps-style dropdown. Suggestions come from
 * /api/places (Google Places when a key is configured, OpenStreetMap
 * otherwise). One session token per search-then-pick, which is how Google
 * bills autocomplete keystrokes plus the final lookup as one session.
 */
export default function LocationInput({
  onPick, value, onTextChange, defaultValue = '', placeholder = 'Start typing an address or business…',
  autoFocus, disabled, commitOnBlur,
}: Props) {
  const mounted = useMounted()
  const [internal, setInternal] = useState(defaultValue)
  const text = value ?? internal
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [active, setActive] = useState(-1)
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null)
  const session = useRef(newSession())
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const committed = useRef(defaultValue)

  function setText(t: string) {
    if (value === undefined) setInternal(t)
    onTextChange?.(t)
  }

  // Debounced search, started from the keystroke itself (not an effect on
  // the text), so opening a job with a saved address never fires a lookup.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const inflight = useRef<AbortController | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); inflight.current?.abort() }, [])

  function search(raw: string) {
    if (timer.current) clearTimeout(timer.current)
    inflight.current?.abort()
    const q = raw.trim()
    if (q.length < 3) { setSuggestions([]); setOpen(false); setLoading(false); return }
    timer.current = setTimeout(async () => {
      const ctrl = new AbortController()
      inflight.current = ctrl
      setLoading(true)
      try {
        const res = await fetch(`/api/places?q=${encodeURIComponent(q)}&session=${session.current}`, { signal: ctrl.signal })
        const body = (await res.json()) as { suggestions?: Suggestion[] }
        if (ctrl.signal.aborted) return
        setSuggestions(body.suggestions ?? [])
        setActive(-1)
        setOpen(true)
      } catch {
        // aborted or offline: keep whatever was showing
      } finally {
        if (!ctrl.signal.aborted) setLoading(false)
      }
    }, 250)
  }

  useLayoutEffect(() => {
    if (!open || !inputRef.current) return
    function place() {
      const r = inputRef.current!.getBoundingClientRect()
      setPos({ top: r.bottom + 4, left: r.left, width: r.width })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true) }
  }, [open])

  function commit(pick: LocationPick) {
    if (timer.current) clearTimeout(timer.current)
    inflight.current?.abort()
    setLoading(false)
    committed.current = pick.text
    setOpen(false)
    setSuggestions([])
    const token = session.current
    session.current = newSession()
    onPick(pick, token)
  }

  function choose(s: Suggestion) {
    const label = [s.main, s.secondary].filter(Boolean).join(', ')
    setText(label)
    commit({ id: s.id, main: s.main, secondary: s.secondary, text: label })
  }

  function commitTyped() {
    const t = text.trim()
    if (!t || t === committed.current) { setOpen(false); return }
    commit({ id: null, main: '', secondary: '', text: t })
  }

  function onKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' && suggestions.length) {
      e.preventDefault(); setOpen(true); setActive((i) => Math.min(suggestions.length - 1, i + 1))
    } else if (e.key === 'ArrowUp' && suggestions.length) {
      e.preventDefault(); setActive((i) => Math.max(0, i - 1))
    } else if (e.key === 'Enter') {
      // Never let Enter submit a surrounding form half-way through a search.
      e.preventDefault()
      if (open && active >= 0 && suggestions[active]) choose(suggestions[active])
      else commitTyped()
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  return (
    <div style={{ position: 'relative' }}>
      <MapPin className="w-4 h-4" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-tertiary)', pointerEvents: 'none' }} />
      <input
        ref={inputRef}
        value={text}
        onChange={(e) => { setText(e.target.value); search(e.target.value) }}
        onKeyDown={onKey}
        onFocus={() => { if (suggestions.length) setOpen(true) }}
        onBlur={(e) => {
          if (menuRef.current?.contains(e.relatedTarget as Node)) return
          setOpen(false)
          if (commitOnBlur) commitTyped()
        }}
        placeholder={placeholder}
        autoFocus={autoFocus}
        disabled={disabled}
        className="field-input"
        style={{ paddingLeft: 32, paddingRight: 32 }}
        autoComplete="off"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
      />
      {loading && <Loader2 className="w-4 h-4 animate-spin" style={{ position: 'absolute', right: 10, top: '50%', marginTop: -8, color: 'var(--text-tertiary)' }} />}

      {open && pos && mounted && createPortal(
        <div
          ref={menuRef}
          className="custom-select-menu"
          id={listId}
          role="listbox"
          style={{ position: 'fixed', top: pos.top, left: pos.left, width: pos.width, zIndex: 1000 }}
        >
          <div style={{ maxHeight: 280, overflowY: 'auto', padding: 4 }}>
            {suggestions.length === 0 ? (
              <div style={{ padding: '10px 12px', fontSize: 'var(--t-sm)', color: 'var(--text-tertiary)' }}>
                No matches. Press Enter to use what you typed.
              </div>
            ) : suggestions.map((s, i) => (
              <button
                key={s.id}
                type="button"
                role="option"
                aria-selected={i === active}
                // mousedown, not click: blur would close the menu first.
                onMouseDown={(e) => { e.preventDefault(); choose(s) }}
                onMouseEnter={() => setActive(i)}
                className="custom-select-option"
                data-active={i === active}
                style={{ alignItems: 'flex-start' }}
              >
                <MapPin className="w-3.5 h-3.5 shrink-0" style={{ marginTop: 3, color: 'var(--text-tertiary)' }} />
                <span style={{ flex: 1, textAlign: 'left', minWidth: 0 }}>
                  <span style={{ display: 'block', color: 'var(--text-primary)' }}>{s.main}</span>
                  {s.secondary && <span style={{ display: 'block', fontSize: 'var(--t-xs)', color: 'var(--text-tertiary)' }}>{s.secondary}</span>}
                </span>
              </button>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}
