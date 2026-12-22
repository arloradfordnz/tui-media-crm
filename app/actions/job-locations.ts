'use server'

import { revalidatePath } from 'next/cache'
import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser } from '@/lib/supabase-admin'
import type { PlacePick } from '@/lib/job-locations'
// What each of these does lives in lib/crm/locations.ts, which Tui calls too.
import { addLocation, changeLocation, recalcLocation, removeLocation, setLocationDate, type LocationRow } from '@/lib/crm/locations'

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

function toLocation(r: LocationRow): JobLocation {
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

type Saved = Awaited<ReturnType<typeof addLocation>>

function finish(res: Saved): Result {
  if (!res.row) return { ok: false, error: res.error ?? 'Could not save the location.' }
  revalidatePath(`/dashboard/jobs/${res.row.job_id}`)
  revalidatePath('/dashboard/jobs')
  return { ok: true, location: toLocation(res.row), ...(res.warning ? { warning: res.warning } : {}) }
}

export async function addJobLocation(jobId: string, pick: PlacePick, sessionToken?: string, shootDate?: string | null): Promise<Result> {
  if (!(await getAuthUser())) return { ok: false, error: 'Not signed in.' }
  return finish(await addLocation(await createServerSupabaseClient(), jobId, pick, sessionToken, shootDate))
}

/** Swap the place on an existing row (Arlo picked a different address). */
export async function changeJobLocation(locationId: string, pick: PlacePick, sessionToken?: string): Promise<Result> {
  if (!(await getAuthUser())) return { ok: false, error: 'Not signed in.' }
  return finish(await changeLocation(await createServerSupabaseClient(), locationId, pick, sessionToken))
}

/** Retry the distance on a row that has none. */
export async function recalcJobLocation(locationId: string): Promise<Result> {
  if (!(await getAuthUser())) return { ok: false, error: 'Not signed in.' }
  return finish(await recalcLocation(await createServerSupabaseClient(), locationId))
}

export async function setJobLocationDate(locationId: string, shootDate: string | null): Promise<{ ok: boolean }> {
  if (!(await getAuthUser())) return { ok: false }
  const { error } = await setLocationDate(await createServerSupabaseClient(), locationId, shootDate)
  return { ok: !error }
}

export async function removeJobLocation(locationId: string): Promise<{ ok: boolean }> {
  if (!(await getAuthUser())) return { ok: false }
  const { jobId } = await removeLocation(await createServerSupabaseClient(), locationId)
  if (jobId) {
    revalidatePath(`/dashboard/jobs/${jobId}`)
    revalidatePath('/dashboard/jobs')
  }
  return { ok: !!jobId }
}
