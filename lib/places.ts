// Address search and home -> site -> home distances for job shoot locations.
//
// Two providers behind one shape:
//
//   Google (GOOGLE_MAPS_API_KEY set): Places API (New) autocomplete, Place
//   Details for the coordinates, Routes API for the drive. Finds businesses by
//   name ("Bays Joinery Richmond"), which is how Arlo thinks about sites. Every
//   field mask below is Essentials-tier on purpose: that tier has 10,000 free
//   calls a month per SKU, so a one-person CRM never pays. Adding displayName,
//   rating, opening hours etc. to a mask would move the call to a paid tier.
//
//   OpenStreetMap (no key): Photon for the typeahead (Nominatim's usage policy
//   forbids autocomplete, Photon is built for it) and the public OSRM server
//   for the route. Free, fine for street addresses, weak on business names.
//
// Distances are worked out once, when a location is saved, and stored on the
// row. The mileage log reads the stored number and never calls a maps API.

import { HOME, HOME_ADDRESS } from '@/lib/travel'

export type PlaceSuggestion = {
  /** Google place id, or "osm:<lat>,<lng>" for OpenStreetMap hits. */
  id: string
  main: string
  secondary: string
}

export type ResolvedPlace = {
  address: string
  placeId: string | null
  lat: number
  lng: number
}

export type RouteResult = {
  returnKm: number
  driveMinutes: number
  source: 'google' | 'osm'
}

const googleKey = () => process.env.GOOGLE_MAPS_API_KEY?.trim() || null

export function placesProvider(): 'google' | 'osm' {
  return googleKey() ? 'google' : 'osm'
}

const TIMEOUT = 8000
const UA = 'TuiMediaCRM/1.0 (job locations)'

// ── Search ───────────────────────────────────────────────────────────────────

export async function searchPlaces(input: string, sessionToken?: string): Promise<PlaceSuggestion[]> {
  const q = input.trim()
  if (q.length < 3) return []
  const key = googleKey()
  return key ? googleAutocomplete(key, q, sessionToken) : photonSearch(q)
}

async function googleAutocomplete(key: string, input: string, sessionToken?: string): Promise<PlaceSuggestion[]> {
  const res = await fetch('https://places.googleapis.com/v1/places:autocomplete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key },
    body: JSON.stringify({
      input,
      ...(sessionToken ? { sessionToken } : {}),
      includedRegionCodes: ['nz'],
      // Nelson-Tasman first; anywhere in NZ still matches, just ranked lower.
      locationBias: { circle: { center: { latitude: HOME.lat, longitude: HOME.lon }, radius: 50000 } },
      origin: { latitude: HOME.lat, longitude: HOME.lon },
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT),
  })
  if (!res.ok) throw new Error(`Google address search failed (${res.status})`)
  type Body = {
    suggestions?: {
      placePrediction?: {
        placeId: string
        text?: { text: string }
        structuredFormat?: { mainText?: { text: string }; secondaryText?: { text: string } }
      }
    }[]
  }
  const body = (await res.json()) as Body
  return (body.suggestions ?? [])
    .map((s) => s.placePrediction)
    .filter((p): p is NonNullable<typeof p> => !!p)
    .map((p) => ({
      id: p.placeId,
      main: p.structuredFormat?.mainText?.text ?? p.text?.text ?? '',
      secondary: (p.structuredFormat?.secondaryText?.text ?? '').replace(/, New Zealand$/, ''),
    }))
}

async function photonSearch(q: string): Promise<PlaceSuggestion[]> {
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&lat=${HOME.lat}&lon=${HOME.lon}&limit=6&lang=en&bbox=166,-47.5,179,-34`
  const res = await fetch(url, { headers: { 'User-Agent': UA }, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT) })
  if (!res.ok) throw new Error(`address search failed (${res.status})`)
  type Feature = {
    geometry: { coordinates: [number, number] }
    properties: Record<string, string | undefined>
  }
  const body = (await res.json()) as { features?: Feature[] }
  const seen = new Set<string>()
  const out: PlaceSuggestion[] = []
  for (const f of body.features ?? []) {
    const p = f.properties
    if (p.countrycode && p.countrycode !== 'NZ') continue
    const street = [p.housenumber, p.street].filter(Boolean).join(' ')
    const main = p.name ?? (street || p.city || '')
    if (!main) continue
    const secondary = [p.name && street ? street : null, p.district ?? p.locality, p.city ?? p.county]
      .filter((x): x is string => !!x && x !== main)
      .join(', ')
    const key = `${main}|${secondary}`
    if (seen.has(key)) continue
    seen.add(key)
    const [lng, lat] = f.geometry.coordinates
    out.push({ id: `osm:${lat},${lng}`, main, secondary })
  }
  return out
}

// ── Resolve a picked suggestion (or typed text) to coordinates ───────────────

export async function resolvePlace(
  pick: { id?: string | null; main?: string; secondary?: string; text?: string },
  sessionToken?: string
): Promise<ResolvedPlace> {
  const label = joinLabel(pick.main, pick.secondary) || pick.text?.trim() || ''

  if (pick.id?.startsWith('osm:')) {
    const [lat, lng] = pick.id.slice(4).split(',').map(Number)
    if (Number.isFinite(lat) && Number.isFinite(lng)) return { address: label, placeId: pick.id, lat, lng }
  }

  const key = googleKey()
  if (pick.id && key && !pick.id.startsWith('osm:')) {
    return googleDetails(key, pick.id, pick.main, sessionToken)
  }

  // Free text that was never picked from the list: take the provider's best
  // match for it. The row keeps what Arlo typed as its address.
  if (!label) throw new Error('No address given.')
  const hits = await searchPlaces(label)
  if (hits.length === 0) throw new Error(`Couldn't find "${label}" on the map.`)
  const first = await resolvePlace(hits[0], sessionToken)
  return { ...first, address: label }
}

