// Travel distance and charge for a shoot address.
//
// Arlo's rule (ai_memories, 29 Nov 2026): $1 a km, there and back, from home at
// 178 Collingwood Street, Nelson, charged on every job with no free zone.
// Clients with an agreed $30 a shoot keep it until their deal changes, which is
// the model's call from the client's saved deal, not this file's.
//
// No API key: OpenStreetMap's Nominatim finds the address and the public OSRM
// server gives the driving route. Both are free and fine for one person's
// handful of lookups a week. Nominatim asks for an identifying User-Agent and
// at most one request a second; one lookup per call keeps well inside that.
//
// Home is stored as coordinates so Arlo's address is never sent anywhere on a
// lookup. They are 178 Collingwood Street as Nominatim placed it.

export const HOME_ADDRESS = '178 Collingwood Street, Nelson'
export const HOME = { lat: -41.278068, lon: 173.2865126 }
export const TRAVEL_RATE_PER_KM = 1

const UA = 'TuiMediaCRM/1.0 (travel calculator)'

type Place = { lat: number; lon: number; label: string; town: string | null }

async function geocode(query: string): Promise<Place[]> {
  const q = /new zealand|\bnz\b/i.test(query) ? query : `${query}, New Zealand`
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=3&countrycodes=nz&addressdetails=1&q=${encodeURIComponent(q)}`
  const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'en' }, cache: 'no-store', signal: AbortSignal.timeout(8000) })
  if (!res.ok) throw new Error(`address lookup failed (${res.status})`)
  type Row = { lat: string; lon: string; display_name: string; address?: Record<string, string> }
  const rows = (await res.json()) as Row[]
  return rows.map((r) => {
    const a = r.address ?? {}
    return {
      lat: Number(r.lat),
      lon: Number(r.lon),
      label: r.display_name.replace(/, New Zealand \/ Aotearoa$/, ''),
      town: a.town ?? a.city ?? a.village ?? a.hamlet ?? a.suburb ?? null,
    }
  })
}

async function drive(to: Place): Promise<{ km: number; minutes: number }> {
  const url = `https://router.project-osrm.org/route/v1/driving/${HOME.lon},${HOME.lat};${to.lon},${to.lat}?overview=false`
  const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(8000) })
  if (!res.ok) throw new Error(`route lookup failed (${res.status})`)
  const body = (await res.json()) as { code: string; routes?: { distance: number; duration: number }[] }
  const route = body.routes?.[0]
  if (body.code !== 'Ok' || !route) throw new Error('no driving route found to that address')
  return { km: route.distance / 1000, minutes: route.duration / 60 }
}

export type TravelQuote = {
  destination: string
  from: string
  one_way_km: number
  one_way_drive_minutes: number
  return_km: number
  charge_nzd: number
  rule: string
  invoice_line: { description: string; quantity: number; unit_amount: number }
  other_matches?: string[]
}

export async function travelQuote(destination: string): Promise<TravelQuote> {
  const places = await geocode(destination)
  if (places.length === 0) throw new Error(`couldn't find "${destination}" on the map. Ask Arlo for a fuller address or the town`)
  const place = places[0]
  const { km, minutes } = await drive(place)
  const returnKm = Math.round(km * 2)
  const town = place.town ?? destination
  const others = [...new Set(places.slice(1).map((p) => p.label))].filter((l) => l !== place.label)
  return {
    destination: place.label,
    from: HOME_ADDRESS,
    one_way_km: Math.round(km * 10) / 10,
    one_way_drive_minutes: Math.round(minutes),
    return_km: returnKm,
    charge_nzd: returnKm * TRAVEL_RATE_PER_KM,
    rule: `$${TRAVEL_RATE_PER_KM} a km there and back from ${HOME_ADDRESS}, on every job. A client whose saved deal names a different travel rate keeps it.`,
    invoice_line: { description: `Travel, ${town} return`, quantity: returnKm, unit_amount: TRAVEL_RATE_PER_KM },
    // Nominatim's first hit is usually right, but a street name can exist in
    // several towns. The rest go back so the model can say which it used.
    ...(others.length ? { other_matches: others } : {}),
  }
}
