import { NextRequest } from 'next/server'
import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'
import { searchPlaces } from '@/lib/places'

// Typeahead for the shoot location field. A route handler rather than a server
// action because actions from one client run one at a time, and a typeahead
// fires a request per pause in typing; the browser aborts the stale ones.
export async function GET(request: NextRequest) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const q = request.nextUrl.searchParams.get('q') ?? ''
  const session = request.nextUrl.searchParams.get('session') ?? undefined
  try {
    const suggestions = await searchPlaces(q.slice(0, 200), session)
    return Response.json({ suggestions })
  } catch (e) {
    return Response.json({ suggestions: [], error: e instanceof Error ? e.message : 'Search failed' }, { status: 502 })
  }
}
