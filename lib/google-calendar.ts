import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { getGoogleAccount, googleFetch, GoogleApiError, type GoogleAccount } from '@/lib/google'

// Two-way sync between the CRM calendar and one Google calendar, chosen in
// Settings. Replaces the iCloud pair (public link in, CalDAV out).
//
//   Google → CRM: every event on the calendar, inside the window, becomes an
//   events row with source = 'google'. Those rows are rewritten from Google on
//   every run, so edits to them belong in Google Calendar.
//
//   CRM → Google: every events row with source IS NULL (shoots mirrored from
//   jobs, events added on the calendar page or by Tui) is written to the
//   calendar. Each carries extendedProperties.private.crmEventId, which is how
//   the pull side knows to skip it, so nothing loops.
//
// No cron: every dashboard request calls syncGoogleCalendarIfStale(), which is
// one kv_cache read when fresh and a sync at most every SYNC_EVERY_MS.

export const SETTING_CALENDAR_ID = 'google_calendar_id'
export const SETTING_CALENDAR_NAME = 'google_calendar_name'
export const STATUS_KEY = 'google_calendar_status'
const SYNCED_AT_KEY = 'google_calendar_synced_at'
const SYNC_EVERY_MS = 5 * 60 * 1000

const SOURCE = 'google'
export const GOOGLE_EVENT_TYPE = 'google'
const TZ = 'Pacific/Auckland'
const API = 'https://www.googleapis.com/calendar/v3'

// Past events are left alone once they fall out of this window, so history
// survives; anything inside it is made to match Google exactly.
const WINDOW_PAST_DAYS = 30
const WINDOW_FUTURE_DAYS = 365
// A long all-day event (a week away) shows on each day, up to this many.
const MAX_DAYS_PER_EVENT = 14
// A first push with a lot to write finishes over the next few syncs.
const MAX_OPS_PER_RUN = 50

export type CalendarChoice = { id: string; name: string; primary: boolean }
export type SyncStatus = {
  at: string
  ok: boolean
  error?: string
  pulled?: { added: number; updated: number; removed: number }
  pushed?: { created: number; updated: number; removed: number; remaining: number }
}

type Row = { external_id: string; title: string; date: string; start_time: string | null; end_time: string | null; notes: string | null }
type EventRow = { id: string; title: string; date: string; start_time: string | null; end_time: string | null; notes: string | null }
type GEvent = {
  id: string
  status?: string
  summary?: string
  description?: string
  location?: string
  start?: { date?: string; dateTime?: string }
  end?: { date?: string; dateTime?: string }
  extendedProperties?: { private?: Record<string, string> }
}

// ── Time ─────────────────────────────────────────────────────────────────────

const nzDay = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: TZ })
const nzTime = (d: Date) => d.toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false })
// Same storage as an event made on the calendar page: the NZ day at UTC
// midnight in `date`, local wall-clock times as text.
const dayToDate = (day: string) => `${day}T00:00:00.000Z`
const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

const stripHtml = (s: string) => s.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim()

// ── Settings ─────────────────────────────────────────────────────────────────

/** Calendars on the account that the CRM can write to. */
export async function listGoogleCalendars(account: GoogleAccount): Promise<CalendarChoice[]> {
  const res = await googleFetch<{ items?: { id: string; summary: string; summaryOverride?: string; primary?: boolean; accessRole: string }[] }>(
    account, `${API}/users/me/calendarList?minAccessRole=writer`,
  )
  return (res.items ?? [])
    .map((c) => ({ id: c.id, name: c.summaryOverride || c.summary, primary: !!c.primary }))
    .sort((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name))
}

