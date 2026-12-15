import { Suspense } from 'react'
import Image from 'next/image'
import { AlertCircle, Plug, Receipt } from 'lucide-react'
import {
  fetchOutstandingInvoicesCached,
  fetchXeroSummaryCached,
  fetchXeroTransactionsCached,
  fetchMonthlyPnlCached,
  type XeroSummary,
  type XeroTransaction,
  type MonthlyPnl,
} from '@/lib/xero'
import { formatNZD, formatDate } from '@/lib/format'
import { getAppSetting } from '@/app/actions/settings'
import MoneyDashboard from './MoneyDashboard'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Money' }

// Everything about money on one page: how the business is doing (profit,
// money in and out, cash and runway, who paid most, transactions) and who
// owes what right now. These used to be two pages, Money and Finance, which
// each spent most of their space pointing at the other.
//
// The unpaid-invoice list streams in behind its own Suspense boundary, so a
// slow outstanding-invoices read never holds up the rest of the page.

type SearchParams = Promise<{ xero?: string; xero_error?: string }>

export default async function MoneyPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams
  let summary: XeroSummary | null = null
  let transactions: XeroTransaction[] = []
  let monthly: MonthlyPnl[] = []
  let fetchError: string | null = null
  let retainerInvoiceDay: number | undefined
  try {
    const [s, t, m, dayStr, reminderSetting] = await Promise.all([
      fetchXeroSummaryCached(),
      fetchXeroTransactionsCached(),
      fetchMonthlyPnlCached(36),
      getAppSetting('retainer_invoice_day'),
      getAppSetting('retainer_invoice_reminder'),
    ])
    summary = s
    transactions = t ?? []
    monthly = m ?? []
    retainerInvoiceDay = reminderSetting === 'off' ? undefined : dayStr ? parseInt(dayStr, 10) : 1
  } catch (e) {
    fetchError = (e as Error).message
    console.error('[Money] Xero fetch failed:', e)
  }

  if (!summary) {
    // A null summary with no thrown error means no connected_accounts row OR a
    // failed token refresh (Xero refresh tokens lapse after 60 days unused).
    // Both land on the reconnect screen, so say which one it likely is.
    const reason = params.xero_error
      ?? fetchError
      ?? 'No active Xero connection found. If you connected before, the login may have expired. Reconnect below.'
    return <NotConnected error={reason} />
  }

  return (
    <MoneyDashboard
      summary={summary}
      transactions={transactions}
      monthly={monthly}
      retainerInvoiceDay={retainerInvoiceDay}
      owed={
        <Suspense fallback={<InvoicesSkeleton />}>
          <Invoices />
        </Suspense>
      }
    />
  )
}

function NotConnected({ error }: { error?: string }) {
  return (
    <div className="flex flex-col items-center justify-center min-h-[60vh] text-center px-6">
      <Image src="/Xero_software_logo.svg.png" alt="Xero" width={120} height={120} className="mb-6" style={{ objectFit: 'contain' }} />
      <h1 className="page-title mb-2">Money</h1>
      <p className="text-sm mb-6" style={{ color: 'var(--text-secondary)' }}>
        Connect your Xero account to pull revenue, unpaid invoices and bank balance.
      </p>
      {error && (
        <div className="card max-w-md mb-4 flex items-start gap-2 text-left" style={{ borderColor: 'var(--danger)' }}>
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" style={{ color: 'var(--danger)' }} />
          <div>
            <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>Couldn&apos;t connect</p>
            <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>{decodeURIComponent(error)}</p>
          </div>
        </div>
      )}
      <a href="/api/auth/xero/start" className="btn-primary">
        <Plug className="w-4 h-4" /> Connect Xero
      </a>
      <p className="text-xs mt-4" style={{ color: 'var(--text-tertiary)' }}>
        You&apos;ll be redirected to Xero to authorise access.
      </p>
    </div>
  )
}

function daysBetween(iso: string, today: string): number {
  return Math.round((Date.parse(today) - Date.parse(iso)) / 86400000)
}

function InvoicesSkeleton() {
  return (
    <div className="card-flush">
      {[0, 1, 2].map((i) => (
        <div key={i} className="px-4 py-4" style={{ borderBottom: '1px solid var(--bg-border)' }}>
          <div className="skeleton" style={{ height: 14, width: '38%', marginBottom: 8 }} />
          <div className="skeleton" style={{ height: 12, width: '22%' }} />
        </div>
      ))}
    </div>
  )
}

