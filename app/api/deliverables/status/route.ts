import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'
import { sendPortalDeliveryEmail } from '@/lib/email'
import { NextRequest } from 'next/server'
import { APP_URL } from '@/lib/app-config'

const STATUSES = new Set(['not_sent', 'sent', 'viewed', 'approved'])

export async function PATCH(request: NextRequest) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const supabase = await createServerSupabaseClient()
  const { fileId, status } = await request.json().catch(() => ({}))

  if (!fileId || !status) {
    return Response.json({ error: 'File ID and status are required.' }, { status: 400 })
  }
  // Anything else would be written straight to the row and break every
  // status badge and the portal's approve button, which only know these four.
  if (!STATUSES.has(status)) {
    return Response.json({ error: `Unknown delivery status "${status}".` }, { status: 400 })
  }

  const updates: Record<string, unknown> = { delivery_status: status }
  if (status === 'viewed') updates.viewed_at = new Date().toISOString()
  if (status === 'approved') updates.approved_at = new Date().toISOString()

  const { error } = await supabase.from('delivery_files').update(updates).eq('id', fileId)
  if (error) return Response.json({ error: error.message }, { status: 500 })

  if (status === 'sent') {
    // One embedded read (file -> deliverable -> job -> client) instead of
    // three awaited one after another.
    const { data: file } = await supabase
      .from('delivery_files')
      .select('deliverables(job_id, title, jobs(name, client_id, clients(name, email, portal_token)))')
      .eq('id', fileId)
      .maybeSingle()

    type Row = { deliverables: { job_id: string; title: string; jobs: { name: string; client_id: string; clients: { name: string; email: string | null; portal_token: string | null } | null } | null } | null }
    const deliverable = (file as unknown as Row | null)?.deliverables
    const job = deliverable?.jobs
    if (deliverable && job) {
      const client = job.clients
      if (client?.email && client.portal_token) {
        const portalUrl = `${APP_URL}/portal/client/${client.portal_token}`
        await sendPortalDeliveryEmail(client.email, client.name, job.name, portalUrl, job.client_id, deliverable.job_id, undefined, deliverable.title)
      }
      await Promise.all([
        supabase.from('activities').insert({
          action: 'delivery_sent',
          details: `Delivery sent to client for "${job.name}"`,
          job_id: deliverable.job_id,
          client_id: job.client_id,
        }),
        supabase.from('notifications').insert({
          title: 'Delivery Sent',
          message: `Delivery email sent to client for "${job.name}"`,
          type: 'delivery_sent',
          job_id: deliverable.job_id,
          client_id: job.client_id,
        }),
      ])
    }
  }

  return Response.json({ ok: true })
}