export async function getCalendarChoice(admin: SupabaseClient): Promise<{ id: string; name: string } | null> {
  const { data } = await admin.from('app_settings').select('key, value').in('key', [SETTING_CALENDAR_ID, SETTING_CALENDAR_NAME])
  const a = Object.fromEntries((data ?? []).map((r) => [r.key, r.value as string]))
  return a[SETTING_CALENDAR_ID] ? { id: a[SETTING_CALENDAR_ID], name: a[SETTING_CALENDAR_NAME] ?? a[SETTING_CALENDAR_ID] } : null
}

// ── Google → CRM ─────────────────────────────────────────────────────────────

function rowsFor(e: GEvent): Row[] {
  const title = e.summary?.trim() || 'Busy'
  const notes = [e.location, e.description ? stripHtml(e.description) : ''].filter(Boolean).join('\n') || null
  if (e.start?.dateTime) {
    const start = new Date(e.start.dateTime)
    const end = e.end?.dateTime ? new Date(e.end.dateTime) : null
    return [{ external_id: e.id, title, date: dayToDate(nzDay(start)), start_time: nzTime(start), end_time: end ? nzTime(end) : null, notes }]
  }
  // All-day: dates, and end.date is exclusive (a one-day event ends the next day).
  const first = e.start?.date
  if (!first) return []
  const last = e.end?.date ?? addDays(first, 1)
  const rows: Row[] = []
  for (let day = first, i = 0; day < last && i < MAX_DAYS_PER_EVENT; day = addDays(day, 1), i++) {
    rows.push({ external_id: i === 0 ? e.id : `${e.id}:${day}`, title, date: dayToDate(day), start_time: null, end_time: null, notes })
  }
  return rows
}

async function fetchGoogleRows(account: GoogleAccount, calendarId: string, now: Date): Promise<Row[]> {
  const rows: Row[] = []
  let pageToken: string | undefined
  do {
    const params = new URLSearchParams({
      timeMin: new Date(now.getTime() - WINDOW_PAST_DAYS * 86400000).toISOString(),
      timeMax: new Date(now.getTime() + WINDOW_FUTURE_DAYS * 86400000).toISOString(),
      // Recurring events arrive expanded, one instance each, with their own ids.
      singleEvents: 'true',
      maxResults: '2500',
    })
    if (pageToken) params.set('pageToken', pageToken)
    const page = await googleFetch<{ items?: GEvent[]; nextPageToken?: string }>(account, `${API}/calendars/${encodeURIComponent(calendarId)}/events?${params}`)
    for (const e of page.items ?? []) {
      if (e.status === 'cancelled') continue
      // Written there by the CRM (below). Mirroring it back would double it.
      if (e.extendedProperties?.private?.crmEventId) continue
      rows.push(...rowsFor(e))
    }
    pageToken = page.nextPageToken
  } while (pageToken)
  return rows
}

async function pull(admin: SupabaseClient, account: GoogleAccount | null, calendarId: string | null, now: Date) {
  const windowStart = dayToDate(nzDay(new Date(now.getTime() - WINDOW_PAST_DAYS * 86400000)))
  const { data: existing } = await admin
    .from('events')
    .select('id, external_id, title, date, start_time, end_time, notes')
    .eq('source', SOURCE)
    .gte('date', windowStart)

  // Disconnected, or no calendar chosen: take the mirrored events back off.
  if (!account || !calendarId) {
    const ids = (existing ?? []).map((e) => e.id)
    if (ids.length) await admin.from('events').delete().in('id', ids)
    return { added: 0, updated: 0, removed: ids.length }
  }

  const wanted = new Map((await fetchGoogleRows(account, calendarId, now)).map((r) => [r.external_id, r]))
  const have = new Map((existing ?? []).map((e) => [e.external_id as string, e]))

  const toInsert: Row[] = []
  const toUpdate: (Row & { id: string })[] = []
  for (const [key, row] of wanted) {
    const cur = have.get(key)
    if (!cur) { toInsert.push(row); continue }
    if (cur.title !== row.title || cur.start_time !== row.start_time || cur.end_time !== row.end_time
      || cur.notes !== row.notes || new Date(cur.date).getTime() !== new Date(row.date).getTime()) {
      toUpdate.push({ ...row, id: cur.id })
    }
  }
  const toDelete = [...have.entries()].filter(([key]) => !wanted.has(key)).map(([, e]) => e.id)

  await Promise.all([
    toInsert.length ? admin.from('events').insert(toInsert.map((r) => ({ ...r, source: SOURCE, event_type: GOOGLE_EVENT_TYPE }))) : null,
    toDelete.length ? admin.from('events').delete().in('id', toDelete) : null,
    ...toUpdate.map(({ id, ...r }) => admin.from('events').update(r).eq('id', id)),
  ])
  return { added: toInsert.length, updated: toUpdate.length, removed: toDelete.length }
}

