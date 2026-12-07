import { resolvePlace, routeReturn } from '@/lib/places'

type Supa = any // eslint-disable-line @typescript-eslint/no-explicit-any

export type PlacePick = { id?: string | null; main?: string; secondary?: string; text?: string }

/**
 * Address -> coordinates -> return km. Never throws: a place the map can't
 * find still gets saved with the address Arlo typed, and the job page shows a
 * "work out distance" retry on it.
 */
export async function locate(pick: PlacePick, sessionToken?: string) {
  try {
    const place = await resolvePlace(pick, sessionToken)
    try {
      const route = await routeReturn(place.lat, place.lng)
      return {
        fields: {
          address: place.address, place_id: place.placeId, lat: place.lat, lng: place.lng,
          return_km: route.returnKm, drive_minutes: route.driveMinutes, distance_source: route.source,
        },
      }
    } catch (e) {
      return {
        fields: { address: place.address, place_id: place.placeId, lat: place.lat, lng: place.lng, return_km: null, drive_minutes: null, distance_source: null },
        warning: `Saved, but the distance couldn't be worked out: ${e instanceof Error ? e.message : 'route failed'}`,
      }
    }
  } catch (e) {
    const address = [pick.main, pick.secondary].filter(Boolean).join(', ') || pick.text?.trim() || ''
    return {
      fields: { address, place_id: null, lat: null, lng: null, return_km: null, drive_minutes: null, distance_source: null },
      warning: `Saved, but ${e instanceof Error ? e.message.replace(/^./, (c) => c.toLowerCase()) : 'the address lookup failed'}`,
    }
  }
}


/**
 * First location for a job created from the new-job wizard. Runs after the
 * response (see createJob), so it gets the service-role client, not the
 * request's cookie client.
 */
export async function addFirstLocation(db: Supa, jobId: string, pick: PlacePick, sessionToken?: string, shootDate?: string | null) {
  const { fields } = await locate(pick, sessionToken)
  if (!fields.address) return
  await db.from('job_locations').insert({ job_id: jobId, position: 0, shoot_date: shootDate || null, ...fields })
  // Picked from the list, the stored address is the tidied one ("Bays
  // Joinery, 12 X St, Richmond"); mirror it so the job agrees with its card.
  await db.from('jobs').update({ shoot_location: fields.address }).eq('id', jobId)
}
