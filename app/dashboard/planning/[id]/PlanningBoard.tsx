'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  ArrowLeft, StickyNote, Type, ImagePlus, Link2, Frame, Clapperboard, Lightbulb, Grid3x3, Undo2, Redo2,
  Minus, Plus, Maximize, Users, Wand2, Sparkles, Trash2, Check, X, Loader2, ExternalLink, AlertTriangle,
} from 'lucide-react'
import {
  type PlanDoc, type PlanItem, type ShotItem, type IdeaItem, type IdeaStatus,
  blankShot, blankIdea, newId, tidyLayout, NOTE_COLORS, FRAME_COLORS, providerOf, startFromUrl, shotNumbers,
  shotsInOrder, ideasInOrder, formatDuration, runningTime, SHOT_W, SHOT_H, IDEA_W, IDEA_H, SHOT_SIZES, MOVEMENTS, IDEA_FORMATS,
} from '@/lib/planning'
import { useToast } from '@/components/Toast'
import ConfirmSheet, { type ConfirmSpec } from '@/components/ConfirmSheet'
import { useMediaQuery } from '@/lib/useMediaQuery'
import PlanCanvas, { GRID, type Camera, type UpdateFn } from './PlanCanvas'
import CardDetails from './CardDetails'
import ScriptView from './ScriptView'
import ShotListView from './ShotListView'
import IdeasView from './IdeasView'
import CommentThread from './CommentThread'
import { uploadBoardImage, isImageFile, extractPalette, type BoardAsset } from '../upload'
import type { BoardData, PlanComment } from './types'

type View = 'canvas' | 'script' | 'shots' | 'ideas'
type SaveState = 'saved' | 'saving' | 'error' | 'conflict'

const isTyping = (el: Element | null) => !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || (el as HTMLElement).isContentEditable)

