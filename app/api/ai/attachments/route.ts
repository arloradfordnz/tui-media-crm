import { NextRequest } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'
import { signedUploadUrl, deleteObject } from '@/lib/r2'
import { thumbKey } from '@/lib/thumbs'
import { isVideoMime } from '@/lib/media-kind'
import { TUI_INBOX_PREFIX } from '@/lib/tui/attachments'

// Files dropped into the Tui chat (tui_attachments). Same three steps as a
// deliverable upload, so a 2 GB master never passes through this server:
//   POST   → a row and a presigned PUT (plus one for a video's poster frame)
//   the browser PUTs straight to R2
//   PATCH  → marks it ready
// DELETE removes one Arlo took back out of the composer before using it.

export async function POST(request: NextRequest) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const { fileName, fileSize, mimeType } = await request.json()
  if (!fileName || typeof fileName !== 'string') return Response.json({ error: 'fileName is required.' }, { status: 400 })
  const mime = typeof mimeType === 'string' && mimeType ? mimeType : 'application/octet-stream'

  const supabase = await createServerSupabaseClient()
  const id = crypto.randomUUID()
  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-120)
  const storageKey = `${TUI_INBOX_PREFIX}${id}/${safeName}`

  try {
    const [uploadUrl, posterUploadUrl] = await Promise.all([
      signedUploadUrl(storageKey, mime),
      isVideoMime(mime, fileName) ? signedUploadUrl(thumbKey(storageKey), 'image/jpeg') : Promise.resolve(null),
    ])
    const { error } = await supabase.from('tui_attachments').insert({
      id,
      storage_key: storageKey,
      original_name: fileName.slice(0, 300),
      mime_type: mime,
      size: Number.isFinite(Number(fileSize)) ? Number(fileSize) : null,
    })
    if (error) return Response.json({ error: error.message }, { status: 500 })
    return Response.json({ id, uploadUrl, posterUploadUrl, mimeType: mime })
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const { id, poster } = await request.json()
  if (!id) return Response.json({ error: 'id is required.' }, { status: 400 })
  const supabase = await createServerSupabaseClient()
  const patch: Record<string, unknown> = poster === true ? { poster_ready: true } : { status: 'ready' }
  const { error } = await supabase.from('tui_attachments').update(patch).eq('id', id)
  if (error) return Response.json({ error: error.message }, { status: 500 })
  return Response.json({ ok: true })
}

export async function DELETE(request: NextRequest) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const { id } = await request.json()
  if (!id) return Response.json({ error: 'id is required.' }, { status: 400 })
  const supabase = await createServerSupabaseClient()
  const { data } = await supabase.from('tui_attachments').select('storage_key, used_at').eq('id', id).maybeSingle()
  // Once it is in a portal the object belongs to that row, not to the chat.
  if (!data || data.used_at) return Response.json({ ok: true })
  await Promise.allSettled([deleteObject(data.storage_key), deleteObject(thumbKey(data.storage_key))])
  await supabase.from('tui_attachments').delete().eq('id', id)
  return Response.json({ ok: true })
}
