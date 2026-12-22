import type { SupabaseClient } from '@supabase/supabase-js'
import { sendPortalDeliveryEmail } from '@/lib/email'
import { deleteObject } from '@/lib/r2'
import { thumbKey } from '@/lib/thumbs'
import { APP_URL } from '@/lib/app-config'

// Stored files, delivered to a job or kept on a client: the one implementation
// behind the API routes and Tui's tools.

type Db = SupabaseClient

export const DELIVERY_STATUSES = ['not_sent', 'sent', 'viewed', 'approved'] as const

/** Where a delivery's file lives in R2. */
export function deliveryStorageKey(deliverableId: string, fileName: string) {
  return `${deliverableId}/${Date.now()}_${fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}`
}

export async function deleteDeliveryFile(db: Db, fileId: string): Promise<{ error?: string; name?: string }> {
  // The row first: if that fails, the file is still there to play.
  const { data: file, error } = await db.from('delivery_files').delete().eq('id', fileId).select('file_name, original_name').maybeSingle()
  if (error) return { error: error.message }
  if (!file) return { error: 'File not found.' }
  if (file.file_name) await Promise.allSettled([deleteObject(file.file_name), deleteObject(thumbKey(file.file_name))])
  return { name: file.original_name as string }
}

export async function deleteClientPhoto(db: Db, photoId: string, clientId?: string): Promise<{ error?: string; notFound?: boolean; name?: string }> {
  let q = db.from('client_photos').delete().eq('id', photoId)
  if (clientId) q = q.eq('client_id', clientId)
  const { data: photo, error } = await q.select('file_name, original_name').maybeSingle()
  if (error) return { error: error.message }
  if (!photo) return { error: 'Not found.', notFound: true }
  await Promise.allSettled([deleteObject(photo.file_name), deleteObject(thumbKey(photo.file_name))])
  return { name: photo.original_name as string }
}

/** Set a file's delivery status. 'sent' also emails the client and logs it. */
export async function setDeliveryStatus(db: Db, fileId: string, status: string): Promise<{ error?: string; badRequest?: boolean; emailed?: string | null; emailFailed?: boolean }> {
  // Anything else would be written straight to the row and break every
  // status badge and the portal's approve button, which only know these four.
  if (!(DELIVERY_STATUSES as readonly string[]).includes(status)) return { error: `Unknown delivery status "${status}".`, badRequest: true }

  // A draft is delivered when it leaves 'not_sent', not when it was uploaded.
  // created_at is the date the reminders, retention and portal read, so
  // without this a draft held for a week is chased the day after it is sent.
  if (status !== 'not_sent') {
    const { error } = await db.from('delivery_files').update({ created_at: new Date().toISOString() }).eq('id', fileId).eq('delivery_status', 'not_sent')
    if (error) return { error: error.message }
  }

  const updates: Record<string, unknown> = { delivery_status: status }
  if (status === 'viewed') updates.viewed_at = new Date().toISOString()
  if (status === 'approved') updates.approved_at = new Date().toISOString()

  // One embedded read (file -> deliverable -> job -> client) instead of
  // three awaited one after another.
  const { data: file, error } = await db
    .from('delivery_files')
    .update(updates)
    .eq('id', fileId)
    .select('deliverables(job_id, title, jobs(name, client_id, clients(name, email, portal_token)))')
    .maybeSingle()
  if (error) return { error: error.message }
  if (!file) return { error: 'File not found.' }
  if (status !== 'sent') return {}

  type Row = { deliverables: { job_id: string; title: string; jobs: { name: string; client_id: string; clients: { name: string; email: string | null; portal_token: string | null } | null } | null } | null }
  const deliverable = (file as unknown as Row).deliverables
  const job = deliverable?.jobs
  if (!deliverable || !job) return { emailed: null }
  const client = job.clients
  const to = client?.email && client.portal_token ? client.email : null
  let emailFailed = false
  if (client && to) {
    emailFailed = !await sendPortalDeliveryEmail(to, client.name, job.name, `${APP_URL}/portal/client/${client.portal_token}`, job.client_id, deliverable.job_id, undefined, deliverable.title)
  }
  await Promise.all([
    db.from('activities').insert({ action: 'delivery_sent', details: `Delivery sent to client for "${job.name}"`, job_id: deliverable.job_id, client_id: job.client_id }),
    db.from('notifications').insert({ title: 'Delivery Sent', message: emailFailed ? `Delivery is in the portal for "${job.name}", but the email to the client failed` : `${to ? 'Delivery email sent' : 'Delivery shared'} to client for "${job.name}"`, type: 'delivery_sent', job_id: deliverable.job_id, client_id: job.client_id }),
  ])
  return emailFailed ? { emailed: null, emailFailed } : { emailed: to }
}
