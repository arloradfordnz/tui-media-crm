'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Camera, Trash2, Upload } from 'lucide-react'
import { useToast } from '@/components/Toast'
import ConfirmSheet, { type ConfirmSpec } from '@/components/ConfirmSheet'

type Photo = { id: string; originalName: string; createdAt: string; url: string | null }
type JobPhoto = Photo & { jobName: string; deliverableTitle: string }

// iPhone photos are HEIC, and Chrome hands a .heic file over with an EMPTY
// file.type. The old `type.startsWith('image/')` filter silently dropped every
// one of them, so a mixed selection uploaded only its JPEG/PNG and said
// "1 photo added". Recognise photos by extension too, and convert HEIC to JPEG
// in the browser: only Safari can display HEIC, so the client's portal would
// show blank tiles in Chrome even if the original went up.
const PHOTO_TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  avif: 'image/avif', tif: 'image/tiff', tiff: 'image/tiff', heic: 'image/heic', heif: 'image/heif',
}
function extOf(name: string) {
  const dot = name.lastIndexOf('.')
  return dot === -1 ? '' : name.slice(dot + 1).toLowerCase()
}
function isPhoto(f: File) {
  return f.type.startsWith('image/') || extOf(f.name) in PHOTO_TYPES
}
function isHeicFile(f: File) {
  const t = f.type.toLowerCase()
  return t === 'image/heic' || t === 'image/heif' || extOf(f.name) === 'heic' || extOf(f.name) === 'heif'
}
// What actually goes to R2: HEIC becomes a JPEG, anything else keeps its bytes
// but gets a real Content-Type if the browser left it blank.
async function prepare(file: File): Promise<File> {
  if (isHeicFile(file)) {
    // Loaded only when a HEIC turns up: the decoder is a few MB of wasm.
    const { heicTo } = await import('heic-to')
    const jpeg = await heicTo({ blob: file, type: 'image/jpeg', quality: 0.92 })
    const base = file.name.slice(0, file.name.length - extOf(file.name).length - 1) || 'photo'
    return new File([jpeg], `${base}.jpg`, { type: 'image/jpeg' })
  }
  if (file.type) return file
  return new File([file], file.name, { type: PHOTO_TYPES[extOf(file.name)] ?? 'image/jpeg' })
}

