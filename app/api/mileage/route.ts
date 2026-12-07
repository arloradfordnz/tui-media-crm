import { NextRequest } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'

// Mileage log as CSV, one row per shoot location: every trip the CRM knows
// about, with the return km worked out when the location was saved.
//
//   /api/mileage            the current NZ tax year (1 April to 31 March)
//   /api/mileage?from=2026-04-01&to=2027-03-31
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
  const { data, error } = await supabase
    .from('job_locations')
    .select('address, return_km, shoot_date, distance_source, jobs(name, shoot_date, clients(name))')
  if (error) return Response.json({ error: error.message }, { status: 500 })

  type Row = {
    address: string; return_km: number | string | null; shoot_date: string | null; distance_source: string | null
    jobs: { name: string; shoot_date: string | null; clients: { name: string } | null } | null
  }
  const nzDate = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Pacific/Auckland' })

  const rows = ((data ?? []) as unknown as Row[])
    .map((r) => ({
      date: r.shoot_date ?? (r.jobs?.shoot_date ? nzDate(r.jobs.shoot_date) : null),
      client: r.jobs?.clients?.name ?? '',
      job: r.jobs?.name ?? '',
      to: r.address,
      km: r.return_km === null ? '' : Number(r.return_km).toFixed(1),
      source: r.distance_source === 'google' ? 'Google Maps road route' : r.distance_source === 'osm' ? 'OSRM road route' : 'Not worked out',
    }))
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
