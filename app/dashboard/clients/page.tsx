import { CLIENT_CATEGORIES } from '@/lib/client-fields'
import { createServerSupabaseClient } from '@/lib/supabase'
import { formatNZD, getInitials } from '@/lib/format'
import { Users, UserPlus } from 'lucide-react'
import Link from 'next/link'
import SearchInput from '@/components/SearchInput'
import FilterTabs from '@/components/FilterTabs'
import QuickStatus from './QuickStatus'
import QuickCategory from './QuickCategory'
import SyncLifetimeButton from './SyncLifetimeButton'
import { displayLifetimeValue } from '@/lib/lifetime-value'

const STATUS_OPTIONS = [
  { value: 'active', label: 'Active' },
  { value: 'lead', label: 'Lead' },
  { value: 'past', label: 'Past' },
  { value: 'archived', label: 'Archived' },
  { value: 'all', label: 'All' },
]

const CATEGORY_OPTIONS = [
  { value: 'all', label: 'All types' },
  ...CLIENT_CATEGORIES.map((c) => ({ value: c.value as string, label: c.label as string })),
]

export default async function ClientsPage({ searchParams }: { searchParams: Promise<{ search?: string; status?: string; category?: string }> }) {
  const params = await searchParams
  const search = params.search || ''
  const statusFilter = params.status || 'active'
  const categoryFilter = params.category || 'all'

  const supabase = await createServerSupabaseClient()

  let query = supabase
    .from('clients')
    .select('id, name, email, location, status, client_category, lifetime_value, is_volunteer, tags, created_at, jobs(quote_value, status)')
    .order('name', { ascending: true })

  if (statusFilter !== 'all') {
    query = query.eq('status', statusFilter)
  }
  if (categoryFilter !== 'all') {
    query = query.eq('client_category', categoryFilter)
  }
  if (search) {
    // Strip PostgREST filter metacharacters — commas, parens and asterisks
    // would otherwise break the .or() expression (or worse, alter the filter).
    const safe = search.replace(/[(),*]/g, ' ').trim()
    if (safe) query = query.or(`name.ilike.%${safe}%,email.ilike.%${safe}%,location.ilike.%${safe}%`)
  }

  const { data: clientRows } = await query

  const clients = (clientRows ?? []).map((c) => {
    const jobs = (c.jobs as unknown as { quote_value: number | null; status: string | null }[]) ?? []
    return {
      ...c,
      client_category: (c as { client_category?: string | null }).client_category ?? null,
      jobCount: jobs.length,
      // Paid Xero revenue, or booked job value if that is higher. See displayLifetimeValue.
      lifetime_value: displayLifetimeValue(c.lifetime_value, jobs),
    }
  })

  return (
    <div>
      {/* Page header */}
      <div className="page-header">
        <div className="page-header-left">
          <h1 className="page-title">Clients</h1>
        </div>
        <div className="page-header-actions">
          <SearchInput basePath="/dashboard/clients" placeholder="Search clients..." />
          <SyncLifetimeButton />
          <Link href="/dashboard/clients/new" className="btn-primary">
            <UserPlus className="w-4 h-4" /> New Client
          </Link>
        </div>
      </div>

      {/* Status + category tabs */}
      <div className="flex items-center justify-between gap-4 mb-6 flex-wrap">
        <FilterTabs options={STATUS_OPTIONS} paramName="status" defaultValue="active" />
        <div className="hidden sm:block">
          <FilterTabs options={CATEGORY_OPTIONS} paramName="category" defaultValue="all" />
        </div>
      </div>

      {/* Table */}
      {clients.length === 0 ? (
        <div className="empty-state card">
          <Users className="w-10 h-10 empty-icon" />
          <p className="empty-title">No clients found</p>
          <p className="empty-description">
            {search || statusFilter !== 'all' ? 'Try adjusting your search or filters.' : 'Add your first client to get started.'}
          </p>
        </div>
      ) : (
        <div className="card-flush">
          <table className="w-full record-table">
            <thead>
              <tr>
                <th className="table-header text-left" style={{ width: '24%' }}>Client</th>
                <th className="table-header text-left" style={{ width: '16%' }}>Email</th>
                <th className="table-header text-left col-wide-only" style={{ width: '11%' }}>Location</th>
                <th className="table-header text-left" style={{ width: '20%' }}>Type</th>
                <th className="table-header text-right col-wide-only" style={{ width: '9%' }}>Jobs</th>
                <th className="table-header text-right" style={{ width: '10%' }}>Value</th>
                <th className="table-header text-right" style={{ width: '10%' }}>Status</th>
              </tr>
            </thead>
            <tbody>
              {clients.map((c) => {
                let tags: string[] = []
                try { if (c.tags) tags = JSON.parse(c.tags) } catch { tags = [] }
                return (
                  <tr key={c.id} className="table-row">
                    <td className="px-4 py-4" data-role="primary">
                      <Link href={`/dashboard/clients/${c.id}`} className="flex items-center gap-3 row-link">
                        <div className="avatar avatar-md">{getInitials(c.name)}</div>
                        <div>
                          <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{c.name}</p>
                          {tags.length > 0 && (
                            <div className="flex gap-1 mt-1">
                              {tags.slice(0, 3).map((t) => (
                                <span key={t} className="badge badge-muted badge-sm">{t}</span>
                              ))}
                            </div>
                          )}
                        </div>
                      </Link>
                    </td>
                    <td className="px-4 py-4 text-sm" data-role="secondary" style={{ color: 'var(--text-secondary)' }}>{c.email || <span className="cell-empty">—</span>}</td>
                    <td className="px-4 py-4 text-sm col-wide-only" data-role="secondary" style={{ color: 'var(--text-secondary)' }}>{c.location || <span className="cell-empty">—</span>}</td>
                    <td className="px-4 py-4" data-role="secondary">
                      <QuickCategory clientId={c.id} category={c.client_category} volunteer={!!c.is_volunteer} />
                    </td>
                    <td className="px-4 py-4 text-sm text-right col-wide-only" data-role="secondary" style={{ color: 'var(--text-secondary)' }}>{c.jobCount} {c.jobCount === 1 ? 'job' : 'jobs'}</td>
                    <td className="px-4 py-4 text-sm text-right" data-role="secondary" style={{ color: 'var(--text-primary)' }}>
                      {/* Volunteer shows in Type; unpaid work has no value. */}
                      {c.is_volunteer && !c.lifetime_value
                        ? <span className="cell-empty">—</span>
                        : formatNZD(c.lifetime_value)}
                    </td>
                    <td className="px-4 py-4 text-right" data-role="trailing">
                      <QuickStatus clientId={c.id} status={c.status} />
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
