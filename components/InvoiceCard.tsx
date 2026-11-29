import { ArrowUpRight, ReceiptText } from 'lucide-react'
import type { InvoicePreview } from '@/lib/tui/invoice-preview'

// A Xero invoice drawn in the Tui thread, from what Xero sent back after the
// create or edit (lib/tui/invoice-preview.ts). Same facts as Xero's own edit
// screen, in the CRM's look, so checking a draft does not mean opening Xero.

const money = new Intl.NumberFormat('en-NZ', { style: 'currency', currency: 'NZD', minimumFractionDigits: 2 })
const qtyFmt = new Intl.NumberFormat('en-NZ', { maximumFractionDigits: 2 })

function shortDate(iso: string | null) {
  if (!iso) return null
  const d = new Date(`${iso}T12:00:00`)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric' })
}

function statusBadge(inv: InvoicePreview): { label: string; tone: string } {
  switch (inv.status) {
    case 'DRAFT': return { label: 'Draft', tone: 'badge-muted' }
    case 'SUBMITTED': return { label: 'Awaiting approval', tone: 'badge-warning' }
    case 'PAID': return { label: 'Paid', tone: 'badge-success' }
    case 'VOIDED': return { label: 'Voided', tone: 'badge-muted' }
    case 'DELETED': return { label: 'Deleted', tone: 'badge-muted' }
    case 'AUTHORISED': {
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Pacific/Auckland' })
      if (inv.dueDate && inv.dueDate < today && (inv.amountDue ?? inv.total) > 0) return { label: 'Overdue', tone: 'badge-danger' }
      return { label: 'Awaiting payment', tone: 'badge-accent' }
    }
    default: return { label: inv.status.charAt(0) + inv.status.slice(1).toLowerCase(), tone: 'badge-muted' }
  }
}

export default function InvoiceCard({ invoice }: { invoice: InvoicePreview }) {
  const badge = statusBadge(invoice)
  const owing = invoice.amountDue != null && invoice.amountDue > 0 && invoice.amountDue < invoice.total
  const meta: [string, string | null][] = [
    ['To', invoice.contact],
    ['Reference', invoice.reference],
    ['Issued', shortDate(invoice.date)],
    ['Due', shortDate(invoice.dueDate)],
  ]

  return (
    <div className="tui-inv">
      <div className="tui-inv-head">
        <ReceiptText className="tui-inv-icon" aria-hidden="true" />
        <span className="tui-inv-number">{invoice.number}</span>
        <span className={`badge badge-sm ${badge.tone}`}>{badge.label}</span>
      </div>

      <dl className="tui-inv-meta">
        {meta.filter(([, v]) => v).map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>

      <ul className="tui-inv-lines">
        {invoice.lines.map((l, i) => (
          <li key={i} className="tui-inv-line">
            <div className="tui-inv-desc">
              <span>{l.description || 'No description'}</span>
              {l.quantity !== 1 && (
                <span className="tui-inv-qty">{qtyFmt.format(l.quantity)} × {money.format(l.unitAmount)}</span>
              )}
            </div>
            <span className="tui-inv-amt">{money.format(l.amount)}</span>
          </li>
        ))}
      </ul>

      <div className="tui-inv-total">
        <span>Total</span>
        <span className="tui-inv-amt">{money.format(invoice.total)}</span>
      </div>
      {owing && (
        <div className="tui-inv-owing">
          <span>Still owing</span>
          <span className="tui-inv-amt">{money.format(invoice.amountDue!)}</span>
        </div>
      )}

      <a className="tui-inv-open" href={invoice.xeroUrl} target="_blank" rel="noopener noreferrer">
        Open in Xero <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
      </a>
    </div>
  )
}
