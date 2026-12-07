import { after } from 'next/server'
import { makeThumb, markThumbReady, thumbKey } from '@/lib/thumbs'
import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'
import { signedUploadUrl, signedDownloadUrl, deleteObject } from '@/lib/r2'

// Photos on a client's portal (client_photos). Same three-step upload as
// deliverables: POST makes the row and a presigned PUT, the browser sends the
// file straight to R2, then PATCH flips the row to 'ready' so the portal shows it.

type Params = { params: Promise<{ id: string }> }

export async function GET(_req: Request, { params }: Params) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const { id } = await params
  const supabase = await createServerSupabaseClient()
  const { data, error } = await supabase
    .from('client_photos')
    .select('id, file_name, original_name, created_at')
    .eq('client_id', id)
    .eq('status', 'ready')
    .order('created_at', { ascending: false })
  if (error) return Response.json({ error: error.message }, { status: 500 })
  const photos = await Promise.all((data ?? []).map(async (p) => ({
    id: p.id,
    originalName: p.original_name,
    createdAt: p.created_at,
    url: await signedDownloadUrl(p.file_name, 60 * 60).catch(() => null),
  })))
  return Response.json({ photos })
}

export async function POST(request: Request, { params }: Params) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const { id } = await params
  const { fileName, fileSize, mimeType } = await request.json()
  if (!fileName || !mimeType || !String(mimeType).startsWith('image/')) {
    return Response.json({ error: 'Photos only.' }, { status: 400 })
  }
  const safeName = String(fileName).replace(/[^a-zA-Z0-9._-]/g, '_')
  const key = `photos/${id}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}_${safeName}`

  let uploadUrl: string
  try {
    uploadUrl = await signedUploadUrl(key, mimeType)
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 500 })
  }

  const supabase = await createServerSupabaseClient()
  const { data, error } = await supabase
    .from('client_photos')
    .insert({ client_id: id, file_name: key, original_name: fileName, mime_type: mimeType, size: fileSize ?? null })
    .select('id')
    .single()
  if (error) return Response.json({ error: error.message }, { status: 500 })
  return Response.json({ photoId: data.id, uploadUrl })
}

// After the R2 PUT succeeds.
export async function PATCH(request: Request, { params }: Params) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const { id } = await params
  const { photoId } = await request.json()
  const supabase = await createServerSupabaseClient()
  const { data: photo, error } = await supabase
    .from('client_photos')
    .update({ status: 'ready' })
    .eq('id', photoId)
    .eq('client_id', id)
    .select('file_name')
    .single()
  if (error) return Response.json({ error: error.message }, { status: 500 })
  // The portal gallery's preview (lib/thumbs.ts), after the response.
  if (photo?.file_name) {
    after(() => makeThumb(photo.file_name)
      .then(() => markThumbReady(supabase, 'p', photoId))
      .catch((e) => console.error('[photos thumb]', e)))
  }
  return Response.json({ ok: true })
}

// Removes the photo from the portal and from R2. Also used to clean up a
// row whose upload failed.
export async function DELETE(request: Request, { params }: Params) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const { id } = await params
  const { photoId } = await request.json()
  const supabase = await createServerSupabaseClient()
  const { data: photo } = await supabase
    .from('client_photos')
    .select('file_name')
    .eq('id', photoId)
    .eq('client_id', id)
    .single()
  if (!photo) return Response.json({ error: 'Not found.' }, { status: 404 })
  try { await deleteObject(photo.file_name) } catch { /* already gone */ }
  try { await deleteObject(thumbKey(photo.file_name)) } catch { /* never made */ }
  await supabase.from('client_photos').delete().eq('id', photoId).eq('client_id', id)
  return Response.json({ ok: true })
}
