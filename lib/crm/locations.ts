import type { SupabaseClient } from '@supabase/supabase-js'
import { locate, type PlacePick } from '@/lib/job-locations'
import { syncShootEvent } from '@/lib/job-calendar'

// Shoot locations on a job: the one implementation behind the job page's card
// (app/actions/job-locations.ts) and Tui's job_location tool.

type Db = SupabaseClient

export const LOCATION_COLUMNS = 'id, job_id, position, address, lat, lng, return_km, drive_minutes, shoot_date, distance_source'

export type LocationRow = {
  id: string; job_id: string; position: number; address: string; lat: number | null; lng: number | null
  return_km: number | string | null; drive_minutes: number | null; shoot_date: string | null; distance_source: string | null
}

type Result = { row: LocationRow; warning?: string; error?: undefined } | { error: string; row?: undefined }

/**
 * jobs.shoot_location mirrors the first location so everything that already
 * reads it (calendar event, portal, proposals, the assistant) keeps working.
 */
async function syncPrimary(db: Db, jobId: string) {
  const { data } = await db.from('job_locations').select('address').eq('job_id', jobId).order('position').limit(1).maybeSingle()
  await db.from('jobs').update({ shoot_location: data?.address ?? null }).eq('id', jobId)
  await syncShootEvent(db, jobId)
}

export async function addLocation(db: Db, jobId: string, pick: PlacePick, sessionToken?: string, shootDate?: string | null): Promise<Result> {
  if (!pick.id && !pick.text?.trim() && !pick.main?.trim()) return { error: 'Type an address first.' }
  const [{ fields, warning }, { data: last }] = await Promise.all([
    locate(pick, sessionToken),
    db.from('job_locations').select('position').eq('job_id', jobId).order('position', { ascending: false }).limit(1).maybeSingle(),
  ])
  const { data, error } = await db
    .from('job_locations')
    .insert({ job_id: jobId, position: (last?.position ?? -1) + 1, shoot_date: shootDate || null, ...fields })
    .select(LOCATION_COLUMNS)
    .single()
  if (error || !data) return { error: error?.message ?? 'Could not save the location.' }
  await syncPrimary(db, jobId)
  return { row: data as LocationRow, ...(warning ? { warning } : {}) }
}

/** Swap the place on an existing row (Arlo picked a different address). */
export async function changeLocation(db: Db, locationId: string, pick: PlacePick, sessionToken?: string): Promise<Result> {
  const { fields, warning } = await locate(pick, sessionToken)
  if (!fields.address) return { error: 'Type an address first.' }
  const { data, error } = await db.from('job_locations').update(fields).eq('id', locationId).select(LOCATION_COLUMNS).single()
  if (error || !data) return { error: error?.message ?? 'Could not save the location.' }
  await syncPrimary(db, (data as LocationRow).job_id)
  return { row: data as LocationRow, ...(warning ? { warning } : {}) }
}

export async function setLocationDate(db: Db, locationId: string, shootDate: string | null): Promise<{ error?: string }> {
  const { data, error } = await db.from('job_locations').update({ shoot_date: shootDate || null }).eq('id', locationId).select('id').maybeSingle()
  return error ? { error: error.message } : data ? {} : { error: 'Location not found.' }
}

export async function removeLocation(db: Db, locationId: string): Promise<{ error?: string; jobId?: string }> {
  const { data, error } = await db.from('job_locations').delete().eq('id', locationId).select('job_id').maybeSingle()
  if (error) return { error: error.message }
  if (!data) return { error: 'Location not found.' }
  await syncPrimary(db, data.job_id as string)
  return { jobId: data.job_id as string }
}

/** Retry the distance on a row that has none (old free-text locations, or a lookup that failed). */
export async function recalcLocation(db: Db, locationId: string): Promise<Result> {
  const { data: row } = await db.from('job_locations').select('address, place_id, lat, lng').eq('id', locationId).single()
  if (!row) return { error: 'Location not found.' }
  const pick: PlacePick = row.lat !== null && row.lng !== null
    ? { id: `osm:${row.lat},${row.lng}`, text: row.address }
    : { text: row.address }
  const { fields, warning } = await locate(pick)
  if (fields.return_km === null) return { error: warning ?? 'Could not work out the distance.' }
  // Keep the address as written: this is a distance fix, not a rename.
  const { address: _ignored, ...rest } = fields // eslint-disable-line @typescript-eslint/no-unused-vars
  const { data, error } = await db.from('job_locations').update({ ...rest, place_id: row.place_id ?? rest.place_id }).eq('id', locationId).select(LOCATION_COLUMNS).single()
  if (error || !data) return { error: error?.message ?? 'Could not save.' }
  return { row: data as LocationRow }
}
