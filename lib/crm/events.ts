import type { SupabaseClient } from '@supabase/supabase-js'

// Calendar events: the one implementation behind the Calendar page's buttons
// (app/actions/events.ts) and the MCP tools (lib/mcp/tools.ts). Both pass in
// the Supabase client they are entitled to use: the dashboard its signed-in
// (RLS) client, the MCP server the service-role client after it has verified
// the OAuth token. This file never decides who may write, only what a write is.
//
// Writing an events row is what puts something on the calendar: rows with
// source IS NULL are pushed to the chosen Google calendar by
// lib/google-calendar.ts. The dashboard triggers that push lazily from its
// layout; the MCP tools trigger it straight after the write
// (lib/crm/calendar.ts).

type Db = SupabaseClient

export const EVENT_TYPES = ['shoot', 'meeting', 'deadline', 'personal'] as const

// Rows that are not the CRM's to change: mirrored from a calendar (rewritten on
// every sync, so an edit or a delete would be undone) or the Instagram posting
// log. The calendar page hides edit and delete for exactly these.
const READ_ONLY_TYPES = new Set(['iphone', 'google', 'post'])

export const EVENT_COLUMNS = 'id, title, event_type, date, start_time, end_time, notes, job_id, client_id, source, jobs(name), clients(name)'

export type EventInput = {
  title: string
  eventType?: string | null
  /** YYYY-MM-DD, the NZ day. Stored as that day at UTC midnight, the same as an event made on the calendar page. */
  date: string
  startTime?: string | null
  endTime?: string | null
  notes?: string | null
  jobId?: string | null
  clientId?: string | null
}

export type EventPatch = {
  title?: string
  eventType?: string
  date?: string
  startTime?: string | null
  endTime?: string | null
  notes?: string | null
  jobId?: string | null
  clientId?: string | null
}

export type EventSummary = { id: string; title: string; date: string; event_type: string; job_id: string | null; client_id: string | null }
type Result<T> = ({ error: string } & Partial<Record<keyof T, never>>) | ({ error?: undefined } & T)

function toIso(date: string): string | null {
  const d = new Date(date)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/**
 * A shoot only counts toward a retainer month if the event knows whose it is.
 * A job always belongs to one client, so picking a job decides the client and
 * overrides whatever was picked separately: an event can never point at one
 * client's name and another client's job.
 */
export async function resolveEventLinks(db: Db, jobId: string | null | undefined, clientId: string | null | undefined) {
  if (jobId) {
    const { data: job } = await db.from('jobs').select('client_id').eq('id', jobId).maybeSingle()
    return { jobId, clientId: (job?.client_id as string | null) ?? (clientId || null) }
  }
  return { jobId: null, clientId: clientId || null }
}

export async function createEvent(db: Db, input: EventInput): Promise<Result<{ event: EventSummary }>> {
  const title = input.title?.trim()
  if (!title || !input.date) return { error: 'Title and date are required.' }
  const date = toIso(input.date)
  if (!date) return { error: `"${input.date}" is not a date. Use YYYY-MM-DD.` }

  const { jobId, clientId } = await resolveEventLinks(db, input.jobId, input.clientId)
  const { data, error } = await db.from('events').insert({
    title,
    event_type: input.eventType || 'personal',
    date,
    start_time: input.startTime || null,
    end_time: input.endTime || null,
    notes: input.notes || null,
    job_id: jobId,
    client_id: clientId,
  }).select('id, title, date, event_type, job_id, client_id').single()
  if (error || !data) return { error: error?.message ?? 'The event could not be saved.' }
  return { event: data as EventSummary }
}

/**
 * Change an event. A key left out is left alone; null clears (times, notes,
 * links). Passing jobId sets the client from the job; unlinking the job also
 * unlinks the client unless one is given.
 */
export async function updateEvent(db: Db, eventId: string, patch: EventPatch): Promise<Result<{ event: EventSummary }>> {
  const { data: current } = await db.from('events').select('id, event_type').eq('id', eventId).maybeSingle()
  if (!current) return { error: 'Event not found.' }
  if (READ_ONLY_TYPES.has(current.event_type as string)) {
    return { error: 'That event is mirrored from another calendar (or is a post log entry), so changing it here would be undone by the next sync. Change it at the source.' }
  }

  const updates: Record<string, unknown> = {}
  if (patch.title !== undefined) {
    if (!patch.title.trim()) return { error: 'Title cannot be empty.' }
    updates.title = patch.title.trim()
  }
  if (patch.eventType !== undefined) updates.event_type = patch.eventType
  if (patch.date !== undefined) {
    const date = toIso(patch.date)
    if (!date) return { error: `"${patch.date}" is not a date. Use YYYY-MM-DD.` }
    updates.date = date
  }
  if (patch.startTime !== undefined) updates.start_time = patch.startTime || null
  if (patch.endTime !== undefined) updates.end_time = patch.endTime || null
  if (patch.notes !== undefined) updates.notes = patch.notes || null
  if (patch.jobId !== undefined) {
    const links = await resolveEventLinks(db, patch.jobId, patch.clientId)
    updates.job_id = links.jobId
    // With no job, the client is whatever was passed (null when unlinking).
    updates.client_id = patch.jobId ? links.clientId : (patch.clientId || null)
  } else if (patch.clientId !== undefined) {
    updates.client_id = patch.clientId || null
  }
  if (Object.keys(updates).length === 0) return { error: 'Nothing to change.' }

  const { data, error } = await db.from('events').update(updates).eq('id', eventId)
    .select('id, title, date, event_type, job_id, client_id').maybeSingle()
  if (error) return { error: error.message }
  if (!data) return { error: 'Event not found.' }
  return { event: data as EventSummary }
}

export async function deleteEvent(db: Db, eventId: string): Promise<Result<{ deleted: { id: string; title: string } }>> {
  const { data: current } = await db.from('events').select('id, title, event_type').eq('id', eventId).maybeSingle()
  if (!current) return { error: 'Event not found.' }
  if (READ_ONLY_TYPES.has(current.event_type as string)) {
    return { error: 'That event is mirrored from another calendar (or is a post log entry), so deleting it here would be undone by the next sync. Delete it at the source.' }
  }
  const { error } = await db.from('events').delete().eq('id', eventId)
  if (error) return { error: error.message }
  return { deleted: { id: current.id as string, title: current.title as string } }
}