// ── CRM → Google ─────────────────────────────────────────────────────────────

function googleBody(e: EventRow) {
  const day = nzDay(new Date(e.date))
  let start: object
  let end: object
  if (e.start_time) {
    // Wall-clock times with the zone; Google works out the offset (and DST).
    let endTime = e.end_time && e.end_time > e.start_time ? e.end_time : null
    if (!endTime) {
      const [h, m] = e.start_time.split(':').map(Number)
      endTime = `${String(Math.min(h + 1, 23)).padStart(2, '0')}:${String(h + 1 > 23 ? 59 : m).padStart(2, '0')}`
    }
    start = { dateTime: `${day}T${e.start_time}:00`, timeZone: TZ }
    end = { dateTime: `${day}T${endTime}:00`, timeZone: TZ }
  } else {
    start = { date: day }
    end = { date: addDays(day, 1) }
  }
  return {
    summary: e.title,
    description: e.notes ?? undefined,
    start,
    end,
    extendedProperties: { private: { crmEventId: e.id } },
  }
}

const hashOf = (e: EventRow, calendarId: string) =>
  createHash('sha1').update(JSON.stringify([e.title, nzDay(new Date(e.date)), e.start_time, e.end_time, e.notes, calendarId])).digest('hex')

const eventUrl = (calendarId: string, eventId?: string) =>
  `${API}/calendars/${encodeURIComponent(calendarId)}/events${eventId ? `/${encodeURIComponent(eventId)}` : ''}`

async function deleteRemote(account: GoogleAccount, calendarId: string, googleId: string) {
  try {
    await googleFetch(account, eventUrl(calendarId, googleId), { method: 'DELETE' })
  } catch (err) {
    // Already gone (deleted by hand in Google) is the outcome that was wanted.
    if (err instanceof GoogleApiError && (err.status === 404 || err.status === 410)) return
    throw err
  }
}

