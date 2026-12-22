import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'
import { setDeliveryStatus } from '@/lib/crm/files'
import { NextRequest } from 'next/server'

export async function PATCH(request: NextRequest) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const supabase = await createServerSupabaseClient()
  const { fileId, status } = await request.json().catch(() => ({}))
  if (!fileId || !status) {
    return Response.json({ error: 'File ID and status are required.' }, { status: 400 })
  }
  const res = await setDeliveryStatus(supabase, fileId, status)
  if (res.error) return Response.json({ error: res.error }, { status: res.badRequest ? 400 : 500 })
  return Response.json({ ok: true })
}
