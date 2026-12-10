import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'
import { signedDownloadUrlAttachment } from '@/lib/r2'
import { NextRequest, NextResponse } from 'next/server'

// The dashboard's Download button for a delivered file. Uploads go straight to
// R2 and leave file_url null, so the old <a href={fileUrl}> pointed at "" and
// the browser saved the job page itself under the video's name. This signs a
// fresh link to the stored object, the exact bytes that were uploaded, and
// sends the browser there to save it.
export async function GET(request: NextRequest) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const id = request.nextUrl.searchParams.get('id')
  if (!id) return NextResponse.json({ error: 'id is required.' }, { status: 400 })

  const supabase = await createServerSupabaseClient()
  const { data: file } = await supabase
    .from('delivery_files')
    .select('file_name, original_name, file_url, archived_at')
    .eq('id', id)
    .single()

  if (!file) return NextResponse.json({ error: 'File not found.' }, { status: 404 })
  if (file.archived_at) return NextResponse.json({ error: 'This file has been archived and is no longer stored.' }, { status: 410 })

  // Legacy rows hosted elsewhere (Vimeo and the like) keep their own link.
  if (file.file_url && /^https?:\/\//.test(file.file_url)) return NextResponse.redirect(file.file_url)
  if (!file.file_name) return NextResponse.json({ error: 'File not found.' }, { status: 404 })

  const url = await signedDownloadUrlAttachment(file.file_name, file.original_name || undefined, 60 * 15)
  return NextResponse.redirect(url)
}