async function push(admin: SupabaseClient, account: GoogleAccount, calendarId: string | null, opts: { removeAll?: boolean; now: Date }) {
  const [{ data: events }, { data: pushed }] = await Promise.all([
    admin.from('events').select('id, title, date, start_time, end_time, notes').is('source', null),
    admin.from('google_calendar_push').select('event_id, google_event_id, calendar_id, hash'),
  ])
  const live = new Map((events ?? []).map((e) => [e.id as string, e as EventRow]))
  const have = new Map((pushed ?? []).map((p) => [p.event_id as string, p]))
  const windowStart = opts.now.getTime() - WINDOW_PAST_DAYS * 86400000

  type Op =
    | { kind: 'delete'; id: string; googleId: string; calendarId: string; forget: boolean }
    | { kind: 'insert'; id: string; event: EventRow; hash: string }
    | { kind: 'update'; id: string; googleId: string; event: EventRow; hash: string }
  const ops: Op[] = []

  for (const [id, p] of have) {
    const moved = !!calendarId && p.calendar_id !== calendarId
    if (opts.removeAll || !calendarId || !live.has(id) || moved) {
      ops.push({ kind: 'delete', id, googleId: p.google_event_id, calendarId: p.calendar_id, forget: true })
    }
  }
  if (!opts.removeAll && calendarId) {
    for (const [id, event] of live) {
      const p = have.get(id)
      const hash = hashOf(event, calendarId)
      if (p && p.calendar_id === calendarId) {
        if (p.hash !== hash) ops.push({ kind: 'update', id, googleId: p.google_event_id, event, hash })
        continue
      }
      // Past events that never made it to Google stay off it.
      if (new Date(event.date).getTime() < windowStart) continue
      ops.push({ kind: 'insert', id, event, hash })
    }
  }

  const batch = ops.slice(0, MAX_OPS_PER_RUN)
  const result = { created: 0, updated: 0, removed: 0, remaining: ops.length - batch.length }
  const at = opts.now.toISOString()

  const insert = async (id: string, event: EventRow, hash: string) => {
    const created = await googleFetch<{ id: string }>(account, eventUrl(calendarId!), { method: 'POST', body: JSON.stringify(googleBody(event)) })
    await admin.from('google_calendar_push').upsert({ event_id: id, google_event_id: created.id, calendar_id: calendarId, hash, pushed_at: at })
  }

  for (const op of batch) {
    if (op.kind === 'delete') {
      await deleteRemote(account, op.calendarId, op.googleId)
      await admin.from('google_calendar_push').delete().eq('event_id', op.id)
      result.removed++
    } else if (op.kind === 'insert') {
      await insert(op.id, op.event, op.hash)
      result.created++
    } else {
      try {
        await googleFetch(account, eventUrl(calendarId!, op.googleId), { method: 'PUT', body: JSON.stringify(googleBody(op.event)) })
        await admin.from('google_calendar_push').update({ hash: op.hash, pushed_at: at }).eq('event_id', op.id)
        result.updated++
      } catch (err) {
        // Deleted by hand in Google: the CRM still has it, so put it back.
        if (!(err instanceof GoogleApiError && (err.status === 404 || err.status === 410))) throw err
        await insert(op.id, op.event, op.hash)
        result.created++
      }
    }
  }
  return result
}

// ── Running it ───────────────────────────────────────────────────────────────

/**
 * Google → CRM, then CRM → Google, and the outcome recorded for the Settings
 * card. `removeAll` takes everything the CRM wrote back off Google (used when
 * disconnecting). Never throws.
 */
export async function syncGoogleCalendar(admin: SupabaseClient, opts: { removeAll?: boolean } = {}): Promise<SyncStatus> {
  const now = new Date()
  const at = now.toISOString()
  // Stamp first, so a slow Google is not retried by every request meanwhile.
  await admin.from('kv_cache').upsert({ key: SYNCED_AT_KEY, value: { at }, updated_at: at })

  const status: SyncStatus = { at, ok: true }
  try {
    const account = await getGoogleAccount()
    const choice = opts.removeAll ? null : await getCalendarChoice(admin)
    status.pulled = await pull(admin, account, choice?.id ?? null, now)
    if (account) status.pushed = await push(admin, account, choice?.id ?? null, { removeAll: opts.removeAll, now })
  } catch (err) {
    status.ok = false
    status.error = err instanceof Error ? err.message : String(err)
    console.error('[google-calendar] sync failed:', status.error)
  }
  await admin.from('kv_cache').upsert({ key: STATUS_KEY, value: status, updated_at: at })
  return status
}

/** Sync unless the last one was under five minutes ago. Never throws. */
export async function syncGoogleCalendarIfStale(admin: SupabaseClient | null): Promise<void> {
  if (!admin) return
  try {
    const { data } = await admin.from('kv_cache').select('value').eq('key', SYNCED_AT_KEY).maybeSingle()
    const last = (data?.value as { at?: string } | null)?.at
    if (last && Date.now() - new Date(last).getTime() < SYNC_EVERY_MS) return
    await syncGoogleCalendar(admin)
  } catch (err) {
    console.error('[google-calendar] sync failed:', err)
  }
}
