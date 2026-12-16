'use client'

import { useSyncExternalStore } from 'react'
import { attachmentKind, type AttachmentFrame, type AttachmentKind, type ChatAttachment } from './attachments'

// The browser half of dropping files into Tui (lib/tui/attachments.ts has the
// shape). Each file does two things at once the moment it is dropped:
//
//  - uploads to R2 (/api/ai/attachments, then a straight PUT), so it is ready
//    to go into a portal without being sent anywhere twice, and
//  - makes the small JPEGs the model looks at: the photo scaled down, or
//    frames spread across a video. Done here because the file is already
//    here. If this browser cannot open it (or stalls), the server reads the
//    frames from the uploaded copy instead (lib/tui/server-frames.ts).
//
// State is module-level, like the conversation in TuiThread, so an upload
// keeps going (and keeps reporting) while Arlo clicks through to another page.

export type Staged = {
  localId: string
  file: File
  name: string
  mime: string
  size: number
  kind: AttachmentKind
  /** The tui_attachments id, once the server has made the row. */
  id?: string
  status: 'registering' | 'uploading' | 'ready' | 'failed'
  /** 0 to 1. */
  progress: number
  error?: string
  /** A ~200px data URL for the chip and the message bubble. */
  thumb?: string
  width?: number
  height?: number
  duration?: number
  frames?: AttachmentFrame[]
  noPreview?: boolean
  previewing: boolean
  /** The browser could not open it, so the server reads frames once it is uploaded. */
  serverFrames?: 'waiting' | 'running'
}

const items = new Map<string, Staged>()
const composer = new Map<string, string[]>()
// Kept for the tab's life so a follow-up ("and the colour in the second
// half?") can send the frames again. Keyed by attachment id.
const framesById = new Map<string, ChatAttachment>()
const listeners = new Set<() => void>()
let version = 0

function emit() {
  version++
  listeners.forEach((l) => l())
}
function patch(localId: string, p: Partial<Staged>) {
  const cur = items.get(localId)
  if (!cur) return
  const next = { ...cur, ...p }
  items.set(localId, next)
  if (next.id && next.frames && !next.previewing) framesById.set(next.id, toChatAttachment(next, true))
  emit()
}

function subscribe(l: () => void) {
  listeners.add(l)
  return () => { listeners.delete(l) }
}

export function useAttachmentStore() {
  return useSyncExternalStore(subscribe, () => version, () => 0)
}

export function getStaged(localId: string) {
  return items.get(localId)
}

export function composerItems(key: string): Staged[] {
  return (composer.get(key) ?? []).map((id) => items.get(id)).filter((x): x is Staged => !!x)
}

export function clearComposer(key: string) {
  composer.set(key, [])
  emit()
}

export function removeStaged(key: string, localId: string) {
  composer.set(key, (composer.get(key) ?? []).filter((x) => x !== localId))
  const it = items.get(localId)
  items.delete(localId)
  emit()
  // Take it back off R2 too, unless it has already been used somewhere.
  if (it?.id) {
    fetch('/api/ai/attachments', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: it.id }) }).catch(() => {})
  }
}

export function stageFiles(key: string, files: File[]) {
  const added: string[] = []
  for (const file of files) {
    const localId = `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
    const kind = attachmentKind(file.type, file.name)
    items.set(localId, {
      localId,
      file,
      name: file.name,
      mime: file.type || 'application/octet-stream',
      size: file.size,
      kind,
      status: 'registering',
      progress: 0,
      previewing: kind !== 'file',
    })
    added.push(localId)
  }
  composer.set(key, [...(composer.get(key) ?? []), ...added])
  emit()
  for (const id of added) {
    void upload(id)
    void preview(id)
  }
}

// ── Upload ──────────────────────────────────────────────────────────────

async function upload(localId: string) {
  const it = items.get(localId)
  if (!it) return
  try {
    const res = await fetch('/api/ai/attachments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: it.name, fileSize: it.size, mimeType: it.mime }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || !data.uploadUrl) throw new Error(data.error || 'Could not start the upload')
    patch(localId, { id: data.id, status: 'uploading' })

    // The poster frame for the portal, from the same file, while the video
    // itself goes up. Best effort, as on the job page.
    if (data.posterUploadUrl) void uploadPoster(localId, data.id, data.posterUploadUrl)

    await putWithProgress(data.uploadUrl, it.file, data.mimeType || it.mime, (p) => {
      if (items.has(localId)) patch(localId, { progress: p })
    })
    await fetch('/api/ai/attachments', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: data.id }),
    })
    if (items.has(localId)) patch(localId, { status: 'ready', progress: 1 })
    void framesFromServer(localId)
  } catch (e) {
    if (!items.has(localId)) return
    const waiting = items.get(localId)!.serverFrames
    patch(localId, {
      status: 'failed',
      error: (e as Error).message,
      ...(waiting ? { serverFrames: undefined, noPreview: true, previewing: false } : {}),
    })
  }
}

function putWithProgress(url: string, file: File, type: string, onProgress: (p: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', url)
    xhr.setRequestHeader('Content-Type', type)
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total) }
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status})`)))
    xhr.onerror = () => reject(new Error('Upload failed, check the connection'))
    xhr.send(file)
  })
}

async function uploadPoster(localId: string, id: string, url: string) {
  try {
    const { videoPoster } = await import('@/lib/video-poster')
    const it = items.get(localId)
    if (!it) return
    const blob = await videoPoster(it.file)
    if (!blob) return
    const put = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: blob })
    if (!put.ok) return
    await fetch('/api/ai/attachments', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, poster: true }),
    })
  } catch { /* the portal does without */ }
}

// ── What the model looks at ─────────────────────────────────────────────

