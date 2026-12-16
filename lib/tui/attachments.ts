// Files dropped into the Tui chat. Shared by the browser (components/
// TuiThread.tsx, lib/tui/attachment-preview.ts), the chat route and the
// upload_to_portal tool, so it imports nothing server-only.
//
// The model never sees the file itself. It sees a one-line marker with the
// attachment id (which upload_to_portal takes), and, for photos and videos,
// a few small JPEGs made in the browser: the photo scaled down, or frames
// spread across the video with their timestamps. That is what "look at this"
// runs on. Sound is not included.

export const TUI_INBOX_PREFIX = 'tui-inbox/'

export type AttachmentKind = 'image' | 'video' | 'file'

export type AttachmentFrame = {
  /** Seconds into the video; absent for a photo. */
  t?: number
  /** Base64 JPEG, no data: prefix. */
  data: string
}

/** What the browser sends with a message, per file. */
export type ChatAttachment = {
  id: string
  name: string
  mime: string
  size: number
  kind: AttachmentKind
  width?: number
  height?: number
  /** Video length in seconds. */
  duration?: number
  /** Left out for older messages, to keep the request small. */
  frames?: AttachmentFrame[]
  /** The browser could not decode it (HEIC in Chrome, ProRes), so no frames. */
  noPreview?: boolean
}

export function attachmentKind(mime: string | null | undefined, name?: string | null): AttachmentKind {
  const m = (mime || '').toLowerCase()
  const n = (name || '').toLowerCase()
  if (m.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv|avi)$/.test(n)) return 'video'
  if (m.startsWith('image/') || /\.(jpe?g|png|gif|webp|heic|heif|tiff?|avif)$/.test(n)) return 'image'
  return 'file'
}

export function formatDuration(seconds: number) {
  const s = Math.max(0, Math.round(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`
}

export function formatBytes(bytes: number) {
  if (!bytes) return '0 KB'
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`
}

// The line the model reads (and the shared thread keeps) for one file. The
// id is what upload_to_portal takes, so it is written out in full.
export function attachmentMarker(a: Pick<ChatAttachment, 'id' | 'name' | 'kind' | 'size' | 'width' | 'height' | 'duration' | 'noPreview'>) {
  const bits: string[] = []
  if (a.width && a.height) bits.push(`${a.width}x${a.height}`)
  if (a.kind === 'video' && a.duration) bits.push(formatDuration(a.duration))
  bits.push(formatBytes(a.size))
  const label = a.kind === 'video' ? 'video' : a.kind === 'image' ? 'photo' : 'file'
  const note = a.noPreview && a.kind !== 'file' ? ', no preview: this browser could not decode it' : ''
  return `[Attached ${label} "${a.name}" (${bits.join(', ')}${note}), attachment_id ${a.id}]`
}
