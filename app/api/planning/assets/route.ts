import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'
import { signedUploadUrl, signedDownloadUrl, deleteObject } from '@/lib/r2'

// Images on a planning board. The same three steps as every other upload in
// the CRM: POST makes the row and a presigned PUT, the browser sends the file
// straight to R2 (already converted from HEIC and scaled down), then PATCH
// marks it ready and hands back a URL to show.

export async function POST(request: Request) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const { boardId, fileName, fileSize, mimeType, width, height } = await request.json().catch(() => ({}))
  if (!boardId || !fileName || !mimeType || !String(mimeType).startsWith('image/')) {
    return Response.json({ error: 'Images only.' }, { status: 400 })
  }
  const supabase = await createServerSupabaseClient()
  const safeName = String(fileName).replace(/[^a-zA-Z0-9._-]/g, '_').slice(-120)
  const key = `plans/${boardId}/${Date.now()}_${safeName}`
  let uploadUrl: string
  try {
    uploadUrl = await signedUploadUrl(key, mimeType)
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 500 })
  }
  const { data, error } = await supabase.from('plan_assets').insert({
    board_id: boardId,
    file_name: key,
    original_name: String(fileName).slice(0, 200),
    mime_type: mimeType,
    size: fileSize ?? null,
    width: Number.isFinite(width) ? Math.round(width) : null,
    height: Number.isFinite(height) ? Math.round(height) : null,
  }).select('id').single()
  if (error) return Response.json({ error: error.message }, { status: 500 })
  return Response.json({ assetId: data.id, uploadUrl })
}

export async function PATCH(request: Request) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const { assetId } = await request.json().catch(() => ({}))
  if (!assetId) return Response.json({ error: 'assetId is required.' }, { status: 400 })
  const supabase = await createServerSupabaseClient()
  const { data, error } = await supabase.from('plan_assets').update({ status: 'ready' }).eq('id', assetId).select('id, file_name, width, height, original_name').single()
  if (error || !data) return Response.json({ error: error?.message ?? 'Not found.' }, { status: 500 })
  const url = await signedDownloadUrl(data.file_name).catch(() => null)
  return Response.json({ asset: { id: data.id, url, width: data.width, height: data.height, name: data.original_name } })
}

export async function DELETE(request: Request) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const { assetId } = await request.json().catch(() => ({}))
  if (!assetId) return Response.json({ error: 'assetId is required.' }, { status: 400 })
  const supabase = await createServerSupabaseClient()
  const { data } = await supabase.from('plan_assets').select('file_name').eq('id', assetId).single()
  if (data?.file_name) await deleteObject(data.file_name).catch(() => {})
  await supabase.from('plan_assets').delete().eq('id', assetId)
  return Response.json({ ok: true })
}
