import { NextRequest } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'
import { eventDay } from '@/lib/shoot-pack'

// Mileage log as CSV, one row per shoot location: every trip the CRM knows
// about, with the return km worked out when the location was saved.
//
//   /api/mileage            the current NZ tax year (1 April to 31 March)
//   /api/mileage?from=2026-04-01&to=2027-03-31
//
// A shoot with no job keeps its place on the calendar event, so those are added
// too. A shoot marked as not having happened is left out: nobody drove there.
//
// A location with no shoot day of its own falls back to its job's shoot date.
// Rows with neither are left out, since a trip without a date can't go in a
// logbook; the job page is where to give them one.

function taxYear(now = new Date()) {
  const y = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1
  return { from: `${y}-04-01`, to: `${y + 1}-03-31` }
}

const csv = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export async function GET(request: NextRequest) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const sp = request.nextUrl.searchParams
  const fy = taxYear()
  const from = sp.get('from') || fy.from
  const to = sp.get('to') || fy.to

  const supabase = await createServerSupabaseClient()
  const [{ data, error }, { data: shoots }] = await Promise.all([
    supabase
      .from('job_locations')
      .select('job_id, address, return_km, shoot_date, distance_source, jobs(name, shoot_date, clients(name))'),
    supabase
      .from('events')
      .select('title, date, job_id, location, return_km, distance_source, shoot_outcome, clients(name)')
      .eq('event_type', 'shoot')
      .or('shoot_outcome.eq.missed,location.not.is.null'),
  ])
  if (error) return Response.json({ error: error.message }, { status: 500 })

  type Row = {
    job_id: string; address: string; return_km: number | string | null; shoot_date: string | null; distance_source: string | null
    jobs: { name: string; shoot_date: string | null; clients: { name: string } | null } | null
  }
  const nzDate = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Pacific/Auckland' })

  type Shoot = {
    title: string; date: string; job_id: string | null; location: string | null; return_km: number | string | null
    distance_source: string | null; shoot_outcome: string | null; clients: { name: string } | null
  }
  const events = (shoots ?? []) as unknown as Shoot[]
  const missed = new Set(events.filter((e) => e.shoot_outcome === 'missed' && e.job_id).map((e) => `${e.job_id}@${eventDay(e.date)}`))
  const source = (s: string | null) => s === 'google' ? 'Google Maps road route' : s === 'osm' ? 'OSRM road route' : 'Not worked out'

  const jobRows = ((data ?? []) as unknown as Row[])
    .map((r) => ({
      jobId: r.job_id,
      date: r.shoot_date ?? (r.jobs?.shoot_date ? nzDate(r.jobs.shoot_date) : null),
      client: r.jobs?.clients?.name ?? '',
      job: r.jobs?.name ?? '',
      to: r.address,
      km: r.return_km === null ? '' : Number(r.return_km).toFixed(1),
      source: source(r.distance_source),
    }))
    .filter((r) => !missed.has(`${r.jobId}@${r.date}`))
  const eventRows = events
    .filter((e) => e.location && e.shoot_outcome !== 'missed')
    .map((e) => ({
      date: eventDay(e.date) as string | null,
      client: e.clients?.name ?? '',
      job: e.title,
      to: e.location!,
      km: e.return_km === null ? '' : Number(e.return_km).toFixed(1),
      source: source(e.distance_source),
    }))

  const rows = [...jobRows, ...eventRows]
    .filter((r) => r.date && r.date >= from && r.date <= to)
    .sort((a, b) => (a.date! < b.date! ? -1 : 1))

  const header = 'Date,Client,Job,From,To,Return km,Km source'
  const body = rows.map((r) => [r.date, r.client, r.job, 'Home (Collingwood St)', r.to, r.km, r.source].map(csv).join(',')).join('\n')
  return new Response(`${header}\n${body}\n`, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="mileage-${from}-to-${to}.csv"`,
      'Cache-Control': 'no-store',
    },
  })
}
