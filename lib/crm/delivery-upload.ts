import { createHash } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { APP_URL } from '@/lib/app-config'
import { signedExactUpload, storedObject } from '@/lib/r2'
import { isVideoMime, markThumbReady } from '@/lib/thumbs'
import { posterFor } from '@/lib/tui/server-frames'
import { deliveryStorageKey, setDeliveryStatus } from './files'

// A video put on a deliverable from outside the browser (the MCP connector's
// create_delivery_upload and finish_delivery_upload). Same storage, key and
// row as the job page's upload (app/api/deliverables/upload), with two
// differences: the row is only written once the file is really there, and it is
// written as a draft. Only sendDelivery, at the end, contacts the client.

type Db = SupabaseClient

// R2 takes up to 5 GiB in one PUT. Rounded down.
export const MAX_UPLOAD_BYTES = 5_000_000_000
const LINK_SECONDS = 60 * 60

const reviewUrl = (fileId: string) => `${APP_URL}/dashboard/deliveries/${fileId}`

export async function createDeliveryUpload(db: Db, p: { deliverableId: string; fileName: string; size: number; mimeType: string }) {
  // Both, not either: the name is what the portal and downloads go by, and the
  // type is what the browser plays it as.
  const mimeType = p.mimeType.trim().toLowerCase()
  if (!/^video\/[a-z0-9.+-]+$/.test(mimeType) || !isVideoMime(null, p.fileName)) return { error: 'Only videos can be uploaded here: .mp4, .mov, .m4v or .webm, with a video/ type.' }
  if (!Number.isSafeInteger(p.size) || p.size < 1 || p.size > MAX_UPLOAD_BYTES) return { error: `size must be the exact file size in bytes, up to ${MAX_UPLOAD_BYTES}.` }

  const { data: deliverable, error } = await db.from('deliverables').select('id, title, jobs(name, clients(name))').eq('id', p.deliverableId).maybeSingle()
  if (error) return { error: error.message }
  if (!deliverable) return { error: 'No deliverable with that id. Check list_deliverables.' }
  const job = deliverable.jobs as unknown as { name: string; clients: { name: string } | null } | null

  const storagePath = deliveryStorageKey(p.deliverableId, p.fileName)
  const upload = await signedExactUpload(storagePath, mimeType, p.size, LINK_SECONDS)
  return {
    upload_url: upload.url,
    upload_method: 'PUT',
    upload_headers: upload.headers,
    expires_at: new Date(Date.now() + LINK_SECONDS * 1000).toISOString(),
    storage_path: storagePath,
    // Said back so a wrong deliverable is caught before gigabytes go up.
    uploading_to: { deliverable: deliverable.title, job: job?.name ?? null, client: job?.clients?.name ?? null },
  }
}

// The row's id comes from its storage path, so the primary key itself refuses
// a second row for the same upload, even from two calls at the same moment.
function rowIdFor(storagePath: string) {
  const h = createHash('sha256').update(`delivery_files:${storagePath}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}

export async function finishDeliveryUpload(db: Db, p: { deliverableId: string; storagePath: string; originalName: string; versionLabel: string; note?: string }) {
  const key = p.storagePath
  if (!key.startsWith(`${p.deliverableId}/`) || !/^[0-9a-f-]{36}\/\d+_[A-Za-z0-9._-]+$/i.test(key)) return { error: 'That storage_path was not issued for this deliverable. Use the one create_delivery_upload returned.' }
  if (!isVideoMime(null, p.originalName)) return { error: 'original_name needs its video extension, e.g. "Brand Story v2.mp4".' }

  const [{ data: deliverable, error }, stored] = await Promise.all([
    db.from('deliverables').select('id').eq('id', p.deliverableId).maybeSingle(),
    storedObject(key),
  ])
  if (error) return { error: error.message }
  if (!deliverable) return { error: 'No deliverable with that id. Check list_deliverables.' }
  if (!stored) return { error: 'The file is not in storage. The upload did not finish: PUT it again, or start over with create_delivery_upload if the link has expired.' }
  if (stored.expectedSize === null) return { error: 'That file was not uploaded through create_delivery_upload.' }
  if (stored.size !== stored.expectedSize) return { error: `The stored file is ${stored.size} bytes but ${stored.expectedSize} were expected. Upload it again with create_delivery_upload.` }

  const id = rowIdFor(key)
  const { data: made, error: insertError } = await db.from('delivery_files').upsert({
    id,
    deliverable_id: p.deliverableId,
    file_name: key,
    original_name: p.originalName,
    file_url: null,
    size: stored.size,
    mime_type: stored.contentType,
    version_label: p.versionLabel,
    personal_note: p.note?.trim() || null,
    delivery_status: 'not_sent',
  }, { onConflict: 'id', ignoreDuplicates: true }).select('id')
  if (insertError) return { error: insertError.message }

  // Read back rather than assumed: on a repeat call the first call's row
  // stands, and Arlo may have sent it since.
  const { data: file, error: readError } = await db.from('delivery_files').select('id, original_name, version_label, delivery_status, size, thumb_ready').eq('id', id).single()
  if (readError) return { error: readError.message }

  // Repeating the call is also how a thumbnail that failed gets another go.
  let thumbnail = file.thumb_ready as boolean
  if (!thumbnail) {
    thumbnail = await posterFor(key).catch((e) => { console.error('[delivery-upload thumb]', (e as Error).message); return false })
    if (thumbnail) await markThumbReady(db, 'd', id)
  }

  return {
    file_id: id,
    already_existed: !made?.length,
    original_name: file.original_name,
    version_label: file.version_label,
    size: file.size,
    status: file.delivery_status,
    visible_to_client: file.delivery_status !== 'not_sent',
    thumbnail,
    ...(thumbnail ? {} : { warning: 'No thumbnail could be made, so check the video plays. Calling this again retries it.' }),
    review_url: reviewUrl(id),
  }
}

/** Put a draft in the client's portal and email them, once however often it is called. */
export async function sendDelivery(db: Db, fileId: string) {
  // Claimed in one update, so of two calls at the same moment only one emails.
  const { data: claimed, error } = await db.from('delivery_files')
    .update({ delivery_status: 'sent', created_at: new Date().toISOString() })
    .eq('id', fileId).eq('delivery_status', 'not_sent').select('id')
  if (error) return { error: error.message }
  if (!claimed.length) {
    const { data: file, error: readError } = await db.from('delivery_files').select('delivery_status').eq('id', fileId).maybeSingle()
    if (readError) return { error: readError.message }
    if (!file) return { error: 'No video with that id. Use the file_id finish_delivery_upload returned.' }
    if (file.delivery_status === 'uploading') return { error: 'That file is still uploading.' }
    return { sent: true, already_sent: true, status: file.delivery_status as string, emailed: null }
  }

  const res = await setDeliveryStatus(db, fileId, 'sent')
  if (res.error) return { error: `The video is in the client's portal, but emailing them failed: ${res.error}` }
  return {
    sent: true,
    already_sent: false,
    status: 'sent',
    emailed: res.emailed ?? null,
    ...(res.emailed ? {} : { warning: res.emailFailed ? 'It is in their portal, but the email to the client failed. Tell the owner.' : 'It is in their portal, but there is no email address on file, so nobody was emailed.' }),
  }
}
