'use client'
/* eslint-disable @next/next/no-img-element -- R2 signed URLs and other sites' thumbnails; next/image would re-host every one */

import { memo, useEffect, useRef, useState } from 'react'
import { ExternalLink, ImageIcon, MessageSquare, Check, Play } from 'lucide-react'
import type { PlanDoc, PlanItem, ShotItem, IdeaItem, IdeaStatus } from '@/lib/planning'
import { formatDuration, linkWithStart } from '@/lib/planning'
import type { BoardAsset } from '../upload'

// The infinite canvas.
//
// Built here rather than on tldraw or Excalidraw. tldraw's licence for a
// business app is quote-only, and Excalidraw's shapes are drawings: neither
// knows a shot card is a row in a shot list with a duration the script adds up.
// What a moodboard and storyboard need is a pan-and-zoom surface of cards,
// which is a few hundred lines of pointer handling, so the cards stay ordinary
// React that reads the same document the script and shot list views do.
//
// The world is a div scaled and translated by the camera. Items sit in world
// coordinates; the camera turns them into screen pixels. Gestures:
//   drag a card          move it (a frame carries whatever sits inside it)
//   drag the background  pan; Shift-drag draws a selection box
//   wheel / two fingers  pan; pinch or Ctrl/Cmd+wheel zooms around the pointer
//   double-click         a new note on the background, or edit a note's text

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
  shotNumbers: Map<string, number>
  shotDone: Record<string, string>
  ideaStatus: Record<string, IdeaStatus>
  commentCounts: Record<string, number>
}

type Gesture =
  | { mode: 'drag'; startX: number; startY: number; moved: boolean; origin: Map<string, { x: number; y: number }>; primary: string; clickedId: string; shift: boolean }
  | { mode: 'resize'; id: string; startX: number; startY: number; w: number; h: number; aspect: number | null }
  | { mode: 'pan'; startX: number; startY: number; cam: Camera; moved: boolean }
  | { mode: 'marquee'; x0: number; y0: number }
  | { mode: 'pinch'; dist: number; cx: number; cy: number; cam: Camera }

