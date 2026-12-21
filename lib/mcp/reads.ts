import type { SupabaseClient } from '@supabase/supabase-js'
import { CLIENT_SUMMARY_COLUMNS } from '@/lib/crm/clients'
import { EVENT_COLUMNS } from '@/lib/crm/events'

// Read queries behind the MCP list_* / get_* tools. Columns are listed
// explicitly so link secrets (clients.portal_token, jobs.portal_token,
// proposals.token) can never be returned.

type Db = SupabaseClient
const clamp = (n: number | undefined, def = 25) => Math.min(Math.max(n ?? def, 1), 100)
// A term goes inside a PostgREST filter string, where a comma or bracket would start a new condition.
const term = (q: string) => q.replace(/[,()]/g, ' ').replace(/[\\%_]/g, (c) => '\\' + c).trim()

const APPLICATION = 'sells, interest, customer_value_band, ad_spend_band, decision_maker, capacity, timeline, legal_name, entity_type, notes, portal_invited_at'
const JOB_COLUMNS = 'id, name, client_id, job_type, status, shoot_date, shoot_location, quote_value, expected_amount, expected_payment_date, estimated_hours, notes, delivered_at, paid_at, created_at, clients(name)'

export async function listClients(db: Db, o: { query?: string; status?: string; limit?: number }) {
  let q = db.from('clients').select(CLIENT_SUMMARY_COLUMNS).order('name').limit(clamp(o.limit))
  if (o.status) q = q.eq('status', o.status)
  const t = term(o.query ?? '')
  if (t) q = q.or(`name.ilike.%${t}%,email.ilike.%${t}%,contact_person.ilike.%${t}%`)
  const { data, error } = await q
  return error ? { error: error.message } : { clients: data }
}

export async function getClient(db: Db, id: string, o: { leadOnly?: boolean } = {}) {
  const { data: client, error } = await db.from('clients').select(`${CLIENT_SUMMARY_COLUMNS}, ${APPLICATION}`).eq('id', id).maybeSingle()
  if (error) return { error: error.message }
  if (!client) return { error: 'Client not found.' }
  if (o.leadOnly && (client as unknown as { status: string }).status !== 'lead') return { error: 'That client is not a lead. Use get_client.' }
  const [jobs, events, documents] = await Promise.all([
    db.from('jobs').select('id, name, status, job_type, shoot_date, quote_value').eq('client_id', id).order('created_at', { ascending: false }).limit(50),
    db.from('events').select('id, title, event_type, date, start_time, end_time').eq('client_id', id).gte('date', new Date().toISOString()).order('date').limit(20),
    db.from('documents').select('id, name, doc_type, sent_at, viewed_at').eq('client_id', id).order('created_at', { ascending: false }).limit(20),
  ])
  return { client, jobs: jobs.data ?? [], upcoming_events: events.data ?? [], documents: documents.data ?? [] }
}

export async function listLeads(db: Db, o: { query?: string; limit?: number }) {
  let q = db.from('clients').select(`${CLIENT_SUMMARY_COLUMNS}, ${APPLICATION}`).eq('status', 'lead').order('first_contact', { ascending: false, nullsFirst: false }).limit(clamp(o.limit))
  const t = term(o.query ?? '')
  if (t) q = q.or(`name.ilike.%${t}%,email.ilike.%${t}%,contact_person.ilike.%${t}%`)
  const { data, error } = await q
  return error ? { error: error.message } : { leads: data }
}

export async function listJobs(db: Db, o: { client_id?: string; status?: string; query?: string; limit?: number }) {
  let q = db.from('jobs').select(JOB_COLUMNS).order('created_at', { ascending: false }).limit(clamp(o.limit))
  if (o.client_id) q = q.eq('client_id', o.client_id)
  if (o.status) q = q.eq('status', o.status)
  const t = term(o.query ?? '')
  if (t) q = q.ilike('name', `%${t}%`)
  const { data, error } = await q
  return error ? { error: error.message } : { jobs: data }
}

export async function getJob(db: Db, id: string) {
  const { data: job, error } = await db.from('jobs').select(JOB_COLUMNS).eq('id', id).maybeSingle()
  if (error) return { error: error.message }
  if (!job) return { error: 'Job not found.' }
  const [tasks, deliverables, proposals, events] = await Promise.all([
    db.from('job_tasks').select('id, phase, title, completed, due_date').eq('job_id', id).order('sort_order'),
    db.from('deliverables').select('id, title, completed').eq('job_id', id),
    db.from('proposals').select('id, status, total_value, sent_at, responded_at').eq('job_id', id).order('created_at', { ascending: false }),
    db.from('events').select('id, title, event_type, date, start_time, end_time').eq('job_id', id).order('date'),
  ])
  return { job, tasks: tasks.data ?? [], deliverables: deliverables.data ?? [], proposals: proposals.data ?? [], events: events.data ?? [] }
}

export async function listEvents(db: Db, o: { from_date?: string; to_date?: string; event_type?: string; client_id?: string; job_id?: string; limit?: number }) {
  const from = o.from_date ?? new Date().toLocaleDateString('en-CA', { timeZone: 'Pacific/Auckland' })
  const to = o.to_date ?? new Date(Date.now() + 30 * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Pacific/Auckland' })
  let q = db.from('events').select(EVENT_COLUMNS).gte('date', `${from}T00:00:00.000Z`).lte('date', `${to}T23:59:59.999Z`).order('date').order('start_time').limit(clamp(o.limit, 50))
  if (o.event_type) q = q.eq('event_type', o.event_type)
  if (o.client_id) q = q.eq('client_id', o.client_id)
  if (o.job_id) q = q.eq('job_id', o.job_id)
  const { data, error } = await q
  return error ? { error: error.message } : { events: data }
}

export async function getEvent(db: Db, id: string) {
  const { data, error } = await db.from('events').select(`${EVENT_COLUMNS}, shot_list`).eq('id', id).maybeSingle()
  if (error) return { error: error.message }
  return data ? { event: data } : { error: 'Event not found.' }
}
