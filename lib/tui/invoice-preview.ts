// The invoice card in the Tui thread.
//
// Arlo kept opening Xero after every "drafted INV-0186" to see what Tui had
// actually put on it. The create, edit and read calls already get the whole
// invoice back from Xero, so the card is built from that response: what is in
// Xero, not what the model meant to send. Shared by the server (which builds
// it) and the thread (which draws it), so nothing here may import server code.

export type InvoicePreviewLine = { description: string; quantity: number; unitAmount: number; amount: number }

export type InvoicePreview = {
  id: string
  number: string
  status: string
  contact: string | null
  date: string | null
  dueDate: string | null
  reference: string | null
  lines: InvoicePreviewLine[]
  total: number
  amountDue: number | null
  xeroUrl: string
}

type XeroLike = {
  InvoiceID: string
  InvoiceNumber?: string
  Status?: string
  Total?: number
  AmountDue?: number
  Reference?: string
  DateString?: string
  DueDateString?: string
  Date?: string
  DueDate?: string
  Contact?: { Name?: string }
  LineItems?: { Description?: string; Quantity?: number; UnitAmount?: number; LineAmount?: number }[]
}

// Xero's JSON dates are either "2026-11-29T00:00:00" (the *String fields) or
// the old "/Date(1795737600000+0000)/" form. Only the day matters here.
function day(value: string | undefined): string | null {
  if (!value) return null
  const ms = /\/Date\((\d+)/.exec(value)
  if (ms) return new Date(Number(ms[1])).toISOString().slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null
}

export function toInvoicePreview(inv: XeroLike | null | undefined): InvoicePreview | null {
  if (!inv?.InvoiceID) return null
  const lines = (inv.LineItems ?? []).map((l) => {
    const quantity = Number(l.Quantity ?? 1)
    const unitAmount = Number(l.UnitAmount ?? 0)
    return {
      description: (l.Description ?? '').trim(),
      quantity,
      unitAmount,
      amount: Number(l.LineAmount ?? quantity * unitAmount),
    }
  })
  return {
    id: inv.InvoiceID,
    number: inv.InvoiceNumber || 'Draft',
    status: inv.Status ?? 'DRAFT',
    contact: inv.Contact?.Name ?? null,
    date: day(inv.DateString) ?? day(inv.Date),
    dueDate: day(inv.DueDateString) ?? day(inv.DueDate),
    reference: inv.Reference?.trim() || null,
    lines,
    total: Number(inv.Total ?? lines.reduce((s, l) => s + l.amount, 0)),
    amountDue: inv.AmountDue != null ? Number(inv.AmountDue) : null,
    xeroUrl: `https://go.xero.com/AccountsReceivable/View.aspx?InvoiceID=${encodeURIComponent(inv.InvoiceID)}`,
  }
}