const snapTo = (v: number) => Math.round(v / GRID) * GRID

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
  const space = useRef(false)

  // Latest props for the listeners below, which are attached once.
  const live = useRef(props)
  useEffect(() => { live.current = props })

  function toWorld(clientX: number, clientY: number, cam = camera) {
    const r = ref.current!.getBoundingClientRect()
    return { x: (clientX - r.left - cam.x) / cam.zoom, y: (clientY - r.top - cam.y) / cam.zoom }
  }

  // Wheel has to be a non-passive native listener to stop the page scrolling.
  useEffect(() => {
    const el = ref.current
    if (!el) return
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
    function onKey(e: KeyboardEvent) { if (e.code === 'Space') space.current = e.type === 'keydown' }
    el.addEventListener('wheel', onWheel, { passive: false })
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
    return () => {
      el.removeEventListener('wheel', onWheel)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKey)
    }
  }, [])

  function onPointerDown(e: React.PointerEvent) {
    const target = e.target as HTMLElement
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

    if (e.button === 1 || space.current) {
      gesture.current = { mode: 'pan', startX: e.clientX, startY: e.clientY, cam: camera, moved: true }
      return
    }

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
      if (props.editingId === id) return
      let sel = selected
      if (e.shiftKey) sel = selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id]
      else if (!selected.includes(id)) sel = [id]
      if (sel !== selected) setSelected(sel)
      if (props.editingId) props.setEditingId(null)
      // Moving a frame moves what's in it: pick those up now, at the start,
      // so dragging a frame over a card doesn't collect it on the way.
      const moving = new Set(sel.includes(id) ? sel : [id])
      for (const f of doc.items) {
        if (f.type !== 'frame' || !moving.has(f.id)) continue
        for (const it of doc.items) if (it.id !== f.id && it.type !== 'frame' && inside(it, f)) moving.add(it.id)
      }
      const origin = new Map<string, { x: number; y: number }>()
      for (const it of doc.items) if (moving.has(it.id)) origin.set(it.id, { x: it.x, y: it.y })
      gesture.current = { mode: 'drag', startX: w.x, startY: w.y, moved: false, origin, primary: id, clickedId: id, shift: e.shiftKey }
      return
    }

    if (e.shiftKey) {
      gesture.current = { mode: 'marquee', x0: w.x, y0: w.y }
      setMarquee({ x: w.x, y: w.y, w: 0, h: 0 })
      return
    }
    gesture.current = { mode: 'pan', startX: e.clientX, startY: e.clientY, cam: camera, moved: false }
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
        if (Math.hypot(dx * camera.zoom, dy * camera.zoom) < 3) return
        g.moved = true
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
    if (!g) return
    if (g.mode === 'drag') {
      if (g.moved) props.endGesture()
      else if (!g.shift && selected.length > 1) setSelected([g.clickedId])
    } else if (g.mode === 'resize') {
      props.endGesture()
    } else if (g.mode === 'pan' && !g.moved) {
      setSelected([])
      props.setEditingId(null)
    } else if (g.mode === 'marquee') {
      setMarquee(null)
    }
  }

  function onDoubleClick(e: React.MouseEvent) {
    const target = e.target as HTMLElement
    if (target.closest('textarea, input, a, button')) return
    const itemEl = target.closest<HTMLElement>('[data-item-id]')
    if (itemEl) {
      const item = doc.items.find((i) => i.id === itemEl.dataset.itemId)
      if (item && (item.type === 'note' || item.type === 'text')) props.setEditingId(item.id)
      return
    }
    const w = toWorld(e.clientX, e.clientY)
    props.onCreateNote(snap ? snapTo(w.x - 100) : w.x - 100, snap ? snapTo(w.y - 80) : w.y - 80)
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault()
    setDropping(false)
    const w = toWorld(e.clientX, e.clientY)
    const files = Array.from(e.dataTransfer.files)
    if (files.length) return props.onDropFiles(files, w.x, w.y)
    const url = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain')
    if (url && /^https?:\/\//.test(url.trim())) props.onDropUrl(url.trim().split('\n')[0], w.x, w.y)
  }

  // Frames underneath everything else, then by z.
  const ordered = [...doc.items].sort((a, b) => (a.type === 'frame' ? 0 : 1) - (b.type === 'frame' ? 0 : 1) || a.z - b.z)
  const single = selected.length === 1 ? selected[0] : null

  return (
    <div
      ref={ref}
      className={`pl-canvas${dropping ? ' is-dropping' : ''}`}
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
            showHandle={single === item.id}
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
      {doc.items.length === 0 && (
        <div className="pl-empty">
          <p className="pl-empty-title">An empty board</p>
          <p>Drop images or links here, paste a screenshot, or double-click for a note.</p>
        </div>
      )}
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

// Memoised on the item object: a drag replaces only the items it moves, so
// the rest of the board doesn't re-render sixty times a second.
const ItemView = memo(function ItemView({ item, asset, selected, showHandle, editing, number, done, status, comments, update, stopEditing }: ItemProps) {
  const style: React.CSSProperties = { left: item.x, top: item.y, width: item.w, height: item.h, zIndex: item.type === 'frame' ? 0 : item.z + 1 }
  const cls = `pl-item pl-${item.type}${selected ? ' is-selected' : ''}`

  function setText(text: string) {
    update((d) => ({ ...d, items: d.items.map((i) => (i.id === item.id ? ({ ...i, text } as PlanItem) : i)) }), { coalesce: `text:${item.id}` })
  }

  let body: React.ReactNode = null
  switch (item.type) {
    case 'note':
      body = editing
        ? <textarea className="pl-note-edit" autoFocus defaultValue={item.text} onChange={(e) => setText(e.target.value)} onBlur={stopEditing} onKeyDown={(e) => { if (e.key === 'Escape') stopEditing() }} />
        : <div className="pl-note-text">{item.text || <span className="pl-placeholder">Double-click to write</span>}</div>
      style.background = item.color
      break
    case 'text':
      body = editing
        ? <textarea className="pl-text-edit" autoFocus defaultValue={item.text} style={{ fontSize: item.size }} onChange={(e) => setText(e.target.value)} onBlur={stopEditing} onKeyDown={(e) => { if (e.key === 'Escape') stopEditing() }} />
        : <div className="pl-text-body" style={{ fontSize: item.size }}>{item.text || <span className="pl-placeholder">Text</span>}</div>
      break
    case 'image':
      body = (
        <>
          {asset?.url ? <img src={asset.url} alt={asset.name} draggable={false} /> : <div className="pl-missing"><ImageIcon className="w-5 h-5" /></div>}
          {item.caption && <div className="pl-caption">{item.caption}</div>}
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
            <span className="pl-link-title">{item.title}</span>
            {item.note && <span className="pl-link-note">{item.note}</span>}
          </div>
          <a className="pl-link-open" href={linkWithStart(item.url, item.start)} target="_blank" rel="noreferrer" title="Open" onPointerDown={(e) => e.stopPropagation()}>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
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
      body = <div className="pl-frame-label" style={{ background: item.color }}>{item.label || 'Frame'}</div>
      break
    case 'shot':
      body = <ShotCard shot={item} asset={asset} number={number} done={done} comments={comments} />
      break
    case 'idea':
      body = <IdeaCard idea={item} asset={asset} status={status} comments={comments} />
      break
  }

  return (
    <div className={cls} style={style} data-item-id={item.id}>
      {body}
      {showHandle && !editing && <div className="pl-handle" data-handle />}
    </div>
  )
})

function ShotCard({ shot, asset, number, done, comments }: { shot: ShotItem; asset?: BoardAsset; number: number; done: boolean; comments: number }) {
  return (
    <>
      <div className="pl-shot-frame">
        {asset?.url ? <img src={asset.url} alt="" draggable={false} /> : <ImageIcon className="w-6 h-6" />}
        <span className="pl-shot-no">{number}</span>
        {done && <span className="pl-shot-done"><Check className="w-3.5 h-3.5" /></span>}
      </div>
      <div className="pl-shot-body">
        <div className="pl-shot-title">{shot.title || <span className="pl-placeholder">Untitled shot</span>}</div>
        <div className="pl-shot-tags">
          <span>{shot.shotSize}</span>
          {shot.movement && <span>{shot.movement}</span>}
          {shot.lens && <span>{shot.lens}</span>}
          <span>{formatDuration(shot.duration)}</span>
        </div>
        {shot.audio && <div className="pl-shot-audio">♪ {shot.audio}</div>}
        {shot.location && <div className="pl-shot-loc">{shot.location}</div>}
        {comments > 0 && <div className="pl-comment-count"><MessageSquare className="w-3 h-3" /> {comments}</div>}
      </div>
    </>
  )
}

function IdeaCard({ idea, asset, status, comments }: { idea: IdeaItem; asset?: BoardAsset; status?: IdeaStatus; comments: number }) {
  return (
    <>
      {asset?.url && <div className="pl-idea-img"><img src={asset.url} alt="" draggable={false} /></div>}
      <div className="pl-idea-body">
        <div className="pl-idea-top">
          <span className="pl-idea-format">{idea.format}</span>
          {status && <span className={`pl-idea-status is-${status.status}`}>{status.status === 'approved' ? 'Approved' : 'Changes asked'}</span>}
        </div>
        <div className="pl-idea-title">{idea.title || <span className="pl-placeholder">New idea</span>}</div>
        {idea.hook && <div className="pl-idea-hook">“{idea.hook}”</div>}
        {idea.notes && <div className="pl-idea-notes">{idea.notes}</div>}
        {comments > 0 && <div className="pl-comment-count"><MessageSquare className="w-3 h-3" /> {comments}</div>}
      </div>
    </>
  )
}
