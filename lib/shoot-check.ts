// After a shoot: did it happen, and where was it.
//
// Your week asks once the shoot should be over, and only when the CRM can't
// tell for itself. Pure functions over rows lib/attention.ts has already
// fetched; the answers are saved by lib/crm/shoot-outcome.ts.

import { eventDay } from '@/lib/shoot-pack'
import { addDays } from '@/lib/format'

/** How long after a shoot it is still worth asking about. */
export const SHOOT_CHECK_DAYS = 14

export type ShootOutcome = 'happened' | 'missed'

export type ShootRow = {
  id: string
  title: string
  event_type: string
  date: string
  start_time: string | null
  end_time: string | null
  notes: string | null
  client_id: string | null
  job_id: string | null
  shoot_outcome: ShootOutcome | null
  location: string | null
  clients: { name: string } | null
  jobs: {
    id: string
    name: string
    status: string | null
    shoot_date: string | null
    shoot_location: string | null
    job_locations: { shoot_date: string | null }[] | null
  } | null
}

export type ShootCheck = {
  /** The event the answer is saved on; the one with a job if there is one. */
  eventId: string
  title: string
  clientName: string | null
  jobId: string | null
  jobName: string | null
  day: string
  startTime: string | null
  endTime: string | null
  /** What to ask first. */
  ask: 'outcome' | 'location'
  hasLocation: boolean
}

// A job this far along has footage in it.
const PAST_SHOOTING = new Set(['editing', 'review', 'approved', 'delivered', 'live', 'handed_over'])

const minutes = (t: string) => {
  const [h, m] = t.split(':').map(Number)
  return h * 60 + (m || 0)
}

/** Whether a shoot should be over: past its end time, two hours after a start
 *  with no end, or 5pm when it has no times. `nowMinutes` is NZ time of day. */
export function shootIsOver(e: { date: string; start_time: string | null; end_time: string | null }, todayISO: string, nowMinutes: number): boolean {
  const day = eventDay(e.date)
  if (day !== todayISO) return day < todayISO
  const end = e.end_time ? minutes(e.end_time) : e.start_time ? minutes(e.start_time) + 120 : 17 * 60
  return nowMinutes >= end
}

/** A street address in free text: a number, then a street word. */
export function looksLikeAddress(text: string | null | undefined): boolean {
  return !!text && /\d+\s+\w+.*\b(road|rd|street|st|ave|avenue|drive|dr|lane|ln|place|pl|way|crescent|cres|terrace|tce|highway|hwy|quay)\b/i.test(text)
}

export function hasLocation(e: ShootRow): boolean {
  const day = eventDay(e.date)
  if (e.location?.trim() || looksLikeAddress(e.notes)) return true
  if (!e.jobs) return false
  if ((e.jobs.job_locations ?? []).some((l) => !l.shoot_date || l.shoot_date.slice(0, 10) === day)) return true
  return !!e.jobs.shoot_location?.trim() && !!e.jobs.shoot_date && eventDay(e.jobs.shoot_date) === day
}

/** The job has moved past shooting, and this was its only shoot, so it went
 *  ahead. With two shoots the status could be about the other one. */
function jobShowsItHappened(e: ShootRow, all: ShootRow[]): boolean {
  if (!e.jobs || !PAST_SHOOTING.has(e.jobs.status ?? '')) return false
  const day = eventDay(e.date)
  return !all.some((o) => o.job_id === e.job_id && eventDay(o.date) !== day)
}

/** The shoots worth asking about, oldest first. Two calendar entries for one
 *  client on one day are one shoot, so they get one question. */
export function shootsToCheck(rows: ShootRow[], todayISO: string, nowMinutes: number): ShootCheck[] {
  const shoots = rows.filter((e) => e.event_type === 'shoot')
  const oldest = addDays(todayISO, -SHOOT_CHECK_DAYS)
  const groups = new Map<string, ShootRow[]>()
  for (const e of shoots) {
    const day = eventDay(e.date)
    if (day < oldest || !shootIsOver(e, todayISO, nowMinutes) || e.jobs?.status === 'cancelled') continue
    const key = `${e.client_id ?? e.id}@${day}`
    groups.set(key, [...(groups.get(key) ?? []), e])
  }

  const checks: ShootCheck[] = []
  for (const group of groups.values()) {
    if (group.some((e) => e.shoot_outcome === 'missed')) continue
    const happened = group.some((e) => e.shoot_outcome === 'happened' || jobShowsItHappened(e, shoots))
    const located = group.some(hasLocation)
    if (happened && located) continue
    const main = group.find((e) => e.jobs) ?? group[0]
    const timed = group.find((e) => e.start_time) ?? main
    checks.push({
      eventId: main.id,
      title: main.title,
      clientName: group.find((e) => e.clients)?.clients?.name ?? null,
      jobId: main.job_id,
      jobName: main.jobs?.name ?? null,
      day: eventDay(main.date),
      startTime: timed.start_time,
      endTime: timed.end_time,
      ask: happened ? 'location' : 'outcome',
      hasLocation: located,
    })
  }
  return checks.sort((a, b) => a.day.localeCompare(b.day))
}
