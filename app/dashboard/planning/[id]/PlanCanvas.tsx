'use client'
/* eslint-disable @next/next/no-img-element -- R2 signed URLs and other sites' thumbnails; next/image would re-host every one */

import { memo, useEffect, useRef, useState } from 'react'
import { ExternalLink, ImageIcon, MessageSquare, Check, Play, Copy, Trash2, Palette, ImagePlus, Minus, Plus } from 'lucide-react'
import type { PlanDoc, PlanItem, ShotItem, IdeaItem, IdeaStatus } from '@/lib/planning'
import { NOTE_COLORS, FRAME_COLORS, formatDuration, linkWithStart } from '@/lib/planning'
import type { BoardAsset } from '../upload'

// The infinite canvas: a place to throw ideas down messily, then press Tidy up.
//
// Built here rather than on tldraw or Excalidraw. tldraw's licence for a
// business app is quote-only, and Excalidraw's shapes are drawings: neither
// knows a shot card is a row in the Shots checklist. What a moodboard needs is a
// pan-and-zoom surface of cards, which is a few hundred lines of pointer
// handling, so the cards stay ordinary React reading the same document the
// Shots list does.
//
// Everything is edited where it sits: click a note, a card's title, a frame's
// label or an image's caption and type. A small bar above the selected card has
// its colours, picture and delete. There is no side panel on the canvas.
//
//   drag a card              move it (a frame carries what's inside it)
//   drag empty space         select a group (a finger pans instead)
//   space + drag, anywhere   pan; so do scroll, middle-drag and two fingers
//   scroll / pinch           pan / zoom; Ctrl or Cmd + scroll zooms
//   double-click background  a new note

export type Camera = { x: number; y: number; zoom: number }
export type UpdateFn = (fn: (d: PlanDoc) => PlanDoc, opts?: { history?: boolean; coalesce?: string }) => void

export const GRID = 20
const MIN_ZOOM = 0.1
const MAX_ZOOM = 3

type Props = {
  doc: PlanDoc
  assets: Record<string, BoardAsset>
  selected: string[]
  setSelected: (ids: string[]) => void
  update: UpdateFn
  beginGesture: () => void
  endGesture: () => void
  camera: Camera
  setCamera: (c: Camera | ((c: Camera) => Camera)) => void
  snap: boolean
  editingId: string | null
  setEditingId: (id: string | null) => void
  onCreateNote: (x: number, y: number) => void
  onDropFiles: (files: File[], x: number, y: number) => void
  onDropUrl: (url: string, x: number, y: number) => void
  onPictureFor: (itemId: string, file?: File) => void
  onMakePalette: (item: PlanItem) => void
  onDuplicate: () => void
  onDelete: () => void
  shotNumbers: Map<string, number>
  shotDone: Record<string, string>
  ideaStatus: Record<string, IdeaStatus>
  commentCounts: Record<string, number>
}

type Gesture =
  | { mode: 'drag'; startX: number; startY: number; moved: boolean; origin: Map<string, { x: number; y: number }>; primary: string; clickedId: string; shift: boolean; wasEditing: boolean }
  | { mode: 'resize'; id: string; startX: number; startY: number; w: number; h: number; aspect: number | null }
  | { mode: 'pan'; startX: number; startY: number; cam: Camera; moved: boolean }
  | { mode: 'marquee'; x0: number; y0: number }
  | { mode: 'pinch'; dist: number; cx: number; cy: number; cam: Camera }

const snapTo = (v: number) => Math.round(v / GRID) * GRID
const isTyping = (el: Element | null) => !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || (el as HTMLElement).isContentEditable)

// Clicking these starts editing their text straight away.
const EDITABLE = new Set(['note', 'text', 'frame', 'shot', 'idea', 'link', 'image'])

function inside(item: PlanItem, frame: PlanItem) {
  const cx = item.x + item.w / 2
  const cy = item.y + item.h / 2
  return cx >= frame.x && cx <= frame.x + frame.w && cy >= frame.y && cy <= frame.y + frame.h
}

