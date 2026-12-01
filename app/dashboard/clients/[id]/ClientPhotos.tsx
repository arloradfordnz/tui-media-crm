'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Camera, Trash2, Upload } from 'lucide-react'
import { useToast } from '@/components/Toast'
import ConfirmSheet, { type ConfirmSpec } from '@/components/ConfirmSheet'

type Photo = { id: string; originalName: string; createdAt: string; url: string | null }

// Photos on the client's portal: drop in as many as you like, they upload
// straight to R2 a few at a time and appear in the portal's Photos gallery.
export default function ClientPhotos({ clientId }: { clientId: string }) {
  const [photos, setPhotos] = useState<Photo[] | null>(null)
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
  }, [api])

  useEffect(() => {
    let live = true
    fetch(api)
      .then((r) => (r.ok ? r.json() : { photos: [] }))
      .then((j) => { if (live) setPhotos(j.photos ?? []) })
      .catch(() => { if (live) setPhotos([]) })
    return () => { live = false }
  }, [api])

  async function uploadOne(file: File) {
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
    const files = Array.from(list).filter((f) => f.type.startsWith('image/'))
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
          accept="image/*"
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
        ) : photos.length === 0 ? (
          <div className="empty-state">
            <Camera className="w-10 h-10 empty-icon" />
            <p className="empty-title">No photos yet</p>
            <p className="empty-description">Drop photos here or use Add photos. They show up in the client&apos;s portal straight away.</p>
          </div>
        ) : (
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2">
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
          </div>
        )}
      </div>
      <ConfirmSheet spec={confirmSpec} onClose={() => setConfirm(null)} />
    </div>
  )
}
