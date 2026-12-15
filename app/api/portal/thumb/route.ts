import { createAdminClient } from '@/lib/supabase-admin'
import { signedDownloadUrl } from '@/lib/r2'
import { isVideoMime, makeThumb, markThumbReady, signedThumbUrl, thumbExists, verifyThumbRequest } from '@/lib/thumbs'

// A gallery tile whose preview isn't in R2 yet lands here (the <img> falls
// back to this URL on error). Makes the preview, stores it, and redirects to
// it; if the file can't be previewed, redirects to the original instead.
export const maxDuration = 60

export async function GET(request: Request) {
  const u = new URL(request.url)
  const kind = u.searchParams.get('k') ?? ''
  const id = u.searchParams.get('f') ?? ''
  if (!verifyThumbRequest(kind, id, u.searchParams.get('e') ?? '', u.searchParams.get('s') ?? '')) {
    return new Response('Not found', { status: 404 })
  }
  const admin = createAdminClient()
  if (!admin) return new Response('Unavailable', { status: 503 })

  const { data: row } = kind === 'd'
    ? await admin.from('delivery_files').select('file_name, archived_at, mime_type, original_name').eq('id', id).single()
    : await admin.from('client_photos').select('file_name').eq('id', id).single()
  const key = row?.file_name as string | undefined
  if (!key || (row as { archived_at?: string | null }).archived_at) return new Response('Not found', { status: 404 })
  // Never for a video: makeThumb reads the whole object into memory, and the
  // fallback below would hand an <img> the full video.
  const r = row as { mime_type?: string | null; original_name?: string | null }
  if (kind === 'd' && isVideoMime(r.mime_type, r.original_name)) return new Response('Not found', { status: 404 })

  let target: string
  try {
    if (!(await thumbExists(key))) await makeThumb(key)
    await markThumbReady(admin, kind, id)
    target = await signedThumbUrl(key)
  } catch (e) {
    console.error('[portal/thumb]', key, e)
    target = await signedDownloadUrl(key, 60 * 60)
  }
  return new Response(null, { status: 302, headers: { Location: target, 'Cache-Control': 'private, max-age=3000' } })
}