export default function PlanCanvas(props: Props) {
  const { doc, camera, setCamera, selected, setSelected, update, snap } = props
  const ref = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const [dropping, setDropping] = useState(false)
  const [spaceDown, setSpaceDown] = useState(false)
  const [panning, setPanning] = useState(false)
  const space = useRef(false)

  // Latest props for the listeners below, which are attached once.
  const live = useRef(props)
  useEffect(() => { live.current = props })

  function toWorld(clientX: number, clientY: number, cam = camera) {
    const r = ref.current!.getBoundingClientRect()
    return { x: (clientX - r.left - cam.x) / cam.zoom, y: (clientY - r.top - cam.y) / cam.zoom }
  }

  useEffect(() => {
    const el = ref.current
    if (!el) return
    // Wheel has to be a non-passive native listener to stop the page scrolling.
    function onWheel(e: WheelEvent) {
      e.preventDefault()
      const r = el!.getBoundingClientRect()
      const px = e.clientX - r.left
      const py = e.clientY - r.top
      live.current.setCamera((c) => {
        if (e.ctrlKey || e.metaKey) {
          // Trackpad pinches arrive as ctrl+wheel with small deltas.
          const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, c.zoom * Math.exp(-e.deltaY * 0.0085)))
          const k = zoom / c.zoom
          return { zoom, x: px - (px - c.x) * k, y: py - (py - c.y) * k }
        }
        const scale = e.deltaMode === 1 ? 16 : 1
        return { ...c, x: c.x - e.deltaX * scale, y: c.y - e.deltaY * scale }
      })
    }
    // Space to pan, from anywhere. Swallowed so it doesn't scroll the page or
    // "press" whichever toolbar button was clicked last.
    function onKey(e: KeyboardEvent) {
      if (e.code !== 'Space' || isTyping(document.activeElement)) return
      e.preventDefault()
      const down = e.type === 'keydown'
      if (space.current !== down) { space.current = down; setSpaceDown(down) }
      if (down && document.activeElement instanceof HTMLElement && document.activeElement !== document.body) document.activeElement.blur()
    }
    function onBlur() { space.current = false; setSpaceDown(false) }
    el.addEventListener('wheel', onWheel, { passive: false })
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKey, true)
    window.addEventListener('blur', onBlur)
    return () => {
      el.removeEventListener('wheel', onWheel)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKey, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  function startPan(e: React.PointerEvent, moved: boolean) {
    gesture.current = { mode: 'pan', startX: e.clientX, startY: e.clientY, cam: camera, moved }
    setPanning(true)
  }

  function onPointerDown(e: React.PointerEvent) {
    const target = e.target as HTMLElement
    // Space (or the middle button) pans whatever is under the pointer.
    if (space.current || e.button === 1) {
      e.preventDefault()
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
      ref.current!.setPointerCapture(e.pointerId)
      startPan(e, true)
      return
    }
    if (target.closest('textarea, input, a, button, [data-no-drag]')) return
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    ref.current!.setPointerCapture(e.pointerId)

    if (pointers.current.size === 2) {
      // Second finger: whatever the first one started becomes a pinch.
      if (gesture.current?.mode === 'drag' && gesture.current.moved) props.endGesture()
      const [a, b] = [...pointers.current.values()]
      gesture.current = { mode: 'pinch', dist: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, cam: camera }
      return
    }

    const handle = target.closest<HTMLElement>('[data-handle]')
    const itemEl = target.closest<HTMLElement>('[data-item-id]')
    const w = toWorld(e.clientX, e.clientY)

    if (handle && itemEl) {
      const item = doc.items.find((i) => i.id === itemEl.dataset.itemId)
      if (!item) return
      const asset = item.type === 'image' ? props.assets[item.assetId] : null
      props.beginGesture()
      gesture.current = { mode: 'resize', id: item.id, startX: w.x, startY: w.y, w: item.w, h: item.h, aspect: asset?.width && asset.height ? asset.width / asset.height : null }
      return
    }

    if (itemEl) {
      const id = itemEl.dataset.itemId!
      let sel = selected
      if (e.shiftKey) sel = selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id]
      else if (!selected.includes(id)) sel = [id]
      if (sel !== selected) setSelected(sel)
      const wasEditing = props.editingId === id
      if (props.editingId && !wasEditing) props.setEditingId(null)
      // Moving a frame moves what's in it: pick those up now, at the start,
      // so dragging a frame over a card doesn't collect it on the way.
      const moving = new Set(sel.includes(id) ? sel : [id])
      for (const f of doc.items) {
        if (f.type !== 'frame' || !moving.has(f.id)) continue
        for (const it of doc.items) if (it.id !== f.id && it.type !== 'frame' && inside(it, f)) moving.add(it.id)
      }
      const origin = new Map<string, { x: number; y: number }>()
      for (const it of doc.items) if (moving.has(it.id)) origin.set(it.id, { x: it.x, y: it.y })
      gesture.current = { mode: 'drag', startX: w.x, startY: w.y, moved: false, origin, primary: id, clickedId: id, shift: e.shiftKey, wasEditing }
      return
    }

    // With a mouse or pen, dragging empty space draws a selection box. A finger
    // pans instead, since a phone has no space bar or scroll wheel.
    if (e.pointerType !== 'touch') {
      if (props.editingId) props.setEditingId(null)
      gesture.current = { mode: 'marquee', x0: w.x, y0: w.y }
      setMarquee({ x: w.x, y: w.y, w: 0, h: 0 })
      return
    }
    startPan(e, false)
  }

  function onPointerMove(e: React.PointerEvent) {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const g = gesture.current
    if (!g) return

    if (g.mode === 'pinch') {
      const pts = [...pointers.current.values()]
      if (pts.length < 2) return
      const [a, b] = pts
      const dist = Math.hypot(a.x - b.x, a.y - b.y)
      const cx = (a.x + b.x) / 2
      const cy = (a.y + b.y) / 2
      const r = ref.current!.getBoundingClientRect()
      const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, g.cam.zoom * (dist / g.dist)))
      const k = zoom / g.cam.zoom
      const ox = g.cx - r.left
      const oy = g.cy - r.top
      setCamera({ zoom, x: ox - (ox - g.cam.x) * k + (cx - g.cx), y: oy - (oy - g.cam.y) * k + (cy - g.cy) })
      return
    }
    if (g.mode === 'pan') {
      const dx = e.clientX - g.startX
      const dy = e.clientY - g.startY
      if (!g.moved && Math.hypot(dx, dy) < 3) return
      g.moved = true
      setCamera({ ...g.cam, x: g.cam.x + dx, y: g.cam.y + dy })
      return
    }

    const w = toWorld(e.clientX, e.clientY)
    if (g.mode === 'marquee') {
      const rect = { x: Math.min(g.x0, w.x), y: Math.min(g.y0, w.y), w: Math.abs(w.x - g.x0), h: Math.abs(w.y - g.y0) }
      setMarquee(rect)
      setSelected(doc.items.filter((i) => i.x < rect.x + rect.w && i.x + i.w > rect.x && i.y < rect.y + rect.h && i.y + i.h > rect.y && !(i.type === 'frame' && !(i.x >= rect.x && i.y >= rect.y && i.x + i.w <= rect.x + rect.w && i.y + i.h <= rect.y + rect.h))).map((i) => i.id))
      return
    }
    if (g.mode === 'drag') {
      let dx = w.x - g.startX
      let dy = w.y - g.startY
      if (!g.moved) {
        if (Math.hypot(dx * camera.zoom, dy * camera.zoom) < 4) return
        g.moved = true
        if (props.editingId) props.setEditingId(null)
        props.beginGesture()
      }
      if (snap) {
        const p = g.origin.get(g.primary)!
        dx = snapTo(p.x + dx) - p.x
        dy = snapTo(p.y + dy) - p.y
      }
      update((d) => ({ ...d, items: d.items.map((i) => { const o = g.origin.get(i.id); return o ? { ...i, x: o.x + dx, y: o.y + dy } : i }) }), { history: false })
      return
    }
    if (g.mode === 'resize') {
      let nw = Math.max(60, g.w + (w.x - g.startX))
      let nh = Math.max(40, g.h + (w.y - g.startY))
      if (snap) { nw = Math.max(60, snapTo(nw)); nh = Math.max(40, snapTo(nh)) }
      if (g.aspect) nh = nw / g.aspect
      update((d) => ({ ...d, items: d.items.map((i) => (i.id === g.id ? { ...i, w: nw, h: nh } : i)) }), { history: false })
    }
  }

  function onPointerUp(e: React.PointerEvent) {
    pointers.current.delete(e.pointerId)
    const g = gesture.current
    if (g?.mode === 'pinch') {
      // Lifting one of two fingers: carry on panning with the one left.
      const rest = [...pointers.current.values()][0]
      gesture.current = rest ? { mode: 'pan', startX: rest.x, startY: rest.y, cam: camera, moved: true } : null
      return
    }
    gesture.current = null
    setPanning(false)
    if (!g) return
    if (g.mode === 'drag') {
      if (g.moved) props.endGesture()
      else if (!g.shift) {
        // A plain click: this card alone, and straight into editing it.
        if (selected.length > 1) setSelected([g.clickedId])
        const item = doc.items.find((i) => i.id === g.clickedId)
        if (item && EDITABLE.has(item.type) && !g.wasEditing) props.setEditingId(item.id)
      }
    } else if (g.mode === 'resize') {
      props.endGesture()
    } else if (g.mode === 'pan' && !g.moved) {
      setSelected([])
      props.setEditingId(null)
    } else if (g.mode === 'marquee') {
      // A click on empty space, rather than a drag: clear the selection.
      if (!marquee || (marquee.w * camera.zoom < 4 && marquee.h * camera.zoom < 4)) setSelected([])
      setMarquee(null)
    }
  }

  function onDoubleClick(e: React.MouseEvent) {
    const target = e.target as HTMLElement
    if (target.closest('textarea, input, a, button, [data-item-id], [data-no-drag]')) return
    const w = toWorld(e.clientX, e.clientY)
    props.onCreateNote(snap ? snapTo(w.x - 100) : w.x - 100, snap ? snapTo(w.y - 80) : w.y - 80)
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault()
    setDropping(false)
    const w = toWorld(e.clientX, e.clientY)
    const files = Array.from(e.dataTransfer.files)
    // An image dropped on a shot or idea card becomes its picture.
    const onCard = (e.target as HTMLElement).closest<HTMLElement>('[data-item-id]')
    const card = onCard ? doc.items.find((i) => i.id === onCard.dataset.itemId) : null
    if (files.length === 1 && card && (card.type === 'shot' || card.type === 'idea')) return props.onPictureFor(card.id, files[0])
    if (files.length) return props.onDropFiles(files, w.x, w.y)
    const url = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain')
    if (url && /^https?:\/\//.test(url.trim())) props.onDropUrl(url.trim().split('\n')[0], w.x, w.y)
  }

  // Frames underneath everything else, then by z.
  const ordered = [...doc.items].sort((a, b) => (a.type === 'frame' ? 0 : 1) - (b.type === 'frame' ? 0 : 1) || a.z - b.z)
  const single = selected.length === 1 ? doc.items.find((i) => i.id === selected[0]) ?? null : null

  return (
    <div
      ref={ref}
      className={`pl-canvas${dropping ? ' is-dropping' : ''}${spaceDown || panning ? ' is-panning' : ''}${panning ? ' is-grabbing' : ''}`}
      style={{
        backgroundSize: `${GRID * camera.zoom}px ${GRID * camera.zoom}px`,
        backgroundPosition: `${camera.x}px ${camera.y}px`,
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onDoubleClick}
      onDragOver={(e) => { e.preventDefault(); if (!dropping) setDropping(true) }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDropping(false) }}
      onDrop={onDrop}
    >
      <div className="pl-world" style={{ transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})` }}>
        {ordered.map((item) => (
          <ItemView
            key={item.id}
            item={item}
            asset={item.type === 'image' ? props.assets[item.assetId] : item.type === 'shot' && item.frameAssetId ? props.assets[item.frameAssetId] : item.type === 'idea' && item.assetId ? props.assets[item.assetId] : undefined}
            selected={selected.includes(item.id)}
            showHandle={single?.id === item.id}
            editing={props.editingId === item.id}
            number={item.type === 'shot' ? props.shotNumbers.get(item.id) ?? 0 : 0}
            done={item.type === 'shot' ? !!props.shotDone[item.id] : false}
            status={item.type === 'idea' ? props.ideaStatus[item.id] : undefined}
            comments={props.commentCounts[item.id] ?? 0}
            update={update}
            stopEditing={() => props.setEditingId(null)}
          />
        ))}
        {marquee && <div className="pl-marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
      </div>

      {single && !panning && <CardBar item={single} camera={camera} update={update} onPicture={() => props.onPictureFor(single.id)} onPalette={() => props.onMakePalette(single)} onDuplicate={props.onDuplicate} onDelete={props.onDelete} />}

      {doc.items.length === 0 && (
        <div className="pl-empty">
          <p className="pl-empty-title">An empty board</p>
          <p>Drop images or links here, paste a screenshot, or double-click for a note.</p>
        </div>
      )}
    </div>
  )
}

// The little bar above the selected card: its colour, its picture, delete.
function CardBar({ item, camera, update, onPicture, onPalette, onDuplicate, onDelete }: { item: PlanItem; camera: Camera; update: UpdateFn; onPicture: () => void; onPalette: () => void; onDuplicate: () => void; onDelete: () => void }) {
  const left = camera.x + item.x * camera.zoom
  const top = camera.y + item.y * camera.zoom
  const above = top > 56
  const set = (patch: Record<string, unknown>) => update((d) => ({ ...d, items: d.items.map((i) => (i.id === item.id ? ({ ...i, ...patch } as PlanItem) : i)) }))
  const colors = item.type === 'note' ? NOTE_COLORS : item.type === 'frame' ? FRAME_COLORS : null
  const current = item.type === 'note' || item.type === 'frame' ? item.color : null
  return (
    <div
      className="pl-cardbar"
      data-no-drag
      style={{ left: Math.max(8, left), top: above ? top - 48 : top + item.h * camera.zoom + 10 }}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {colors?.map((c) => (
        <button key={c} type="button" className={`pl-cardbar-swatch${current === c ? ' is-on' : ''}`} style={{ background: c }} aria-label="Colour" onClick={() => set({ color: c })} />
      ))}
      {item.type === 'text' && (
        <>
          <button type="button" className="pl-icon-btn" aria-label="Smaller text" onClick={() => set({ size: Math.max(14, item.size - 8) })}><Minus className="w-4 h-4" /></button>
          <button type="button" className="pl-icon-btn" aria-label="Bigger text" onClick={() => set({ size: Math.min(120, item.size + 8) })}><Plus className="w-4 h-4" /></button>
        </>
      )}
      {(item.type === 'shot' || item.type === 'idea') && <button type="button" className="pl-cardbar-btn" onClick={onPicture}><ImagePlus className="w-4 h-4" /> Picture</button>}
      {item.type === 'image' && <button type="button" className="pl-cardbar-btn" onClick={onPalette}><Palette className="w-4 h-4" /> Colours</button>}
      {item.type === 'link' && <a className="pl-cardbar-btn" href={linkWithStart(item.url, item.start)} target="_blank" rel="noreferrer"><ExternalLink className="w-4 h-4" /> Open</a>}
      {item.type !== 'palette' && <span className="pl-cardbar-sep" />}
      <button type="button" className="pl-icon-btn" aria-label="Duplicate" title="Duplicate (⌘D)" onClick={onDuplicate}><Copy className="w-4 h-4" /></button>
      <button type="button" className="pl-icon-btn is-danger" aria-label="Delete" title="Delete" onClick={onDelete}><Trash2 className="w-4 h-4" /></button>
    </div>
  )
}

type ItemProps = {
  item: PlanItem
  asset?: BoardAsset
  selected: boolean
  showHandle: boolean
  editing: boolean
  number: number
  done: boolean
  status?: IdeaStatus
  comments: number
  update: UpdateFn
  stopEditing: () => void
}

type FieldFn = (key: string, value: string, placeholder: string, opts: { multiline?: boolean; className: string; autoFocus?: boolean; style?: React.CSSProperties }) => React.ReactNode

// Memoised on the item object: a drag replaces only the items it moves, so
// the rest of the board doesn't re-render sixty times a second.
const ItemView = memo(function ItemView({ item, asset, selected, showHandle, editing, number, done, status, comments, update, stopEditing }: ItemProps) {
  const style: React.CSSProperties = { left: item.x, top: item.y, width: item.w, height: item.h, zIndex: item.type === 'frame' ? 0 : item.z + 1 }
  const cls = `pl-item pl-${item.type}${selected ? ' is-selected' : ''}${editing ? ' is-editing' : ''}`

  function set(key: string, value: unknown) {
    update((d) => ({ ...d, items: d.items.map((i) => (i.id === item.id ? ({ ...i, [key]: value } as PlanItem) : i)) }), { coalesce: `${key}:${item.id}` })
  }
  // Escape, or Enter in a one-line field, finishes editing.
  const keys = (multiline: boolean) => (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' || (!multiline && e.key === 'Enter')) { e.preventDefault(); stopEditing() }
  }
  // Leaving the card's fields stops editing; moving between them doesn't.
  const blur = (e: React.FocusEvent) => {
    const next = e.relatedTarget as HTMLElement | null
    if (!next || !e.currentTarget.closest('[data-item-id]')?.contains(next)) stopEditing()
  }
  const field: FieldFn = (key, value, placeholder, opts) => opts.multiline
    ? <textarea className={opts.className} style={opts.style} autoFocus={opts.autoFocus} defaultValue={value} placeholder={placeholder} onChange={(e) => set(key, e.target.value)} onBlur={blur} onKeyDown={keys(true)} />
    : <input className={opts.className} style={opts.style} autoFocus={opts.autoFocus} defaultValue={value} placeholder={placeholder} onChange={(e) => set(key, e.target.value)} onBlur={blur} onKeyDown={keys(false)} />

  let body: React.ReactNode = null
  switch (item.type) {
    case 'note':
      body = editing
        ? field('text', item.text, 'Write anything', { multiline: true, className: 'pl-note-edit', autoFocus: true })
        : <div className="pl-note-text">{item.text || <span className="pl-placeholder">Click to write</span>}</div>
      style.background = item.color
      break
    case 'text':
      body = editing
        ? field('text', item.text, 'Text', { multiline: true, className: 'pl-text-edit', autoFocus: true, style: { fontSize: item.size } })
        : <div className="pl-text-body" style={{ fontSize: item.size }}>{item.text || <span className="pl-placeholder">Text</span>}</div>
      break
    case 'image':
      body = (
        <>
          {asset?.url ? <img src={asset.url} alt={asset.name} draggable={false} /> : <div className="pl-missing"><ImageIcon className="w-5 h-5" /></div>}
          {editing
            ? field('caption', item.caption ?? '', 'Add a caption', { className: 'pl-caption pl-caption-edit', autoFocus: true })
            : item.caption && <div className="pl-caption">{item.caption}</div>}
        </>
      )
      break
    case 'link':
      body = (
        <>
          <div className="pl-link-thumb">
            {item.thumb ? <img src={item.thumb} alt="" draggable={false} referrerPolicy="no-referrer" /> : <span>{item.provider}</span>}
            {item.start ? <span className="pl-link-start"><Play className="w-3 h-3" /> {formatDuration(item.start)}</span> : null}
          </div>
          <div className="pl-link-meta">
            <span className="pl-link-provider">{item.provider}</span>
            {editing
              ? field('title', item.title, 'What is this reference for?', { className: 'pl-inline-input pl-link-title', autoFocus: true })
              : <span className="pl-link-title">{item.title}</span>}
          </div>
        </>
      )
      break
    case 'palette':
      body = (
        <>
          <div className="pl-swatches">
            {item.colors.map((c, i) => (
              <div key={i} className="pl-swatch" style={{ background: c }}><span>{c}</span></div>
            ))}
          </div>
          {item.label && <div className="pl-caption">{item.label}</div>}
        </>
      )
      break
    case 'frame':
      style.borderColor = item.color
      body = editing
        ? field('label', item.label, 'Frame name', { className: 'pl-frame-label pl-frame-label-edit', autoFocus: true, style: { background: item.color } })
        : <div className="pl-frame-label" style={{ background: item.color }}>{item.label || 'Frame'}</div>
      break
    case 'shot':
      body = <ShotCard shot={item} asset={asset} number={number} done={done} comments={comments} editing={editing} field={field} />
      break
    case 'idea':
      body = <IdeaCard idea={item} asset={asset} status={status} comments={comments} editing={editing} field={field} />
      break
  }

  return (
    <div className={cls} style={style} data-item-id={item.id}>
      {body}
      {showHandle && <div className="pl-handle" data-handle />}
    </div>
  )
})

// On the canvas a shot is just a picture and a line about it. Its location
// and notes open under its row in the Shots list.
function ShotCard({ shot, asset, number, done, comments, editing, field }: { shot: ShotItem; asset?: BoardAsset; number: number; done: boolean; comments: number; editing: boolean; field: FieldFn }) {
  return (
    <>
      <div className="pl-shot-frame">
        {asset?.url ? <img src={asset.url} alt="" draggable={false} /> : <ImageIcon className="w-6 h-6" />}
        <span className="pl-shot-no">{number}</span>
        {done && <span className="pl-shot-done"><Check className="w-3.5 h-3.5" /></span>}
      </div>
      <div className="pl-shot-body">
        {editing
          ? field('title', shot.title, 'What happens in this shot?', { multiline: true, className: 'pl-inline-input pl-shot-title', autoFocus: true })
          : <div className="pl-shot-title">{shot.title || <span className="pl-placeholder">Click to describe the shot</span>}</div>}
        {comments > 0 && <div className="pl-comment-count"><MessageSquare className="w-3 h-3" /> {comments}</div>}
      </div>
    </>
  )
}

function IdeaCard({ idea, asset, status, comments, editing, field }: { idea: IdeaItem; asset?: BoardAsset; status?: IdeaStatus; comments: number; editing: boolean; field: FieldFn }) {
  return (
    <>
      {asset?.url && <div className="pl-idea-img"><img src={asset.url} alt="" draggable={false} /></div>}
      <div className="pl-idea-body">
        <div className="pl-idea-top">
          <span className="pl-idea-format">{idea.format}</span>
          {status && <span className={`pl-idea-status is-${status.status}`}>{status.status === 'approved' ? 'Approved' : 'Changes asked'}</span>}
        </div>
        {editing ? (
          <>
            {field('title', idea.title, 'The idea', { className: 'pl-inline-input pl-idea-title', autoFocus: true })}
            {field('hook', idea.hook, 'Hook: the first three seconds', { className: 'pl-inline-input pl-idea-hook' })}
            {field('notes', idea.notes, 'What we would film', { multiline: true, className: 'pl-inline-input pl-idea-notes' })}
          </>
        ) : (
          <>
            <div className="pl-idea-title">{idea.title || <span className="pl-placeholder">Click to write the idea</span>}</div>
            {idea.hook && <div className="pl-idea-hook">“{idea.hook}”</div>}
            {idea.notes && <div className="pl-idea-notes">{idea.notes}</div>}
          </>
        )}
        {comments > 0 && <div className="pl-comment-count"><MessageSquare className="w-3 h-3" /> {comments}</div>}
      </div>
    </>
  )
}