async function Invoices() {
  const invoices = await fetchOutstandingInvoicesCached()
  if (invoices === null) {
    // Not "nothing outstanding": that would be a claim about the money, and
    // all we actually know is that Xero did not answer.
    return (
      <div className="card text-sm" style={{ color: 'var(--text-secondary)' }}>
        Couldn&apos;t read unpaid invoices from Xero just now. Refresh in a minute.
      </div>
    )
  }
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Pacific/Auckland' })

  // Only what is actually owed. A DRAFT invoice is a note to yourself, and a
  // fully-paid one that Xero has not closed out is not money outstanding.
  const owed = invoices.filter((inv) => inv.AmountDue > 0 && inv.Status !== 'DRAFT')

  const rows = owed
    .map((inv) => {
      const due = inv.DueDateString?.slice(0, 10) ?? null
      const daysLate = due ? daysBetween(due, today) : 0
      return { inv, due, daysLate, overdue: daysLate > 0 }
    })
    // Latest first: the list is a call order, not a ledger.
    .sort((a, b) => b.daysLate - a.daysLate)

  if (rows.length === 0) {
    return (
      <div className="empty-state card">
        <Receipt className="w-10 h-10 empty-icon" />
        <p className="empty-title">Nothing outstanding</p>
        <p className="empty-description">Every invoice you have raised has been paid.</p>
      </div>
    )
  }

  const overdue = rows.filter((r) => r.overdue)
  const overdueTotal = overdue.reduce((s, r) => s + r.inv.AmountDue, 0)
  const total = rows.reduce((s, r) => s + r.inv.AmountDue, 0)

  return (
    <>
      <div className="card">
        <div className="flex flex-wrap items-baseline gap-x-8 gap-y-2">
          <Figure label="Outstanding" value={formatNZD(total)} count={rows.length} />
          <Figure label="Overdue" value={formatNZD(overdueTotal)} count={overdue.length} danger={overdue.length > 0} />
        </div>
      </div>

      <div className="card-flush">
        <table className="w-full record-table">
          <thead>
            <tr>
              <th className="table-header text-left" style={{ width: '34%' }}>Client</th>
              <th className="table-header text-left" style={{ width: '18%' }}>Invoice</th>
              <th className="table-header text-left" style={{ width: '16%' }}>Due</th>
              <th className="table-header text-right" style={{ width: '14%' }}>Amount</th>
              <th className="table-header text-right" style={{ width: '18%' }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ inv, due, daysLate, overdue: isLate }) => (
              <tr key={inv.InvoiceID} className="table-row">
                <td className="px-4 py-4" data-role="primary">
                  <span className="text-sm font-medium block truncate" title={inv.Contact?.Name} style={{ color: 'var(--text-primary)' }}>
                    {inv.Contact?.Name || 'Unknown contact'}
                  </span>
                </td>
                <td className="px-4 py-4 text-sm truncate" title={inv.InvoiceNumber} data-role="secondary" style={{ color: 'var(--text-secondary)' }}>
                  {inv.InvoiceNumber}
                </td>
                <td className="px-4 py-4 text-sm" data-role="secondary" style={{ color: 'var(--text-secondary)' }}>
                  {due ? formatDate(due) : <span className="cell-empty">—</span>}
                </td>
                <td className="px-4 py-4 text-sm text-right" data-role="secondary" style={{ color: 'var(--text-primary)' }}>
                  {formatNZD(inv.AmountDue)}
                </td>
                <td className="px-4 py-4 text-right" data-role="trailing">
                  {isLate ? (
                    <span className="badge badge-danger">
                      {daysLate} {daysLate === 1 ? 'day' : 'days'} late
                    </span>
                  ) : (
                    <span className="badge badge-muted">
                      {daysLate === 0 ? 'Due today' : `Due in ${-daysLate}d`}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
        Read from Xero. Raising, editing and voiding still happen there, or by asking Tui.
      </p>
    </>
  )
}

function Figure({ label, value, count, danger }: { label: string; value: string; count: number; danger?: boolean }) {
  return (
    <div>
      <p className="label">{label}</p>
      <p className="text-xl font-semibold" style={{ color: danger ? 'var(--danger)' : 'var(--text-primary)' }}>
        {value}
      </p>
      <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
        {count} {count === 1 ? 'invoice' : 'invoices'}
      </p>
    </div>
  )
}
