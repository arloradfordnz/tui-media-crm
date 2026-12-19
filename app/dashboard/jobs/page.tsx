import { Suspense } from 'react'
import { createServerSupabaseClient } from '@/lib/supabase'
import { formatNZD, formatDate, getInitials, stripJobPrefix } from '@/lib/format'

function formatHours(seconds: number): string {
  const h = seconds / 3600
  return h < 1 ? `${Math.round(seconds / 60)}m` : `${h % 1 === 0 ? h : h.toFixed(1)}h`
}
import { Briefcase, Plus } from 'lucide-react'
import Link from 'next/link'
import SearchInput from '@/components/SearchInput'
import FilterTabs from '@/components/FilterTabs'
import QuickStatus from './QuickStatus'
import { clientTypeLabel } from '@/lib/client-fields'

const JOB_STATUS_OPTIONS = [
  { value: 'active', label: 'Active' },
  { value: 'enquiry', label: 'Enquiry' },
  { value: 'booked', label: 'Booked' },
  { value: 'editing', label: 'Editing' },
  { value: 'done', label: 'Done' },
  { value: 'cancelled', label: 'Cancelled' },
]

// A job is finished once it is delivered (or handed over, for a video ad
// project). Those leave the Active list by themselves: there used to be an
// Archived status for that, a second "done" that had to be set by hand.
const NOT_ACTIVE = '("delivered","handed_over","cancelled")'

