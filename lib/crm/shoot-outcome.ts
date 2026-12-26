import type { SupabaseClient } from '@supabase/supabase-js'
import { addLocation } from '@/lib/crm/locations'
import { locate, type PlacePick } from '@/lib/job-locations'
import { eventDay } from '@/lib/shoot-pack'
import { addDays } from '@/lib/format'
import type { ShootOutcome } from '@/lib/shoot-check'

// Saving what Arlo says about a shoot: the buttons on Your week
// (app/actions/shoots.ts) and Tui's confirm_shoot tool.

type Db = SupabaseClient
type Result = { error?: string; warning?: string }

type Shoot = { id: string; date: string; client_id: string | null; job_id: string | null }

async function getShoot(db: Db, eventId: string): Promise<Shoot | null> {
  const { data } = await db.from('events').select('id, date, client_id, job_id').eq('id', eventId).eq('event_type', 'shoot').maybeSingle()
  return data as Shoot | null
}

/** The shoot plus any second calendar entry for the same client that day. */
async function sameShoot(db: Db, shoot: Shoot): Promise<string[]> {
  if (!shoot.client_id) return [shoot.id]
  const day = eventDay(shoot.date)
  const { data } = await db.from('events').select('id, date')
    .eq('client_id', shoot.client_id).eq('event_type', 'shoot')
    .gte('date', `${addDays(day, -1)}T00:00:00Z`).lte('date', `${addDays(day, 1)}T23:59:59Z`)
  const ids = ((data ?? []) as { id: string; date: string }[]).filter((e) => eventDay(e.date) === day).map((e) => e.id)
  return ids.includes(shoot.id) ? ids : [shoot.id, ...ids]
}

/** Record whether a shoot went ahead. null takes the answer back. */
export async function setShootOutcome(db: Db, eventId: string, outcome: ShootOutcome | null): Promise<Result> {
  const shoot = await getShoot(db, eventId)
  if (!shoot) return { error: 'That shoot is gone.' }
  const { error } = await db.from('events')
    .update({ shoot_outcome: outcome, shoot_outcome_at: outcome ? new Date().toISOString() : null })
    .in('id', await sameShoot(db, shoot))
  return error ? { error: error.message } : {}
}

/** Record where a shoot was. On its job when it has one, dated to the day so
 *  the mileage log gets the trip; otherwise on the event itself. */
export async function setShootLocation(db: Db, eventId: string, pick: PlacePick, sessionToken?: string): Promise<Result> {
  if (!pick.id && !pick.text?.trim() && !pick.main?.trim()) return { error: 'Type an address first.' }
  const shoot = await getShoot(db, eventId)
  if (!shoot) return { error: 'That shoot is gone.' }
  if (shoot.job_id) {
    const res = await addLocation(db, shoot.job_id, pick, sessionToken, eventDay(shoot.date))
    return res.error !== undefined ? { error: res.error } : { warning: res.warning }
  }
  const { fields, warning } = await locate(pick, sessionToken)
  if (!fields.address) return { error: 'Type an address first.' }
  const { error } = await db.from('events')
    .update({ location: fields.address, return_km: fields.return_km, distance_source: fields.distance_source })
    .eq('id', eventId)
  return error ? { error: error.message } : { warning }
}
