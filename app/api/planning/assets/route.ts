import { PutObjectCommand } from '@aws-sdk/client-s3'
import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'
import { r2, R2_BUCKET, signedDownloadUrl, deleteObject } from '@/lib/r2'

// Images on a planning board.
//
// These go through this route rather than straight from the browser to R2 on
// a presigned URL like deliverables do. A browser PUT to R2 only works from an
// origin the bucket's CORS rules list, so on a Vercel preview (or any domain
// but the live one) every image failed before it left the browser. Board
// images are already converted from HEIC and scaled to 2400px in the browser,
// so they are around a megabyte and fit well inside a function's 4.5MB body.

const MAX_BYTES = 4_200_000

export async function POST(request: Request) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const form = await request.formData().catch(() => null)
  const file = form?.get('file')
  const boardId = String(form?.get('boardId') ?? '')
  if (!boardId || !(file instanceof File)) return Response.json({ error: 'No image.' }, { status: 400 })
  if (!file.type.startsWith('image/')) return Response.json({ error: 'Images only.' }, { status: 400 })
  if (file.size > MAX_BYTES) return Response.json({ error: 'That image is too big. Try a smaller one.' }, { status: 413 })
  const width = Number(form?.get('width')) || null
  const height = Number(form?.get('height')) || null

  const supabase = await createServerSupabaseClient()
  const { data: board } = await supabase.from('plan_boards').select('id').eq('id', boardId).maybeSingle()
  if (!board) return Response.json({ error: 'That board is gone.' }, { status: 404 })

  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-120) || 'image'
  const key = `plans/${boardId}/${Date.now()}_${safeName}`
  try {
    await r2.send(new PutObjectCommand({
      Bucket: R2_BUCKET,
      Key: key,
      Body: Buffer.from(await file.arrayBuffer()),
      ContentType: file.type,
      CacheControl: 'private, max-age=31536000, immutable',
    }))
  } catch (e) {
    console.error('[planning/assets put]', e)
    return Response.json({ error: 'Storage refused the image.' }, { status: 502 })
  }

  const { data, error } = await supabase.from('plan_assets').insert({
    board_id: boardId,
    file_name: key,
    original_name: file.name.slice(0, 200),
    mime_type: file.type,
    size: file.size,
    width,
    height,
    status: 'ready',
  }).select('id').single()
  if (error) {
    await deleteObject(key).catch(() => {})
    console.error('[planning/assets insert]', error)
    return Response.json({ error: error.message }, { status: 500 })
  }
  const url = await signedDownloadUrl(key).catch(() => null)
  return Response.json({ asset: { id: data.id, url, width, height, name: file.name } })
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
