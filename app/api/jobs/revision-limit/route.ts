import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'
import { NextRequest } from 'next/server'

export async function PATCH(request: NextRequest) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const supabase = await createServerSupabaseClient()
  const { jobId, revisionLimit } = await request.json().catch(() => ({}))

  if (!jobId || revisionLimit === undefined) {
    return Response.json({ error: 'Job ID and revision limit are required.' }, { status: 400 })
  }
  // A whole number from 0 up. A string or a negative went straight into the
  // column before, and the portal's "revisions left" maths went with it.
  const limit = Number(revisionLimit)
  if (!Number.isInteger(limit) || limit < 0 || limit > 100) {
    return Response.json({ error: 'Revision limit must be a whole number from 0 to 100.' }, { status: 400 })
  }

  const { error } = await supabase.from('jobs').update({ revision_limit: limit }).eq('id', jobId)
  if (error) return Response.json({ error: error.message }, { status: 500 })
  return Response.json({ ok: true })
}
