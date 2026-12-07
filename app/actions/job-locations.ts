'use server'

import { revalidatePath } from 'next/cache'
import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser } from '@/lib/supabase-admin'
import { locate, type PlacePick } from '@/lib/job-locations'
import { syncShootEvent } from '@/lib/job-calendar'

export type JobLocation = {
  id: string
  position: number
  address: string
  lat: number | null
  lng: number | null
  returnKm: number | null
  driveMinutes: number | null
  shootDate: string | null
  distanceSource: string | null
}

export type { PlacePick }

type Result = { ok: true; location: JobLocation; warning?: string } | { ok: false; error: string }

const COLS = 'id, position, address, lat, lng, return_km, drive_minutes, shoot_date, distance_source'

type Row = {
  id: string; position: number; address: string; lat: number | null; lng: number | null
  return_km: number | string | null; drive_minutes: number | null; shoot_date: string | null; distance_source: string | null
}

function toLocation(r: Row): JobLocation {
  return {
    id: r.id,
    position: r.position,
    address: r.address,
    lat: r.lat,
    lng: r.lng,
    returnKm: r.return_km === null ? null : Number(r.return_km),
    driveMinutes: r.drive_minutes,
    shootDate: r.shoot_date,
    distanceSource: r.distance_source,
  }
}

/**
 * jobs.shoot_location mirrors the first location so everything that already
 * reads it (calendar event, portal, proposals, the assistant) keeps working.
 */
async function syncPrimary(supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>, jobId: string) {
  const { data } = await supabase.from('job_locations').select('address').eq('job_id', jobId).order('position').limit(1).maybeSingle()
  await supabase.from('jobs').update({ shoot_location: data?.address ?? null }).eq('id', jobId)
  await syncShootEvent(supabase, jobId)
  revalidatePath(`/dashboard/jobs/${jobId}`)
  revalidatePath('/dashboard/jobs')
}

export async function addJobLocation(jobId: string, pick: PlacePick, sessionToken?: string, shootDate?: string | null): Promise<Result> {
  if (!(await getAuthUser())) return { ok: false, error: 'Not signed in.' }
  if (!pick.id && !pick.text?.trim() && !pick.main?.trim()) return { ok: false, error: 'Type an address first.' }
  const supabase = await createServerSupabaseClient()

  const [{ fields, warning }, { data: last }] = await Promise.all([
    locate(pick, sessionToken),
    supabase.from('job_locations').select('position').eq('job_id', jobId).order('position', { ascending: false }).limit(1).maybeSingle(),
  ])
  const { data, error } = await supabase
    .from('job_locations')
    .insert({ job_id: jobId, position: (last?.position ?? -1) + 1, shoot_date: shootDate || null, ...fields })
    .select(COLS)
    .single()
  if (error || !data) return { ok: false, error: error?.message ?? 'Could not save the location.' }
  await syncPrimary(supabase, jobId)
  return { ok: true, location: toLocation(data as Row), ...(warning ? { warning } : {}) }
}

/** Swap the place on an existing row (Arlo picked a different address). */
export async function changeJobLocation(locationId: string, pick: PlacePick, sessionToken?: string): Promise<Result> {
  if (!(await getAuthUser())) return { ok: false, error: 'Not signed in.' }
  const supabase = await createServerSupabaseClient()
  const { fields, warning } = await locate(pick, sessionToken)
  const { data, error } = await supabase.from('job_locations').update(fields).eq('id', locationId).select(`${COLS}, job_id`).single()
  if (error || !data) return { ok: false, error: error?.message ?? 'Could not save the location.' }
  await syncPrimary(supabase, (data as Row & { job_id: string }).job_id)
  return { ok: true, location: toLocation(data as Row), ...(warning ? { warning } : {}) }
}

/** Retry the distance on a row that has none (old free-text locations, or a lookup that failed). */
export async function recalcJobLocation(locationId: string): Promise<Result> {
  if (!(await getAuthUser())) return { ok: false, error: 'Not signed in.' }
  const supabase = await createServerSupabaseClient()
  const { data: row } = await supabase.from('job_locations').select('address, place_id, lat, lng').eq('id', locationId).single()
  if (!row) return { ok: false, error: 'Location not found.' }
  const pick: PlacePick = row.lat !== null && row.lng !== null
    ? { id: `osm:${row.lat},${row.lng}`, text: row.address }
    : { text: row.address }
  const { fields, warning } = await locate(pick)
  if (fields.return_km === null) return { ok: false, error: warning ?? 'Could not work out the distance.' }
  // Keep the address as written: this is a distance fix, not a rename.
  const { address: _ignored, ...rest } = fields // eslint-disable-line @typescript-eslint/no-unused-vars
  const { data, error } = await supabase.from('job_locations').update({ ...rest, place_id: row.place_id ?? rest.place_id }).eq('id', locationId).select(`${COLS}, job_id`).single()
  if (error || !data) return { ok: false, error: error?.message ?? 'Could not save.' }
  revalidatePath(`/dashboard/jobs/${(data as Row & { job_id: string }).job_id}`)
  return { ok: true, location: toLocation(data as Row) }
}

export async function setJobLocationDate(locationId: string, shootDate: string | null): Promise<{ ok: boolean }> {
  if (!(await getAuthUser())) return { ok: false }
  const supabase = await createServerSupabaseClient()
  const { error } = await supabase.from('job_locations').update({ shoot_date: shootDate || null }).eq('id', locationId)
  return { ok: !error }
}

export async function removeJobLocation(locationId: string): Promise<{ ok: boolean }> {
  if (!(await getAuthUser())) return { ok: false }
  const supabase = await createServerSupabaseClient()
  const { data } = await supabase.from('job_locations').delete().eq('id', locationId).select('job_id').maybeSingle()
  if (data?.job_id) await syncPrimary(supabase, data.job_id)
  return { ok: true }
}