// Photos on the client's portal: drop in as many as you like, they upload
// straight to R2 a few at a time and appear in the portal's Photos gallery.
export default function ClientPhotos({ clientId }: { clientId: string }) {
  const [photos, setPhotos] = useState<Photo[] | null>(null)
  const [jobPhotos, setJobPhotos] = useState<JobPhoto[]>([])
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const toast = useToast()
  const [confirmSpec, setConfirm] = useState<ConfirmSpec | null>(null)
  const api = `/api/clients/${clientId}/photos`

  const load = useCallback(async () => {
    const res = await fetch(api)
    const json = await res.json().catch(() => ({}))
    setPhotos(res.ok ? json.photos : [])
    setJobPhotos(res.ok ? json.jobPhotos ?? [] : [])
  }, [api])

  useEffect(() => {
    let live = true
    fetch(api)
      .then((r) => (r.ok ? r.json() : { photos: [] }))
      .then((j) => { if (live) { setPhotos(j.photos ?? []); setJobPhotos(j.jobPhotos ?? []) } })
      .catch(() => { if (live) setPhotos([]) })
    return () => { live = false }
  }, [api])

  async function uploadOne(original: File) {
    const file = await prepare(original)
    const res = await fetch(api, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: file.name, fileSize: file.size, mimeType: file.type }),
    })
    const json = await res.json()
    if (!res.ok) throw new Error(json.error || 'Upload failed')
    const put = await fetch(json.uploadUrl, { method: 'PUT', body: file, headers: { 'Content-Type': file.type } })
    if (!put.ok) {
      await fetch(api, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ photoId: json.photoId }) })
      throw new Error('Upload failed')
    }
    await fetch(api, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ photoId: json.photoId }) })
  }

  async function upload(list: FileList | File[]) {
    const all = Array.from(list)
    const files = all.filter(isPhoto)
    const skipped = all.length - files.length
    if (files.length === 0) { toast({ tone: 'error', title: 'Only photos can go here' }); return }
    setProgress({ done: 0, total: files.length })
    let failed = 0
    let next = 0
    // Four at a time: quick for a big shoot without choking a phone connection.
    await Promise.all(Array.from({ length: Math.min(4, files.length) }, async () => {
      while (next < files.length) {
        const file = files[next++]
        try { await uploadOne(file) } catch { failed++ }
        setProgress((p) => p && { ...p, done: p.done + 1 })
      }
    }))
    setProgress(null)
    await load()
    const ok = files.length - failed
    if (ok) toast({ tone: 'success', title: `${ok} photo${ok === 1 ? '' : 's'} added to the portal` })
    if (failed) toast({ tone: 'error', title: `${failed} photo${failed === 1 ? '' : 's'} didn't upload`, detail: 'Try those again.' })
    if (skipped) toast({ tone: 'error', title: `${skipped} file${skipped === 1 ? ' wasn\'t a photo' : 's weren\'t photos'}`, detail: 'Those were left out.' })
  }

  function askRemove(photo: Photo) {
    setConfirm({
      title: 'Remove this photo?',
      body: `${photo.originalName} comes off their portal and is deleted.`,
      confirmLabel: 'Remove',
      destructive: true,
      onConfirm: () => remove(photo),
    })
  }

  async function remove(photo: Photo) {
    setPhotos((p) => p?.filter((x) => x.id !== photo.id) ?? null)
    const res = await fetch(api, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ photoId: photo.id }) })
    if (!res.ok) { toast({ tone: 'error', title: "Couldn't remove that photo" }); load() }
  }

  return (
    <div className="card">
      <div className="flex items-center justify-between mb-4 gap-3">
        <div>
          <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Photos on their portal</p>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-tertiary)' }}>
            {photos && photos.length > 0 ? `${photos.length} photo${photos.length === 1 ? '' : 's'}. ` : ''}They can view and download them. Nothing to approve.
          </p>
        </div>
        <button type="button" className="btn-primary btn-sm" disabled={!!progress} onClick={() => inputRef.current?.click()}>
          <Upload className="w-3.5 h-3.5" /> {progress ? `Uploading ${progress.done}/${progress.total}` : 'Add photos'}
        </button>
        <input
          ref={inputRef}
          type="file"
          accept="image/*,.heic,.heif"
          multiple
          hidden
          onChange={(e) => { if (e.target.files?.length) upload(e.target.files); e.target.value = '' }}
        />
      </div>

      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); if (e.dataTransfer.files.length) upload(e.dataTransfer.files) }}
        className="rounded-lg"
        style={{ outline: dragging ? '2px dashed var(--accent)' : 'none', outlineOffset: 4 }}
      >
        {photos === null ? (
          <p className="text-sm py-6 text-center" style={{ color: 'var(--text-tertiary)' }}>Loading photos…</p>
        ) : photos.length === 0 && jobPhotos.length === 0 ? (
          <div className="empty-state">
            <Camera className="w-10 h-10 empty-icon" />
            <p className="empty-title">No photos yet</p>
            <p className="empty-description">Drop photos here or use Add photos. They show up in the client&apos;s portal straight away.</p>
          </div>
        ) : (
          <>
          {photos.length > 0 && <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2">
            {photos.map((p) => (
              <div key={p.id} className="relative group rounded-lg overflow-hidden" style={{ aspectRatio: '1', background: 'var(--bg-elevated)' }}>
                {p.url && (
                  <a href={p.url} target="_blank" rel="noreferrer">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={p.url} alt={p.originalName} loading="lazy" className="w-full h-full" style={{ objectFit: 'cover', display: 'block' }} />
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => askRemove(p)}
                  aria-label={`Remove ${p.originalName}`}
                  className="absolute top-1.5 right-1.5 rounded-md p-1.5"
                  style={{ background: 'rgba(0,0,0,0.6)', color: '#fff' }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>}
          {jobPhotos.length > 0 && (
            <div className={photos.length > 0 ? 'mt-6' : ''}>
              <p className="text-xs font-semibold mb-2" style={{ color: 'var(--text-secondary)' }}>From their jobs ({jobPhotos.length})</p>
              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2">
                {jobPhotos.map((p) => (
                  <div key={p.id} className="relative rounded-lg overflow-hidden" style={{ aspectRatio: '1', background: 'var(--bg-elevated)' }} title={`${p.jobName}: ${p.deliverableTitle}`}>
                    {p.url && (
                      <a href={p.url} target="_blank" rel="noreferrer">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={p.url} alt={p.originalName} loading="lazy" className="w-full h-full" style={{ objectFit: 'cover', display: 'block' }} />
                      </a>
                    )}
                    <span className="absolute bottom-0 inset-x-0 px-1.5 py-1 text-[10px] truncate" style={{ background: 'rgba(0,0,0,0.6)', color: '#fff' }}>{p.deliverableTitle}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          </>
        )}
      </div>
      <ConfirmSheet spec={confirmSpec} onClose={() => setConfirm(null)} />
    </div>
  )
}