export default function PlanningBoard({ board }: { board: BoardData }) {
  const router = useRouter()
  const toast = useToast()
  const isPhone = useMediaQuery('(max-width: 768px)')
  const [confirmSpec, setConfirm] = useState<ConfirmSpec | null>(null)

  // ── The document, its undo history and autosave ──────────────────────
  const [doc, setDoc] = useState<PlanDoc>(board.doc)
  const [title, setTitle] = useState(board.title)
  const docRef = useRef(doc)
  const titleRef = useRef(title)
  const hist = useRef({ past: [] as PlanDoc[], future: [] as PlanDoc[], lastKey: '', lastAt: 0 })
  const gestureStart = useRef<PlanDoc | null>(null)
  const [histLen, setHistLen] = useState({ past: 0, future: 0 })
  const syncHist = useCallback(() => setHistLen({ past: hist.current.past.length, future: hist.current.future.length }), [])

  const [saveState, setSaveState] = useState<SaveState>('saved')
  const version = useRef(board.version)
  const dirty = useRef(false)
  const saving = useRef(false)
  const conflicted = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const flushRef = useRef<() => Promise<void>>(async () => {})

  const later = useCallback((ms: number) => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => { timer.current = null; flushRef.current() }, ms)
  }, [])

  const flush = useCallback(async () => {
    if (saving.current || !dirty.current || conflicted.current) return
    saving.current = true
    dirty.current = false
    setSaveState('saving')
    try {
      const res = await fetch(`/api/planning/boards/${board.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ doc: docRef.current, title: titleRef.current, version: version.current }),
      })
      if (res.status === 409) {
        conflicted.current = true
        dirty.current = true
        setSaveState('conflict')
        return
      }
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || 'Save failed')
      version.current = json.version
      setSaveState(dirty.current ? 'saving' : 'saved')
    } catch {
      dirty.current = true
      setSaveState('error')
      later(5000)
      return
    } finally {
      saving.current = false
    }
    // Edits made while that save was in flight.
    if (dirty.current) later(400)
  }, [board.id, later])
  useEffect(() => { flushRef.current = flush }, [flush])

  // Every change to the document or the title lands here: save 0.8s after
  // the last one.
  const markDirty = useCallback(() => {
    dirty.current = true
    if (conflicted.current) return
    setSaveState('saving')
    later(800)
  }, [later])

  const update: UpdateFn = useCallback((fn, opts) => {
    const prev = docRef.current
    const next = fn(prev)
    if (next === prev) return
    if (opts?.history !== false) {
      const h = hist.current
      const now = Date.now()
      // Typing in one field is one undo step, not one per key.
      const coalesced = !!opts?.coalesce && opts.coalesce === h.lastKey && now - h.lastAt < 1500
      if (!coalesced) {
        h.past.push(prev)
        if (h.past.length > 200) h.past.shift()
      }
      h.lastKey = opts?.coalesce ?? ''
      h.lastAt = now
      h.future = []
      syncHist()
    }
    docRef.current = next
    setDoc(next)
    markDirty()
  }, [markDirty, syncHist])

  const beginGesture = useCallback(() => { gestureStart.current = docRef.current }, [])
  const endGesture = useCallback(() => {
    const start = gestureStart.current
    gestureStart.current = null
    if (!start || start === docRef.current) return
    hist.current.past.push(start)
    hist.current.future = []
    hist.current.lastKey = ''
    syncHist()
  }, [syncHist])

  const undo = useCallback(() => {
    const h = hist.current
    const p = h.past.pop()
    if (!p) return
    h.future.push(docRef.current)
    h.lastKey = ''
    docRef.current = p
    setDoc(p)
    syncHist()
    markDirty()
  }, [markDirty, syncHist])
  const redo = useCallback(() => {
    const h = hist.current
    const n = h.future.pop()
    if (!n) return
    h.past.push(docRef.current)
    h.lastKey = ''
    docRef.current = n
    setDoc(n)
    syncHist()
    markDirty()
  }, [markDirty, syncHist])

  // Leaving with a save still pending: send it on the way out.
  useEffect(() => {
    function onHide() {
      if (!dirty.current) return
      fetch(`/api/planning/boards/${board.id}`, {
        method: 'PUT',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ doc: docRef.current, title: titleRef.current, version: version.current }),
      })
        // Back from the bfcache, the page carries on: keep its version in step.
        .then((r) => r.json()).then((j) => { if (typeof j.version === 'number') version.current = j.version }).catch(() => {})
      dirty.current = false
    }
    window.addEventListener('pagehide', onHide)
    return () => { window.removeEventListener('pagehide', onHide); onHide() }
  }, [board.id])

  // ── Everything else on the board ──────────────────────────────────────
  const [assets, setAssets] = useState<Record<string, BoardAsset>>(() => Object.fromEntries(board.assets.map((a) => [a.id, a])))
  const [shotDone, setShotDone] = useState(board.shotDone)
  const [comments, setComments] = useState<PlanComment[]>(board.comments)
  const [sharedAt, setSharedAt] = useState(board.sharedAt)
  const [approval, setApproval] = useState(board.approval)
  const ideaStatus: Record<string, IdeaStatus> = board.ideaStatus

  const [view, setView] = useState<View | null>(null)
  const activeView: View = view ?? (isPhone && board.kind === 'film' ? 'shots' : 'canvas')
  const [selected, setSelected] = useState<string[]>([])
  const [editingId, setEditingId] = useState<string | null>(null)
  const [snap, setSnap] = useState(true)
  const [camera, setCamera] = useState<Camera>({ x: 80, y: 80, zoom: 0.6 })
  const [uploading, setUploading] = useState(0)
  const [panel, setPanel] = useState<'client' | 'draft' | 'link' | null>(null)
  const stage = useRef<HTMLDivElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const numbers = useMemo(() => shotNumbers(doc), [doc])
  const commentCounts = useMemo(() => {
    const m: Record<string, number> = {}
    for (const c of comments) if (c.itemId && c.author === 'client') m[c.itemId] = (m[c.itemId] ?? 0) + 1
    return m
  }, [comments])
  const clientComments = comments.filter((c) => c.author === 'client').length

  const camKey = `plan-cam:${board.id}`
  const fit = useCallback(() => {
    const el = stage.current
    const items = docRef.current.items
    if (!el) return
    const r = el.getBoundingClientRect()
    if (!items.length) { setCamera({ x: r.width / 2 - 200, y: r.height / 2 - 150, zoom: 1 }); return }
    const minX = Math.min(...items.map((i) => i.x)), minY = Math.min(...items.map((i) => i.y))
    const maxX = Math.max(...items.map((i) => i.x + i.w)), maxY = Math.max(...items.map((i) => i.y + i.h))
    // Clear of the top edge's frame labels and the toolbar along the bottom.
    const pad = 60, top = 50, bottom = 110
    const zoom = Math.min(1, Math.max(0.1, Math.min((r.width - pad * 2) / (maxX - minX || 1), (r.height - top - bottom) / (maxY - minY || 1))))
    setCamera({ zoom, x: (r.width - (maxX - minX) * zoom) / 2 - minX * zoom, y: top + (r.height - top - bottom - (maxY - minY) * zoom) / 2 - minY * zoom })
  }, [])

  // Come back to where you were on this board, or see all of it the first time.
  const onCanvas = activeView === 'canvas'
  useEffect(() => {
    if (!onCanvas) return
    // After layout, so fit() measures the stage at its real size.
    const raf = requestAnimationFrame(() => {
      try {
        const saved = JSON.parse(localStorage.getItem(camKey) || 'null')
        if (saved && typeof saved.zoom === 'number') { setCamera(saved); return }
      } catch { /* fall through */ }
      fit()
    })
    return () => cancelAnimationFrame(raf)
  }, [onCanvas, camKey, fit])
  useEffect(() => {
    const t = setTimeout(() => { try { localStorage.setItem(camKey, JSON.stringify(camera)) } catch { /* private mode */ } }, 300)
    return () => clearTimeout(t)
  }, [camera, camKey])

  function centreOfView(): { x: number; y: number } {
    const el = stage.current
    if (!el || activeView !== 'canvas') {
      // Off the canvas: put new cards to the right of everything already there.
      const items = docRef.current.items
      return items.length ? { x: Math.max(...items.map((i) => i.x + i.w)) + 60, y: Math.min(...items.map((i) => i.y)) } : { x: 0, y: 0 }
    }
    const r = el.getBoundingClientRect()
    return { x: (r.width / 2 - camera.x) / camera.zoom, y: (r.height / 2 - camera.y) / camera.zoom }
  }
  const topZ = () => docRef.current.items.reduce((m, i) => Math.max(m, i.z), 0) + 1
  const snapV = (v: number) => (snap ? Math.round(v / GRID) * GRID : v)

  function add(item: PlanItem, select = true) {
    update((d) => ({ ...d, items: [...d.items, item] }))
    if (select) setSelected([item.id])
    return item
  }

  function addNote(x?: number, y?: number) {
    const c = x === undefined ? centreOfView() : { x, y: y! }
    const item = add({ id: newId(), type: 'note', text: '', color: NOTE_COLORS[0], x: snapV(c.x - (x === undefined ? 100 : 0)), y: snapV(c.y - (x === undefined ? 80 : 0)), w: 200, h: 160, z: topZ() })
    setEditingId(item.id)
  }
  function addText() {
    const c = centreOfView()
    const item = add({ id: newId(), type: 'text', text: '', size: 36, x: snapV(c.x - 160), y: snapV(c.y - 30), w: 320, h: 60, z: topZ() })
    setEditingId(item.id)
  }
  function addFrame() {
    const c = centreOfView()
    add({ id: newId(), type: 'frame', label: 'Frame', color: FRAME_COLORS[0], x: snapV(c.x - 300), y: snapV(c.y - 200), w: 600, h: 400, z: 0 })
  }
  function addShot() {
    const shots = shotsInOrder(docRef.current)
    const last = shots[shots.length - 1]
    const c = activeView === 'canvas' ? centreOfView() : last ? { x: last.x + SHOT_W + 30 + SHOT_W / 2, y: last.y + SHOT_H / 2 } : centreOfView()
    const order = (last?.order ?? -1) + 1
    add(blankShot(order, snapV(c.x - SHOT_W / 2), snapV(c.y - SHOT_H / 2), topZ()))
  }
  function addIdea() {
    const ideas = ideasInOrder(docRef.current)
    const last = ideas[ideas.length - 1]
    const c = activeView === 'canvas' ? centreOfView() : last ? { x: last.x + IDEA_W + 30 + IDEA_W / 2, y: last.y + IDEA_H / 2 } : centreOfView()
    add(blankIdea((last?.order ?? -1) + 1, snapV(c.x - IDEA_W / 2), snapV(c.y - IDEA_H / 2), topZ()))
  }

  async function addLink(url: string, at?: { x: number; y: number }) {
    const c = at ?? centreOfView()
    const id = newId()
    add({ id, type: 'link', url, title: url, provider: providerOf(url), thumb: null, start: startFromUrl(url), x: snapV(c.x - 140), y: snapV(c.y - 110), w: 280, h: 220, z: topZ() })
    try {
      const res = await fetch(`/api/planning/link-preview?url=${encodeURIComponent(url)}`)
      const p = await res.json()
      if (res.ok) update((d) => ({ ...d, items: d.items.map((i) => (i.id === id && i.type === 'link' ? { ...i, title: p.title || i.title, thumb: p.thumb ?? null, provider: p.provider || i.provider } : i)) }), { history: false })
    } catch { /* the card still works with the bare link */ }
  }

  async function addImages(files: File[], at?: { x: number; y: number }) {
    const images = files.filter(isImageFile)
    if (!images.length) { toast({ tone: 'error', title: 'Only images can go on the board' }); return }
    const origin = at ?? centreOfView()
    setUploading((n) => n + images.length)
    let next = 0
    let placed = 0
    let failed = 0
    let lastError = ''
    await Promise.all(Array.from({ length: Math.min(3, images.length) }, async () => {
      while (next < images.length) {
        const file = images[next++]
        try {
          const { asset, colors } = await uploadBoardImage(board.id, file)
          setAssets((a) => ({ ...a, [asset.id]: asset }))
          const w = 320
          const h = asset.width && asset.height ? Math.round((w * asset.height) / asset.width) : 240
          const col = placed % 4
          const row = Math.floor(placed / 4)
          placed++
          add({ id: newId(), type: 'image', assetId: asset.id, colors, x: snapV(origin.x - 160 + col * (w + 20)), y: snapV(origin.y - 120 + row * 280), w, h, z: topZ() }, images.length === 1)
        } catch (err) {
          failed++
          lastError = err instanceof Error ? err.message : String(err)
        }
        setUploading((n) => n - 1)
      }
    }))
    if (failed) toast({ tone: 'error', title: `${failed} image${failed === 1 ? '' : 's'} didn't upload`, detail: lastError || 'Try those again.' })
  }

  async function uploadFor(itemId: string, field: 'frameAssetId' | 'assetId', file: File) {
    setUploading((n) => n + 1)
    try {
      const { asset } = await uploadBoardImage(board.id, file)
      setAssets((a) => ({ ...a, [asset.id]: asset }))
      update((d) => ({ ...d, items: d.items.map((i) => (i.id === itemId ? ({ ...i, [field]: asset.id } as PlanItem) : i)) }))
    } catch (err) {
      toast({ tone: 'error', title: "That image didn't upload", detail: err instanceof Error ? err.message : undefined })
    } finally {
      setUploading((n) => n - 1)
    }
  }

  // A picture for a shot or idea card: dropped on it, or chosen from the
  // card's bar (which opens the file picker for that card).
  const pictureFor = useRef<string | null>(null)
  const pictureInput = useRef<HTMLInputElement>(null)
  function onPictureFor(itemId: string, file?: File) {
    const it = docRef.current.items.find((i) => i.id === itemId)
    if (!it || (it.type !== 'shot' && it.type !== 'idea')) return
    if (file) { uploadFor(itemId, it.type === 'shot' ? 'frameAssetId' : 'assetId', file); return }
    pictureFor.current = itemId
    pictureInput.current?.click()
  }

  function tidyUp() {
    const before = docRef.current.items
    if (!before.length) return
    setEditingId(null)
    update((d) => ({ ...d, items: tidyLayout(d.items, GRID) }))
    requestAnimationFrame(fit)
    toast({ tone: 'success', title: 'Tidied up', detail: '⌘Z puts it back the way it was.' })
  }

  async function makePalette(item: PlanItem) {
    if (item.type !== 'image') return
    let colors = item.colors ?? []
    if (!colors.length && assets[item.assetId]?.url) {
      // Older images: read the colours off the picture now. Needs the bucket
      // to send CORS headers on GET; if it doesn't, say so.
      colors = await new Promise<string[]>((resolve) => {
        const img = new Image()
        img.crossOrigin = 'anonymous'
        img.onload = () => resolve(extractPalette(img))
        img.onerror = () => resolve([])
        img.src = assets[item.assetId].url!
      })
    }
    if (!colors.length) { toast({ tone: 'error', title: "Couldn't read the colours from that image" }); return }
    add({ id: newId(), type: 'palette', colors, x: item.x, y: item.y + item.h + 20, w: Math.max(260, colors.length * 64), h: 110, z: topZ() })
  }

  function deleteSelected() {
    if (!selected.length) return
    const gone = new Set(selected)
    update((d) => ({ ...d, items: d.items.filter((i) => !gone.has(i.id)), script: d.script.map((r) => ({ ...r, shotIds: r.shotIds.filter((s) => !gone.has(s)) })) }))
    setSelected([])
    setEditingId(null)
  }

  function duplicateSelected() {
    if (!selected.length) return
    const sel = new Set(selected)
    let z = topZ()
    let order = Math.max(-1, ...docRef.current.items.map((i) => ('order' in i ? i.order : -1))) + 1
    const copies = docRef.current.items.filter((i) => sel.has(i.id)).map((i) => ({ ...i, id: newId(), x: i.x + GRID * 2, y: i.y + GRID * 2, z: i.type === 'frame' ? 0 : z++, ...('order' in i ? { order: order++ } : {}) }) as PlanItem)
    update((d) => ({ ...d, items: [...d.items, ...copies] }))
    setSelected(copies.map((c) => c.id))
  }

  function restack(dir: 1 | -1) {
    const items = docRef.current.items
    const z = dir === 1 ? Math.max(...items.map((i) => i.z)) + 1 : Math.min(...items.filter((i) => i.type !== 'frame').map((i) => i.z)) - 1
    update((d) => ({ ...d, items: d.items.map((i) => (selected.includes(i.id) && i.type !== 'frame' ? { ...i, z } : i)) }))
  }

  function zoomBy(k: number) {
    const el = stage.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const px = r.width / 2, py = r.height / 2
    setCamera((c) => {
      const zoom = Math.min(3, Math.max(0.1, c.zoom * k))
      const f = zoom / c.zoom
      return { zoom, x: px - (px - c.x) * f, y: py - (py - c.y) * f }
    })
  }

  // ── Keyboard, paste ───────────────────────────────────────────────────
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (isTyping(document.activeElement)) return
      const mod = e.metaKey || e.ctrlKey
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return }
      if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return }
      if (activeView !== 'canvas') return
      if ((e.key === 'Delete' || e.key === 'Backspace') && selected.length) { e.preventDefault(); deleteSelected(); return }
      if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateSelected(); return }
      if (mod && e.key === '0') { e.preventDefault(); fit(); return }
      if (mod && (e.key === '=' || e.key === '+')) { e.preventDefault(); zoomBy(1.2); return }
      if (mod && e.key === '-') { e.preventDefault(); zoomBy(1 / 1.2); return }
      if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); setSelected(docRef.current.items.map((i) => i.id)); return }
      if (e.key === 'Escape') { setSelected([]); setEditingId(null); setPanel(null); return }
      if (e.key === 'Enter' && selected.length === 1) {
        const it = docRef.current.items.find((i) => i.id === selected[0])
        if (it && it.type !== 'palette') { e.preventDefault(); setEditingId(it.id) }
        return
      }
      const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
      if (arrows[e.key] && selected.length) {
        e.preventDefault()
        const step = e.shiftKey ? GRID * 5 : snap ? GRID : 1
        const [dx, dy] = arrows[e.key]
        update((d) => ({ ...d, items: d.items.map((i) => (selected.includes(i.id) ? { ...i, x: i.x + dx * step, y: i.y + dy * step } : i)) }), { coalesce: `nudge:${selected.join()}` })
        return
      }
      if (!mod && !e.altKey) {
        const k = e.key.toLowerCase()
        if (k === 'n') { e.preventDefault(); addNote() }
        else if (k === 't') { e.preventDefault(); addText() }
        else if (k === 'f') { e.preventDefault(); addFrame() }
        else if (k === 's' && board.kind === 'film') { e.preventDefault(); addShot() }
        else if (k === 'i') { e.preventDefault(); addIdea() }
        else if (k === 'g') { e.preventDefault(); setSnap((v) => !v) }
        else if (k === 'o') { e.preventDefault(); tidyUp() }
        else if (e.key === ']' && selected.length) { e.preventDefault(); restack(1) }
        else if (e.key === '[' && selected.length) { e.preventDefault(); restack(-1) }
      }
    }
    function onPaste(e: ClipboardEvent) {
      if (activeView !== 'canvas' || isTyping(document.activeElement)) return
      const files = Array.from(e.clipboardData?.files ?? [])
      if (files.length) { e.preventDefault(); addImages(files); return }
      const text = e.clipboardData?.getData('text/plain')?.trim()
      if (!text) return
      e.preventDefault()
      if (/^https?:\/\/\S+$/.test(text)) addLink(text)
      else {
        const c = centreOfView()
        add({ id: newId(), type: 'note', text, color: NOTE_COLORS[0], x: snapV(c.x - 100), y: snapV(c.y - 80), w: 200, h: 160, z: topZ() })
      }
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('paste', onPaste)
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('paste', onPaste) }
  })

  // ── Shot ticks, comments, sharing ─────────────────────────────────────
  async function toggleDone(id: string, done: boolean) {
    setShotDone((s) => { const n = { ...s }; if (done) n[id] = new Date().toISOString(); else delete n[id]; return n })
    const res = await fetch(`/api/planning/boards/${board.id}/shots`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shotId: id, done }) }).catch(() => null)
    if (res?.ok) setShotDone((await res.json()).shotDone)
    else toast({ tone: 'error', title: "That tick didn't save", detail: 'Check the connection and tap it again.' })
  }

  async function reply(itemId: string | null, body: string) {
    const res = await fetch(`/api/planning/boards/${board.id}/comments`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ itemId, body }) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { toast({ tone: 'error', title: json.error || "That comment didn't send" }); throw new Error('failed') }
    setComments((c) => [...c, json.comment])
  }

  const [emailOnShare, setEmailOnShare] = useState(true)
  const [sharing, setSharing] = useState(false)
  async function setShared(shared: boolean) {
    setSharing(true)
    try {
      if (dirty.current) await flush()
      const res = await fetch(`/api/planning/boards/${board.id}/share`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shared, email: emailOnShare }) })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      setSharedAt(json.sharedAt)
      setApproval(json.approval)
      toast({ tone: 'success', title: shared ? `On ${board.client?.name ?? 'the client'}'s portal${json.emailed ? ', and emailed' : ''}` : 'Taken off their portal' })
    } catch {
      toast({ tone: 'error', title: "Couldn't change that" })
    } finally {
      setSharing(false)
    }
  }

  function askDeleteBoard() {
    setConfirm({
      title: 'Delete this board?',
      body: 'Every card, the script, the shot list and the images on it go. If it is on the client\'s portal it comes off.',
      confirmLabel: 'Delete board',
      destructive: true,
      onConfirm: async () => {
        dirty.current = false
        await fetch(`/api/planning/boards/${board.id}`, { method: 'DELETE' })
        router.push('/dashboard/planning')
      },
    })
  }

  // ── Tui's draft ───────────────────────────────────────────────────────
  const [brief, setBrief] = useState('')
  const [drafting, setDrafting] = useState(false)
  async function draft() {
    setDrafting(true)
    try {
      const res = await fetch(`/api/planning/boards/${board.id}/draft`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ brief }) })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error)
      applyDraft(json)
      setPanel(null)
      setBrief('')
    } catch (e) {
      toast({ tone: 'error', title: 'Tui couldn\'t write a draft', detail: e instanceof Error ? e.message : undefined })
    } finally {
      setDrafting(false)
    }
  }

  // The draft lands in its own frame to the right of the board, so nothing
  // already there moves, and it's one undo to take it all back.
  function applyDraft(json: { shots?: Partial<ShotItem & { duration: number }>[]; script?: { visual: string; audio: string; shots?: number[] }[]; ideas?: Partial<IdeaItem>[] }) {
    const items = docRef.current.items
    const x0 = items.length ? Math.max(...items.map((i) => i.x + i.w)) + 120 : 0
    const y0 = items.length ? Math.min(...items.map((i) => i.y)) : 0
    let z = topZ()
    const out: PlanItem[] = []
    const perRow = 5
    if (board.kind === 'ideas') {
      const list = (json.ideas ?? []).slice(0, 12)
      const start = Math.max(-1, ...ideasInOrder(docRef.current).map((i) => i.order)) + 1
      const rows = Math.ceil(list.length / perRow)
      out.push({ id: newId(), type: 'frame', label: "Tui's ideas", color: FRAME_COLORS[4], x: x0, y: y0, w: Math.min(list.length, perRow) * (IDEA_W + 30) + 50, h: rows * (IDEA_H + 30) + 90, z: 0 })
      list.forEach((idea, i) => out.push(blankIdea(start + i, x0 + 40 + (i % perRow) * (IDEA_W + 30), y0 + 70 + Math.floor(i / perRow) * (IDEA_H + 30), z++, {
        title: String(idea.title ?? ''), format: IDEA_FORMATS.includes(String(idea.format)) ? String(idea.format) : 'Reel', hook: String(idea.hook ?? ''), notes: String(idea.notes ?? ''),
      })))
      update((d) => ({ ...d, items: [...d.items, ...out] }))
    } else {
      const list = (json.shots ?? []).slice(0, 40)
      const start = Math.max(-1, ...shotsInOrder(docRef.current).map((s) => s.order)) + 1
      const rows = Math.ceil(list.length / perRow)
      out.push({ id: newId(), type: 'frame', label: "Tui's draft", color: FRAME_COLORS[4], x: x0, y: y0, w: Math.min(list.length, perRow) * (SHOT_W + 30) + 50, h: rows * (SHOT_H + 30) + 90, z: 0 })
      const sizes = SHOT_SIZES.map((s) => s.value)
      const shots = list.map((s, i) => blankShot(start + i, x0 + 40 + (i % perRow) * (SHOT_W + 30), y0 + 70 + Math.floor(i / perRow) * (SHOT_H + 30), z++, {
        title: String(s.title ?? ''), shotSize: sizes.includes(String(s.shotSize)) ? String(s.shotSize) : 'MS', movement: MOVEMENTS.includes(String(s.movement)) ? String(s.movement) : 'Static',
        lens: String(s.lens ?? ''), duration: Math.max(1, Math.round(Number(s.duration) || 3)), audio: String(s.audio ?? ''), location: String(s.location ?? ''), notes: String(s.notes ?? ''),
      }))
      out.push(...shots)
      const script = (json.script ?? []).map((r) => ({ id: newId(), visual: String(r.visual ?? ''), audio: String(r.audio ?? ''), shotIds: (r.shots ?? []).map((n) => shots[n - 1]?.id).filter(Boolean) as string[] }))
      update((d) => ({ ...d, items: [...d.items, ...out], script: [...d.script, ...script] }))
    }
    toast({ tone: 'success', title: board.kind === 'ideas' ? `${out.length - 1} ideas added` : `${out.length - 1} shots added`, detail: 'In a new frame on the right. ⌘Z takes it back.' })
    if (activeView === 'canvas') setTimeout(fit, 50)
  }

  const [linkText, setLinkText] = useState('')
  const canUndo = histLen.past > 0
  const canRedo = histLen.future > 0
  const views: { id: View; label: string }[] = board.kind === 'ideas'
    ? [{ id: 'canvas', label: 'Board' }, { id: 'ideas', label: 'Ideas' }]
    : [{ id: 'canvas', label: 'Canvas' }, { id: 'script', label: 'Script' }, { id: 'shots', label: 'Shot list' }]

  return (
    <div className="pl-root">
      <header className="pl-top">
        <Link href="/dashboard/planning" className="pl-icon-btn" aria-label="All boards"><ArrowLeft className="w-4 h-4" /></Link>
        <div className="pl-top-title">
          <input className="pl-title-input" value={title} onChange={(e) => { setTitle(e.target.value); titleRef.current = e.target.value; markDirty() }} aria-label="Board name" />
          <Link href={`/dashboard/jobs/${board.job.id}`} className="pl-top-sub">{board.client?.name ? `${board.client.name} · ` : ''}{board.job.name}</Link>
        </div>
        <nav className="pl-views" role="tablist" aria-label="Board views">
          {views.map((v) => (
            <button key={v.id} type="button" role="tab" aria-selected={activeView === v.id} className={activeView === v.id ? 'is-on' : ''} onClick={() => { setView(v.id); setEditingId(null) }}>{v.label}</button>
          ))}
        </nav>
        <div className="pl-top-right">
          {board.kind === 'film' && <span className="pl-runtime-chip" title="Running time">{formatDuration(runningTime(doc))}</span>}
          <SaveBadge state={saveState} />
          <button type="button" className={`pl-btn${panel === 'draft' ? ' is-on' : ''}`} onClick={() => setPanel(panel === 'draft' ? null : 'draft')}><Sparkles className="w-4 h-4" /><span className="pl-hide-sm">Draft with Tui</span></button>
          <button type="button" className={`pl-btn${panel === 'client' ? ' is-on' : ''}`} onClick={() => setPanel(panel === 'client' ? null : 'client')}>
            <Users className="w-4 h-4" /><span className="pl-hide-sm">{sharedAt ? (approval === 'approved' ? 'Approved' : approval === 'changes' ? 'Changes asked' : 'Shared') : 'Share'}</span>
            {clientComments > 0 && <span className="pl-badge">{clientComments}</span>}
          </button>
        </div>
      </header>

      {saveState === 'conflict' && (
        <div className="pl-banner">
          <AlertTriangle className="w-4 h-4" /> This board was changed in another tab or on your phone. Your latest edits here haven&apos;t saved.
          <button type="button" className="pl-btn" onClick={() => { dirty.current = false; window.location.reload() }}>Reload the board</button>
        </div>
      )}

      <div className="pl-body">
        <div className="pl-main" ref={stage}>
          {activeView === 'canvas' && (
            <>
              <PlanCanvas
                doc={doc} assets={assets} selected={selected} setSelected={setSelected} update={update}
                beginGesture={beginGesture} endGesture={endGesture} camera={camera} setCamera={setCamera} snap={snap}
                editingId={editingId} setEditingId={setEditingId}
                onCreateNote={(x, y) => addNote(x, y)}
                onDropFiles={(files, x, y) => addImages(files, { x, y })}
                onDropUrl={(url, x, y) => addLink(url, { x, y })}
                onPictureFor={onPictureFor} onMakePalette={makePalette} onDuplicate={duplicateSelected} onDelete={deleteSelected}
                shotNumbers={numbers} shotDone={shotDone} ideaStatus={ideaStatus} commentCounts={commentCounts}
              />
              <div className="pl-toolbar" role="toolbar" aria-label="Add to the board">
                <ToolBtn icon={<StickyNote className="w-4 h-4" />} label="Note" keyHint="N" onClick={() => addNote()} />
                <ToolBtn icon={<Type className="w-4 h-4" />} label="Text" keyHint="T" onClick={addText} />
                <ToolBtn icon={<ImagePlus className="w-4 h-4" />} label="Images" onClick={() => fileInput.current?.click()} />
                <ToolBtn icon={<Link2 className="w-4 h-4" />} label="Link" onClick={() => setPanel(panel === 'link' ? null : 'link')} />
                <ToolBtn icon={<Frame className="w-4 h-4" />} label="Frame" keyHint="F" onClick={addFrame} />
                {board.kind === 'film'
                  ? <ToolBtn icon={<Clapperboard className="w-4 h-4" />} label="Shot" keyHint="S" onClick={addShot} />
                  : <ToolBtn icon={<Lightbulb className="w-4 h-4" />} label="Idea" keyHint="I" onClick={addIdea} />}
                <span className="pl-tool-sep" />
                <ToolBtn icon={<Undo2 className="w-4 h-4" />} label="Undo" keyHint="⌘Z" onClick={undo} disabled={!canUndo} />
                <ToolBtn icon={<Redo2 className="w-4 h-4" />} label="Redo" keyHint="⇧⌘Z" onClick={redo} disabled={!canRedo} />
                <ToolBtn icon={<Wand2 className="w-4 h-4" />} label="Tidy up" keyHint="O" onClick={tidyUp} disabled={!doc.items.length} />
                <ToolBtn icon={<Grid3x3 className="w-4 h-4" />} label={snap ? 'Snap on' : 'Snap off'} keyHint="G" onClick={() => setSnap((v) => !v)} on={snap} />
                {uploading > 0 && <span className="pl-uploading"><Loader2 className="w-4 h-4 animate-spin" /> {uploading}</span>}
              </div>
              {panel === 'link' && (
                <form className="pl-pop pl-link-pop" onSubmit={(e) => { e.preventDefault(); const u = linkText.trim(); if (/^https?:\/\//.test(u)) { addLink(u); setLinkText(''); setPanel(null) } }}>
                  <input className="pl-input" autoFocus placeholder="Paste a YouTube, Vimeo, Instagram or Pinterest link" value={linkText} onChange={(e) => setLinkText(e.target.value)} />
                  <button type="submit" className="pl-btn is-primary">Add</button>
                </form>
              )}
              <div className="pl-zoom">
                <button type="button" className="pl-icon-btn" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.2)}><Minus className="w-4 h-4" /></button>
                <button type="button" className="pl-zoom-pct" onClick={() => setCamera((c) => ({ ...c, zoom: 1 }))} title="Back to 100%">{Math.round(camera.zoom * 100)}%</button>
                <button type="button" className="pl-icon-btn" aria-label="Zoom in" onClick={() => zoomBy(1.2)}><Plus className="w-4 h-4" /></button>
                <button type="button" className="pl-icon-btn" aria-label="Fit the board" title="Fit (⌘0)" onClick={fit}><Maximize className="w-4 h-4" /></button>
              </div>
              {selected.length > 1 && (
                <div className="pl-multi">
                  {selected.length} selected
                  <button type="button" className="pl-btn" onClick={duplicateSelected}>Duplicate</button>
                  <button type="button" className="pl-btn is-danger" onClick={deleteSelected}><Trash2 className="w-4 h-4" /> Delete</button>
                </div>
              )}
            </>
          )}
          {activeView === 'script' && <ScriptView doc={doc} update={update} numbers={numbers} onSelectShot={(id) => setSelected([id])} />}
          {activeView === 'shots' && (
            <ShotListView doc={doc} update={update} assets={assets} shotDone={shotDone} onToggleDone={toggleDone} numbers={numbers}
              onSelect={(id) => setSelected(selected[0] === id ? [] : [id])} selectedId={selected.length === 1 ? selected[0] : null} onAddShot={addShot}
              details={(it) => <CardDetails key={it.id} item={it} assets={assets} update={update} onUploadFor={uploadFor} locations={board.locations} comments={comments.filter((c) => c.itemId === it.id)} onReply={reply} />} />
          )}
          {activeView === 'ideas' && (
            <IdeasView doc={doc} update={update} assets={assets} ideaStatus={ideaStatus} comments={comments}
              onSelect={(id) => setSelected(selected[0] === id ? [] : [id])} selectedId={selected.length === 1 ? selected[0] : null} onAddIdea={addIdea}
              details={(it) => <CardDetails key={it.id} item={it} assets={assets} update={update} onUploadFor={uploadFor} locations={board.locations} comments={comments.filter((c) => c.itemId === it.id)} onReply={reply} />} />
          )}
        </div>

        {panel === 'client' && (
          <aside className="pl-inspector" aria-label="Client">
            <div className="pl-insp-head">
              <span className="pl-insp-title">Client</span>
              <button type="button" className="pl-icon-btn" onClick={() => setPanel(null)} aria-label="Close"><X className="w-4 h-4" /></button>
            </div>
            <div className="pl-insp-body">
              {!board.client?.portalUrl ? (
                <p className="pl-hint">{board.client?.name ?? 'This client'} has no portal link yet, so there is nowhere to share this.</p>
              ) : (
                <>
                  <p className="pl-hint">
                    {sharedAt
                      ? <>On {board.client.name}&apos;s portal since {new Date(sharedAt).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short' })}. They see a read-only version{board.kind === 'ideas' ? ' and can approve or comment on each idea.' : ': the storyboard, moodboard and script, with Approve and comments.'}</>
                      : <>Not on {board.client.name}&apos;s portal. Sharing shows them a read-only version{board.kind === 'ideas' ? ' where they can approve or comment on each idea.' : ' (storyboard, moodboard and script) to approve or comment on.'}</>}
                  </p>
                  {approval && (
                    <div className={`pl-approval is-${approval}`}>
                      {approval === 'approved' ? <><Check className="w-4 h-4" /> Approved{board.approvedAt ? ` ${new Date(board.approvedAt).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short' })}` : ''}</> : <>Changes asked for. Share again once they&apos;re made.</>}
                    </div>
                  )}
                  {!sharedAt && board.client.hasEmail && (
                    <label className="pl-check"><input type="checkbox" checked={emailOnShare} onChange={(e) => setEmailOnShare(e.target.checked)} /> Email {board.client.name} to say it&apos;s there</label>
                  )}
                  <div className="pl-row">
                    {sharedAt
                      ? <>
                          <button type="button" className="pl-btn" disabled={sharing} onClick={() => setShared(false)}>Take it off the portal</button>
                          {approval === 'changes' && <button type="button" className="pl-btn is-primary" disabled={sharing} onClick={() => setShared(true)}>Share again</button>}
                        </>
                      : <button type="button" className="pl-btn is-primary" disabled={sharing} onClick={() => setShared(true)}>{sharing ? 'Sharing…' : 'Put it on their portal'}</button>}
                    <a className="pl-btn" href={board.client.portalUrl} target="_blank" rel="noreferrer"><ExternalLink className="w-4 h-4" /> Their portal</a>
                  </div>
                </>
              )}
              <CommentThread clientName={board.client?.name} comments={comments.filter((c) => !c.itemId)} onReply={(b) => reply(null, b)} empty="No comments on the board as a whole." />
              {comments.some((c) => c.itemId) && (
                <div className="pl-field">
                  <span className="pl-label">On cards</span>
                  {Object.entries(commentCounts).map(([id, n]) => {
                    const it = doc.items.find((i) => i.id === id)
                    if (!it) return null
                    const label = it.type === 'shot' ? `Shot ${numbers.get(id)}: ${it.title || it.shotSize}` : it.type === 'idea' ? it.title || 'Idea' : it.type
                    return <button key={id} type="button" className="pl-link-row" onClick={() => { setSelected([id]); setPanel(null); if (it.type === 'shot') setView('shots'); else if (it.type === 'idea') setView('ideas') }}>{label} <span className="pl-badge">{n}</span></button>
                  })}
                </div>
              )}
            </div>
          </aside>
        )}

        {panel === 'draft' && (
          <aside className="pl-inspector" aria-label="Draft with Tui">
            <div className="pl-insp-head">
              <span className="pl-insp-title">Draft with Tui</span>
              <button type="button" className="pl-icon-btn" onClick={() => setPanel(null)} aria-label="Close"><X className="w-4 h-4" /></button>
            </div>
            <div className="pl-insp-body">
              <p className="pl-hint">{board.kind === 'ideas'
                ? 'Paste anything about this month: what they want to push, what is on, what worked last month. Tui adds six to eight idea cards in a new frame.'
                : 'Paste the brief or your call notes. Tui writes a first-draft script and the shot cards to cover it, in a new frame. The job notes and deliverables are included already.'}</p>
              <textarea className="pl-input" rows={10} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder={board.kind === 'ideas' ? 'They have two renos finishing this month…' : '90 second brand film for…'} />
              <button type="button" className="pl-btn is-primary" disabled={drafting} onClick={draft}>
                {drafting ? <><Loader2 className="w-4 h-4 animate-spin" /> Writing…</> : <><Sparkles className="w-4 h-4" /> Write the draft</>}
              </button>
              <div className="pl-danger-zone">
                <button type="button" className="pl-btn is-danger" onClick={askDeleteBoard}><Trash2 className="w-4 h-4" /> Delete this board</button>
              </div>
            </div>
          </aside>
        )}
      </div>

      <input ref={fileInput} type="file" accept="image/*,.heic,.heif" multiple hidden onChange={(e) => { const f = Array.from(e.target.files ?? []); e.target.value = ''; if (f.length) addImages(f) }} />
      <input ref={pictureInput} type="file" accept="image/*,.heic,.heif" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; const id = pictureFor.current; pictureFor.current = null; if (f && id) onPictureFor(id, f) }} />
      <ConfirmSheet spec={confirmSpec} onClose={() => setConfirm(null)} />
    </div>
  )
}

function ToolBtn({ icon, label, onClick, keyHint, disabled, on }: { icon: React.ReactNode; label: string; onClick: () => void; keyHint?: string; disabled?: boolean; on?: boolean }) {
  return (
    <button type="button" className={`pl-tool${on ? ' is-on' : ''}`} onClick={onClick} disabled={disabled} title={keyHint ? `${label} (${keyHint})` : label} aria-label={label}>
      {icon}
      <span className="pl-tool-label">{label}</span>
    </button>
  )
}

function SaveBadge({ state }: { state: SaveState }) {
  const text = { saved: 'Saved', saving: 'Saving…', error: 'Not saved, retrying', conflict: 'Not saved' }[state]
  return <span className={`pl-save is-${state}`}>{state === 'saved' ? <Check className="w-3.5 h-3.5" /> : state === 'saving' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <AlertTriangle className="w-3.5 h-3.5" />}{text}</span>
}
