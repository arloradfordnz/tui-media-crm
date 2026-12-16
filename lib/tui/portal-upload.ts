import { after } from 'next/server'
import { sendPortalDeliveryEmail } from '@/lib/email'
import { APP_URL } from '@/lib/app-config'
import { isPhotoMime, makeThumb, markThumbReady } from '@/lib/thumbs'
import { attachmentKind } from './attachments'

// upload_to_portal: files Arlo dropped into the Tui chat, put into a client's
// portal. The bytes are already in R2 (tui_attachments, uploaded by the
// browser on drop), so this only writes the rows that point at them: a
// delivery_files row per file under a job's deliverable, exactly as the job
// page's upload does, or a client_photos row for the Photos gallery.
//
// It runs behind the Send button (CONFIRM_TOOLS), because the files become
// visible to the client and, for deliverables, the client is emailed.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DB = any

type Row = { id: string; storage_key: string; original_name: string; mime_type: string | null; size: number | null; status: string; poster_ready: boolean; used_at: string | null; used_for: string | null }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const VERSION_LABELS = ['first_cut', 'revised_cut', 'final_delivery', 'raw_files'] as const
const VERSION_NAMES: Record<string, string> = { first_cut: 'First Cut', revised_cut: 'Revised Cut', final_delivery: 'Final Delivery', raw_files: 'Raw Files' }

export function attachmentIds(input: Record<string, unknown>) {
  const raw = Array.isArray(input.attachment_ids) ? input.attachment_ids : []
  return [...new Set(raw.filter((x): x is string => typeof x === 'string' && UUID.test(x.trim())).map((x) => x.trim()))].slice(0, 200)
}

// Runs in the background where the request allows it, inline otherwise
// (after() throws outside a request, e.g. a script).
function later(fn: () => Promise<unknown>) {
  try { after(fn) } catch { void fn() }
}

// A big video can still be going up when Send is tapped. The PUT is the
// browser's, so all this can do is wait for its PATCH to land.
async function waitUntilReady(supabase: DB, ids: string[], maxMs: number): Promise<Row[]> {
  const deadline = Date.now() + maxMs
  for (;;) {
    const { data, error } = await supabase
      .from('tui_attachments')
      .select('id, storage_key, original_name, mime_type, size, status, poster_ready, used_at, used_for')
      .in('id', ids)
    if (error) throw new Error(error.message)
    const rows = (data ?? []) as Row[]
    if (rows.length < ids.length || rows.every((r) => r.status === 'ready') || Date.now() > deadline) return rows
    await new Promise((r) => setTimeout(r, 3000))
  }
}

async function resolveDeliverable(supabase: DB, input: Record<string, unknown>) {
  const deliverableId = typeof input.deliverable_id === 'string' ? input.deliverable_id.trim() : ''
  if (deliverableId) {
    const { data } = await supabase.from('deliverables').select('id, title, job_id').eq('id', deliverableId).maybeSingle()
    if (!data) return { error: 'No deliverable with that id. Check list_deliverables.' }
    return { deliverable: data as { id: string; title: string; job_id: string }, created: false }
  }
  const jobId = typeof input.job_id === 'string' ? input.job_id.trim() : ''
  const title = typeof input.deliverable_title === 'string' ? input.deliverable_title.trim() : ''
  if (!jobId || !title) return { error: 'Say where it goes: a deliverable_id, or a job_id with a deliverable_title.' }
  const { data: found } = await supabase.from('deliverables').select('id, title, job_id').eq('job_id', jobId).ilike('title', title.replace(/[\\%_]/g, (c) => '\\' + c)).limit(1)
  if (found?.[0]) return { deliverable: found[0] as { id: string; title: string; job_id: string }, created: false }
  const { data, error } = await supabase.from('deliverables').insert({ job_id: jobId, title, description: null }).select('id, title, job_id').single()
  if (error) return { error: error.message }
  return { deliverable: data as { id: string; title: string; job_id: string }, created: true }
}