// Photos sent at up to 1280px on the long side (fewer, smaller when there are
// many), and video frames at 768px: enough to judge framing, colour and
// exposure, small enough that a batch still fits in one request.
const PHOTO_MAX = 1280
const PHOTO_MAX_MANY = 800
const FRAME_MAX = 768

function framesFor(duration: number) {
  if (duration <= 10) return 4
  if (duration <= 30) return 6
  if (duration <= 90) return 10
  return 14
}

function draw(source: CanvasImageSource, w: number, h: number, max: number, quality = 0.78) {
  const scale = Math.min(1, max / Math.max(w, h))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(w * scale))
  canvas.height = Math.max(1, Math.round(h * scale))
  canvas.getContext('2d')!.drawImage(source, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', quality)
}
const b64 = (dataUrl: string) => dataUrl.slice(dataUrl.indexOf(',') + 1)

async function preview(localId: string) {
  const it = items.get(localId)
  if (!it || it.kind === 'file') return
  try {
    if (it.kind === 'image') {
      const img = await loadImage(it.file)
      const many = composerItems('shared').length + composerItems('panel').length > 6
      patch(localId, {
        width: img.naturalWidth,
        height: img.naturalHeight,
        thumb: draw(img, img.naturalWidth, img.naturalHeight, 200, 0.7),
        frames: [{ data: b64(draw(img, img.naturalWidth, img.naturalHeight, many ? PHOTO_MAX_MANY : PHOTO_MAX, 0.82)) }],
        previewing: false,
      })
    } else {
      patch(localId, { ...(await videoFrames(it.file)), previewing: false })
    }
  } catch {
    // Still previewing: the server takes over once the upload lands.
    patch(localId, { serverFrames: 'waiting' })
    void framesFromServer(localId)
  }
}

// Frames from the uploaded copy, for a file this browser could not open.
// Runs once both the preview has failed and the upload is in.
async function framesFromServer(localId: string) {
  const it = items.get(localId)
  if (!it || it.serverFrames !== 'waiting' || it.status !== 'ready' || !it.id) return
  patch(localId, { serverFrames: 'running' })
  try {
    const res = await fetch('/api/ai/attachments/frames', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: it.id }),
    })
    const data = await res.json().catch(() => ({}))
    const frames: AttachmentFrame[] = Array.isArray(data.frames) ? data.frames : []
    if (!res.ok || !frames.length) throw new Error(data.error || 'No frames')
    if (!items.has(localId)) return
    patch(localId, {
      width: data.width,
      height: data.height,
      duration: data.duration,
      frames,
      thumb: `data:image/jpeg;base64,${frames[0].data}`,
      serverFrames: undefined,
      previewing: false,
    })
  } catch {
    if (items.has(localId)) patch(localId, { serverFrames: undefined, noPreview: true, previewing: false })
  }
}

function loadImage(file: File) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => { URL.revokeObjectURL(url); resolve(img) }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')) }
    img.src = url
  })
}

async function videoFrames(file: File): Promise<Partial<Staged>> {
  const url = URL.createObjectURL(file)
  const v = document.createElement('video')
  const wait = (event: 'loadeddata' | 'seeked') => new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), 20000)
    v.addEventListener(event, () => { clearTimeout(t); resolve() }, { once: true })
    v.addEventListener('error', () => { clearTimeout(t); reject(new Error('decode')) }, { once: true })
  })
  try {
    v.muted = true
    v.playsInline = true
    v.preload = 'auto'
    v.src = url
    await wait('loadeddata')
    const w = v.videoWidth
    const h = v.videoHeight
    if (!w || !h) throw new Error('no picture')
    const duration = Number.isFinite(v.duration) ? v.duration : 0
    const n = duration > 0 ? framesFor(duration) : 1
    const frames: AttachmentFrame[] = []
    let thumb: string | undefined
    for (let i = 0; i < n; i++) {
      const at = duration > 0 ? (duration * (i + 0.5)) / n : 0
      if (at > 0) {
        v.currentTime = at
        await wait('seeked')
      }
      frames.push({ t: Math.round(at * 10) / 10, data: b64(draw(v, w, h, FRAME_MAX, 0.72)) })
      if (!thumb) thumb = draw(v, w, h, 200, 0.7)
    }
    return { width: w, height: h, duration: duration || undefined, frames, thumb }
  } finally {
    v.removeAttribute('src')
    v.load()
    URL.revokeObjectURL(url)
  }
}

// ── Into a message ──────────────────────────────────────────────────────

export function toChatAttachment(s: Staged, withFrames: boolean): ChatAttachment {
  return {
    id: s.id!,
    name: s.name,
    mime: s.mime,
    size: s.size,
    kind: s.kind,
    width: s.width,
    height: s.height,
    duration: s.duration,
    noPreview: s.noPreview || (s.kind !== 'file' && !s.frames?.length) || undefined,
    ...(withFrames && s.frames?.length ? { frames: s.frames } : {}),
  }
}

/** The frames for an attachment sent earlier this tab, for a follow-up. */
export function rememberedFrames(id: string) {
  return framesById.get(id)?.frames
}

/** Waits until every staged file has an id and its preview, so the message can go. */
export async function settleForSend(list: Staged[]): Promise<Staged[]> {
  const start = Date.now()
  for (;;) {
    const now = list.map((s) => items.get(s.localId) ?? s)
    // 30s for the browser's own previews; a file waiting on the server's
    // frames has to finish uploading first, so it gets up to 5 minutes.
    const limit = now.some((s) => s.serverFrames && s.status !== 'failed') ? 300000 : 30000
    if (Date.now() - start > limit) break
    if (now.every((s) => s.status === 'failed' || (s.id && !s.previewing))) return now
    await new Promise((r) => setTimeout(r, 150))
  }
  return list.map((s) => items.get(s.localId) ?? s)
}
