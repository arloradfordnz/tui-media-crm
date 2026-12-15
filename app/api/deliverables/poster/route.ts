import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'
import { signedUploadUrl } from '@/lib/r2'
import { isVideoMime, markThumbReady, thumbKey } from '@/lib/thumbs'

// A video's poster frame. The browser that uploaded the video grabs a frame
// from the local file (lib/video-poster.ts) and sends it straight to R2,
// beside the photo previews at thumbs/<key>.jpg. The portal then shows that
// still instead of loading every video to find its first frame.

// POST { fileId } → a presigned PUT for the poster.
export async function POST(request: Request) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const { fileId } = await request.json()
  if (!fileId) return Response.json({ error: 'fileId is required.' }, { status: 400 })
  const supabase = await createServerSupabaseClient()
  const { data: file } = await supabase.from('delivery_files').select('file_name, mime_type, original_name').eq('id', fileId).single()
  if (!file?.file_name || !isVideoMime(file.mime_type, file.original_name)) return Response.json({ error: 'Not a video.' }, { status: 400 })
  try {
    return Response.json({ uploadUrl: await signedUploadUrl(thumbKey(file.file_name), 'image/jpeg', 15 * 60) })
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 500 })
  }
}

// PATCH { fileId } once the PUT has landed.
export async function PATCH(request: Request) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const { fileId } = await request.json()
  if (!fileId) return Response.json({ error: 'fileId is required.' }, { status: 400 })
  const supabase = await createServerSupabaseClient()
  await markThumbReady(supabase, 'd', fileId)
  return Response.json({ ok: true })
}