export default async function JobsPage({ searchParams }: { searchParams: Promise<{ status?: string; search?: string }> }) {
  const params = await searchParams
  // Old links and bookmarks still say archived or delivered.
  const raw = params.status || 'active'
  const statusFilter = raw === 'archived' || raw === 'delivered' ? 'done' : raw
  const search = params.search || ''

  const supabase = await createServerSupabaseClient()

  let query = supabase
    .from('jobs')
    .select('id, name, job_type, status, shoot_date, quote_value, created_at, client_id, clients(id, name, client_category, is_volunteer)')
    .order('shoot_date', { ascending: false })

  if (statusFilter === 'done') query = query.in('status', ['delivered', 'handed_over'])
  else if (statusFilter === 'active') query = query.not('status', 'in', NOT_ACTIVE)
  else query = query.eq('status', statusFilter)
  if (search) query = query.ilike('name', `%${search}%`)

  // The tracked-time totals are a whole-table scan of time_entries, and they
  // are the LEAST important column on the page. Awaiting them held the entire
  // list back — which is what made a freshly created job take a beat to
  // appear, since a server action's redirect doesn't get to show the route's
  // loading skeleton: the browser sits on the action until the destination has
  // finished rendering.
  //
  // So this is started but not awaited. The list renders as soon as the jobs
  // query lands and each Time cell streams in behind it. One promise, shared
  // by every row — not one query per row.
  const timePromise: Promise<Record<string, number>> = Promise.resolve(supabase
    .from('time_entries')
    .select('job_id, duration_seconds')
    .not('ended_at', 'is', null)
    .then(({ data }) => {
      const totals: Record<string, number> = {}
      for (const t of data ?? []) {
        totals[t.job_id] = (totals[t.job_id] || 0) + (t.duration_seconds || 0)
      }
      return totals
    }))

  const { data: rawJobs } = await query

  // Grouped by client, so each client's jobs sit together, then newest first
  // within a client (a job with no shoot date yet counts as newest, as it did
  // when the list was ordered by shoot date alone). PostgREST can only order
  // the embedded client rows, not the jobs by their client's name, so this is
  // done here. Same rows and same columns as before, so loading.tsx is unchanged.
  const clientName = (j: { clients: unknown }) => (j.clients as { name?: string } | null)?.name ?? ''
  const jobs = [...(rawJobs ?? [])].sort((a, b) => {
    const byClient = clientName(a).localeCompare(clientName(b), 'en-NZ', { sensitivity: 'base' })
    if (byClient !== 0) return byClient
    const ad = a.shoot_date ?? '\uffff'
    const bd = b.shoot_date ?? '\uffff'
    if (ad !== bd) return ad < bd ? 1 : -1
    return (b.created_at ?? '') < (a.created_at ?? '') ? -1 : 1
  })

  return (
    <div>
      {/* Page header */}
      <div className="page-header">
        <div className="page-header-left">
          <h1 className="page-title">Jobs</h1>
        </div>
        <div className="page-header-actions">
          <SearchInput basePath="/dashboard/jobs" placeholder="Search jobs..." />
          <Link href="/dashboard/jobs/new" className="btn-primary">
            <Plus className="w-4 h-4" /> New Job
          </Link>
        </div>
      </div>

      <div className="mb-6">
        <FilterTabs options={JOB_STATUS_OPTIONS} paramName="status" defaultValue="active" />
      </div>

      {/* Table */}
      {(jobs ?? []).length === 0 ? (
        <div className="empty-state card">
          <Briefcase className="w-10 h-10 empty-icon" />
          <p className="empty-title">No jobs found</p>
          <p className="empty-description">
            {search || statusFilter !== 'active' ? 'Try adjusting your filters.' : 'Create your first job to get started.'}
          </p>
        </div>
      ) : (
        <div className="card-flush">
          <table className="w-full record-table">
            <thead>
              <tr>
                <th className="table-header text-left" style={{ width: '31%' }}>Client &amp; Job</th>
                <th className="table-header text-left" style={{ width: '12%' }}>Shoot Date</th>
                <th className="table-header text-left" style={{ width: '22%' }}>Type</th>
                <th className="table-header text-right" style={{ width: '12%' }}>Value</th>
                <th className="table-header text-right col-wide-only" style={{ width: '9%' }}>Time</th>
                <th className="table-header text-right" style={{ width: '14%' }}>Status</th>
              </tr>
            </thead>
            <tbody>
              {(jobs ?? []).map((j) => {
                const client = j.clients as unknown as { id: string; name: string; client_category: string | null; is_volunteer: boolean | null }
                const typeLabel = clientTypeLabel(client.client_category, !!client.is_volunteer)
                return (
                  <tr key={j.id} className="table-row">
                    {/* Client first, job second, and only one of each in the
                        row. It used to lead with the job name and repeat the
                        client twice — once as a subtitle, once in its own
                        column — which is the worst possible arrangement for a
                        book of work where the job names repeat: retainer jobs
                        are named by month ("July Content"), so the column you
                        read first was the column that told you least, and the
                        thing that actually distinguished the row was printed
                        twice further right.

                        Leading with the client puts a proper noun and a
                        recognisable avatar at the start of every row, so the
                        eye can find "Bainbridge" down the left edge by shape
                        before it reads a word. The job name sits under it as
                        the detail it is. */}
                    <td className="px-4 py-4" data-role="primary">
                      <div className="job-identity">
                        <Link
                          href={`/dashboard/clients/${client.id}`}
                          className="avatar avatar-sm shrink-0"
                          aria-label={`Open ${client.name}`}
                        >
                          {getInitials(client.name)}
                        </Link>
                        <Link href={`/dashboard/jobs/${j.id}`} className="job-identity-text row-link">
                          <span className="job-identity-client">{client.name}</span>
                          <span className="job-identity-job">{stripJobPrefix(j.name)}</span>
                        </Link>
                      </div>
                    </td>
                    <td className="px-4 py-4 text-sm" data-role="secondary" style={{ color: 'var(--text-secondary)' }}>{j.shoot_date ? formatDate(j.shoot_date) : <span className="cell-empty">—</span>}</td>
                    {/* The client's type, the same pill as on the Clients list. */}
                    <td className="px-4 py-4" data-role="secondary">
                      {typeLabel ? <span className="badge badge-accent">{typeLabel}</span> : <span className="cell-empty">—</span>}
                    </td>
                    <td className="px-4 py-4 text-sm text-right" data-role="secondary" style={{ color: 'var(--text-primary)' }}>{j.quote_value ? formatNZD(j.quote_value) : <span className="cell-empty">—</span>}</td>
                    <td className="px-4 py-4 text-sm text-right col-wide-only" data-role="secondary" style={{ color: 'var(--text-tertiary)' }}>
                      <Suspense fallback={<span className="cell-empty">—</span>}>
                        <JobTime totals={timePromise} jobId={j.id} />
                      </Suspense>
                    </td>
                    <td className="px-4 py-4 text-right" data-role="trailing">
                      <QuickStatus jobId={j.id} status={j.status} />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

// Awaits the shared totals promise. Every row renders one of these, but they
// all await the same in-flight query, so this costs one round trip for the
// page rather than one per job.
async function JobTime({ totals, jobId }: { totals: Promise<Record<string, number>>; jobId: string }) {
  const seconds = (await totals)[jobId]
  return seconds ? <>{formatHours(seconds)}</> : <span className="cell-empty">—</span>
}