async function googleDetails(key: string, placeId: string, main: string | undefined, sessionToken?: string): Promise<ResolvedPlace> {
  const qs = sessionToken ? `?sessionToken=${encodeURIComponent(sessionToken)}` : ''
  const res = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}${qs}`, {
    // Essentials-only fields. displayName would bill as Pro; the business name
    // comes from the autocomplete suggestion instead.
    headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'id,formattedAddress,location' },
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT),
  })
  if (!res.ok) throw new Error(`Google place lookup failed (${res.status})`)
  const body = (await res.json()) as { id: string; formattedAddress?: string; location?: { latitude: number; longitude: number } }
  if (!body.location) throw new Error('Google returned no coordinates for that place.')
  const formatted = (body.formattedAddress ?? '').replace(/, New Zealand$/, '')
  // "Bays Joinery" + "12 Cambridge St, Richmond 7020" reads better in a job
  // than the street alone, which is all formattedAddress has for a business.
  const address = main && formatted && !formatted.toLowerCase().startsWith(main.toLowerCase())
    ? `${main}, ${formatted}`
    : formatted || main || placeId
  return { address, placeId: body.id ?? placeId, lat: body.location.latitude, lng: body.location.longitude }
}

function joinLabel(main?: string, secondary?: string) {
  return [main?.trim(), secondary?.trim()].filter(Boolean).join(', ')
}

// ── Route: home -> site -> home ──────────────────────────────────────────────

export async function routeReturn(lat: number, lng: number): Promise<RouteResult> {
  const key = googleKey()
  if (key) {
    try {
      return await googleRoute(key, lat, lng)
    } catch (e) {
      // A key with the Routes API not enabled is the likeliest setup mistake;
      // a distance from OSRM beats no distance. The source column says which.
      console.warn('[places] Google route failed, falling back to OSRM:', e)
    }
  }
  return osrmRoute(lat, lng)
}

async function googleRoute(key: string, lat: number, lng: number): Promise<RouteResult> {
  const home = { location: { latLng: { latitude: HOME.lat, longitude: HOME.lon } } }
  const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': key,
      'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration',
    },
    // A real round trip rather than one way doubled: one-way systems make the
    // two legs differ. No routingPreference = TRAFFIC_UNAWARE = Essentials.
    body: JSON.stringify({
      origin: home,
      destination: home,
      intermediates: [{ location: { latLng: { latitude: lat, longitude: lng } } }],
      travelMode: 'DRIVE',
      regionCode: 'nz',
    }),
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT),
  })
  if (!res.ok) throw new Error(`Google route failed (${res.status}): ${(await res.text()).slice(0, 200)}`)
  const body = (await res.json()) as { routes?: { distanceMeters?: number; duration?: string }[] }
  const r = body.routes?.[0]
  if (!r?.distanceMeters) throw new Error('Google found no driving route.')
  return {
    returnKm: Math.round(r.distanceMeters / 100) / 10,
    driveMinutes: Math.round(parseFloat(r.duration ?? '0') / 60),
    source: 'google',
  }
}

async function osrmRoute(lat: number, lng: number): Promise<RouteResult> {
  const pts = `${HOME.lon},${HOME.lat};${lng},${lat};${HOME.lon},${HOME.lat}`
  const res = await fetch(`https://router.project-osrm.org/route/v1/driving/${pts}?overview=false`, {
    headers: { 'User-Agent': UA },
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT),
  })
  if (!res.ok) throw new Error(`route lookup failed (${res.status})`)
  const body = (await res.json()) as { code: string; routes?: { distance: number; duration: number }[] }
  const r = body.routes?.[0]
  if (body.code !== 'Ok' || !r) throw new Error('No driving route found to that address.')
  return { returnKm: Math.round(r.distance / 100) / 10, driveMinutes: Math.round(r.duration / 60), source: 'osm' }
}

export { HOME_ADDRESS }