export async function uploadToPortal(supabase: DB, input: Record<string, unknown>): Promise<string> {
  const ids = attachmentIds(input)
  if (!ids.length) return JSON.stringify({ error: 'attachment_ids is required: the ids from the [Attached ...] lines.' })
  const destination = input.destination === 'photos' ? 'photos' : 'deliverable'

  let rows: Row[]
  try {
    rows = await waitUntilReady(supabase, ids, 240000)
  } catch (e) {
    return JSON.stringify({ error: (e as Error).message })
  }
  if (rows.length < ids.length) return JSON.stringify({ error: 'Some of those attachments no longer exist (removed from the chat, or older than a few days). Ask Arlo to drop them in again.' })
  const pending = rows.filter((r) => r.status !== 'ready')
  if (pending.length) return JSON.stringify({ error: `Still uploading from Arlo's browser: ${pending.map((r) => r.original_name).join(', ')}. Keep the tab open and try again once it's done.` })
  const used = rows.filter((r) => r.used_at)
  if (used.length) return JSON.stringify({ error: `Already in a portal: ${used.map((r) => r.original_name).join(', ')}. Nothing was uploaded twice.` })

  // Keep the order Arlo gave them in.
  rows.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
  const now = new Date().toISOString()

  if (destination === 'photos') {
    const clientId = typeof input.client_id === 'string' ? input.client_id.trim() : ''
    if (!clientId) return JSON.stringify({ error: 'client_id is required for photos.' })
    const notPhotos = rows.filter((r) => attachmentKind(r.mime_type, r.original_name) !== 'image')
    if (notPhotos.length) return JSON.stringify({ error: `The Photos gallery takes photos only: ${notPhotos.map((r) => r.original_name).join(', ')}. Put videos under a job's deliverable.` })
    const { data: client } = await supabase.from('clients').select('id, name').eq('id', clientId).maybeSingle()
    if (!client) return JSON.stringify({ error: 'No client with that id.' })

    const { data: inserted, error } = await supabase.from('client_photos').insert(rows.map((r) => ({
      client_id: clientId,
      file_name: r.storage_key,
      original_name: r.original_name,
      mime_type: r.mime_type,
      size: r.size,
      status: 'ready',
    }))).select('id, file_name')
    if (error) return JSON.stringify({ error: error.message })
    await supabase.from('tui_attachments').update({ used_at: now, used_for: `client_photos:${clientId}` }).in('id', ids)
    for (const p of (inserted ?? []) as { id: string; file_name: string }[]) {
      later(() => makeThumb(p.file_name).then(() => markThumbReady(supabase, 'p', p.id)).catch((e) => console.error('[upload_to_portal thumb]', e)))
    }
    return JSON.stringify({
      success: true,
      uploaded: rows.length,
      files: rows.map((r) => r.original_name),
      where: `${client.name}'s Photos in the portal`,
      client: { id: client.id, name: client.name },
      emailed: null,
      note: 'Photos are not emailed; they appear in the portal gallery.',
    })
  }

  const resolved = await resolveDeliverable(supabase, input)
  if ('error' in resolved) return JSON.stringify({ error: resolved.error })
  const { deliverable, created } = resolved
  const versionLabel = VERSION_LABELS.includes(input.version_label as (typeof VERSION_LABELS)[number]) ? String(input.version_label) : 'first_cut'
  const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 2000) : null

  const { data: inserted, error } = await supabase.from('delivery_files').insert(rows.map((r) => ({
    deliverable_id: deliverable.id,
    file_name: r.storage_key,
    original_name: r.original_name,
    file_url: null,
    size: r.size,
    mime_type: r.mime_type,
    version_label: versionLabel,
    personal_note: note,
    delivery_status: 'sent',
    thumb_ready: attachmentKind(r.mime_type, r.original_name) === 'video' && r.poster_ready,
  }))).select('id, file_name, mime_type, original_name')
  if (error) return JSON.stringify({ error: error.message })
  await supabase.from('tui_attachments').update({ used_at: now, used_for: `deliverable:${deliverable.id}` }).in('id', ids)

  for (const f of (inserted ?? []) as { id: string; file_name: string; mime_type: string | null; original_name: string }[]) {
    if (isPhotoMime(f.mime_type, f.original_name)) {
      later(() => makeThumb(f.file_name).then(() => markThumbReady(supabase, 'd', f.id)).catch((e) => console.error('[upload_to_portal thumb]', e)))
    }
  }

  // The same email, activity and notification the job page's upload makes,
  // once for the batch.
  const { data: job } = await supabase.from('jobs').select('id, name, client_id, clients(name, email, portal_token)').eq('id', deliverable.job_id).single()
  const client = job?.clients as { name: string; email: string | null; portal_token: string | null } | null
  const portalUrl = client?.portal_token ? `${APP_URL}/portal/client/${client.portal_token}` : null
  const notify = input.notify_client !== false
  let emailed: string | null = null
  if (job && client) {
    try {
      if (notify && client.email && portalUrl) {
        await sendPortalDeliveryEmail(client.email, client.name, job.name, portalUrl, job.client_id, job.id, undefined, deliverable.title)
        emailed = client.email
      }
      await Promise.all([
        supabase.from('activities').insert(rows.map((r) => ({
          action: 'delivery_sent',
          details: `Delivery "${r.original_name}" sent to client for "${job.name}"`,
          job_id: job.id,
          client_id: job.client_id,
        }))),
        supabase.from('notifications').insert({
          title: 'Delivery Sent',
          message: `${rows.length === 1 ? 'New file' : `${rows.length} files`} delivered to client for "${job.name}"`,
          type: 'delivery_sent',
          job_id: job.id,
          client_id: job.client_id,
        }),
      ])
    } catch (e) {
      console.error('[upload_to_portal email]', e)
    }
  }

  return JSON.stringify({
    success: true,
    uploaded: rows.length,
    files: rows.map((r) => r.original_name),
    where: `${client?.name ?? 'the client'}'s portal, "${deliverable.title}"${created ? ' (new deliverable)' : ''}, as ${VERSION_NAMES[versionLabel]}`,
    job: job ? { id: job.id, name: job.name } : undefined,
    emailed,
    ...(notify && !emailed ? { note: client?.email ? 'Not emailed: the client has no portal link yet (send_portal_login sets one up).' : 'Not emailed: no email on the client record.' } : {}),
  })
}

