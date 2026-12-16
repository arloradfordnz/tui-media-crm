import { NextRequest } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'
import { attachmentKind } from '@/lib/tui/attachments'
import { serverPreview } from '@/lib/tui/server-frames'

// What Tui looks at, made on the server, for a file the browser could not
// open (lib/tui/server-frames.ts). The browser calls this once the upload is
// in R2. Also writes the portal poster when the browser could not.

export const maxDuration = 60

export async function POST(request: NextRequest) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const { id } = await request.json()
  if (!id || typeof id !== 'string') return Response.json({ error: 'id is required.' }, { status: 400 })

  const supabase = await createServerSupabaseClient()
  const { data: row } = await supabase
    .from('tui_attachments')
    .select('storage_key, original_name, mime_type, status, poster_ready')
    .eq('id', id)
    .maybeSingle()
  if (!row) return Response.json({ error: 'Not found.' }, { status: 404 })
  if (row.status !== 'ready') return Response.json({ error: 'Still uploading.' }, { status: 409 })

  const kind = attachmentKind(row.mime_type ?? '', row.original_name ?? '')
  if (kind === 'file') return Response.json({ error: 'Not a photo or video.' }, { status: 400 })

  try {
    const out = await serverPreview(row.storage_key, kind, { makePoster: kind === 'video' && !row.poster_ready })
    if (out.posterMade) {
      await supabase.from('tui_attachments').update({ poster_ready: true }).eq('id', id)
    }
    return Response.json({ width: out.width, height: out.height, duration: out.duration, frames: out.frames })
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 422 })
  }
}