// The Send card's wording: what goes where, and who hears about it.
export async function describeUpload(supabase: DB, input: Record<string, unknown>): Promise<string> {
  const ids = attachmentIds(input)
  const { data: atts } = ids.length
    ? await supabase.from('tui_attachments').select('id, original_name').in('id', ids)
    : { data: [] }
  const names = ((atts ?? []) as { original_name: string }[]).map((a) => `"${a.original_name}"`)
  const what = names.length === 0 ? 'these files' : names.length <= 3 ? names.join(', ') : `${names.length} files (${names.slice(0, 2).join(', ')} and ${names.length - 2} more)`

  if (input.destination === 'photos') {
    const { data: c } = await supabase.from('clients').select('name').eq('id', String(input.client_id ?? '')).maybeSingle()
    return `Put ${what} in ${c?.name ?? 'the client'}'s Photos in the portal. No email goes out.`
  }

  let where = 'the client\'s portal'
  let email = ''
  const deliverableId = typeof input.deliverable_id === 'string' ? input.deliverable_id : ''
  const sel = 'title, jobs(name, clients(name, email))'
  type D = { title: string; jobs: { name: string; clients: { name: string; email: string | null } } } | null
  if (deliverableId) {
    const { data } = await supabase.from('deliverables').select(sel).eq('id', deliverableId).maybeSingle()
    const d = data as D
    if (d) { where = `${d.jobs.clients.name}'s portal under "${d.title}" (${d.jobs.name})`; email = d.jobs.clients.email ?? '' }
  } else if (typeof input.job_id === 'string') {
    const { data } = await supabase.from('jobs').select('name, clients(name, email)').eq('id', input.job_id).maybeSingle()
    const j = data as { name: string; clients: { name: string; email: string | null } } | null
    if (j) { where = `${j.clients.name}'s portal under "${String(input.deliverable_title ?? '')}" (${j.name})`; email = j.clients.email ?? '' }
  }
  const label = VERSION_NAMES[String(input.version_label ?? 'first_cut')] ?? 'First Cut'
  const tell = input.notify_client === false ? ' No email goes out.' : email ? ` They get an email at ${email}.` : ''
  return `Put ${what} in ${where}, as ${label}.${tell}`
}
