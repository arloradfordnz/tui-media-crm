// The wire protocol between /api/ai/chat and every Tui surface.
//
// This replaces an inline-marker text stream ([[WORKING]], [[MUTATED]],
// [[LINK:path|label]] spliced into the prose) which had two real problems:
// the markers were indistinguishable from text the model might itself emit,
// and they carried no information about WHICH tool was running. So a turn that
// silently voided an invoice looked exactly like a turn that read the weather —
// three animated dots either way.
//
// Now every turn is a newline-delimited stream of typed events, and the tool
// calls are shown as receipts: what Tui read, what it wrote, and what failed.

import type { InvoicePreview } from '@/lib/tui/invoice-preview'

export type TuiEvent =
  /** A delta of assistant prose. */
  | { t: 'text'; v: string }
  /** A tool call has started. `id` matches the later `tool_done`. */
  | { t: 'tool'; id: string; name: string; label: string }
  /** That tool call finished. `detail` is a short human summary of the result. */
  | { t: 'tool_done'; id: string; ok: boolean; detail?: string }
  /** A destructive tool was blocked pending explicit approval. */
  | { t: 'confirm'; fingerprint: string; action: string; tone?: 'go' | 'danger' }
  /** A Xero invoice as it now stands, drawn as a card (lib/tui/invoice-preview). */
  | { t: 'invoice'; invoice: InvoicePreview }
  /** An entity was created and is worth a jump-to button. */
  | { t: 'link'; path: string; label: string }
  /** Server data changed; the client should revalidate. */
  | { t: 'mutated' }
  /** Tui is asking Arlo to choose. Rendered as a tap-to-answer popup; his
   *  answers come back as his next message. Ends the turn. */
  | { t: 'ask'; id: string; questions: AskQuestion[] }
  /** The turn failed. Terminal. */
  | { t: 'error'; v: string }
  /** The turn is complete. Terminal. */
  | { t: 'done' }

export type AskOption = { label: string; detail?: string }
/** A question whose options the popup fetches itself while earlier ones are
 *  answered: the contract's legal name, looked up on the Companies Register. */
export type AskLookup = { kind: 'legal_entity'; clientId: string }
export type AskQuestion = { question: string; options: AskOption[]; multi?: boolean; lookup?: AskLookup }

/** Clean an ask_arlo payload from the model into something safe to render. */
export function sanitiseAsk(input: unknown): AskQuestion[] {
  const raw = (input as { questions?: unknown })?.questions
  if (!Array.isArray(raw)) return []
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
  return raw.flatMap((q) => {
    const question = str((q as { question?: unknown })?.question, 200)
    const opts = (q as { options?: unknown })?.options
    const options = (Array.isArray(opts) ? opts : [])
      .map((o) => (typeof o === 'string' ? { label: str(o, 80) } : { label: str((o as AskOption)?.label, 80), detail: str((o as AskOption)?.detail, 160) || undefined }))
      .filter((o) => o.label)
      // The sheet always has its own "type your own answer" box, so a
      // model-written "Other, I'll type it" option is a duplicate of it.
      .filter((o) => !/^(other|something else|custom|none of these)\b/i.test(o.label))
      .slice(0, 5)
    // No options means a typed answer (a name, an email address). One option
    // is not a choice, so that is still malformed.
    if (!question || options.length === 1) return []
    const rawLookup = (q as { lookup?: { kind?: unknown; client_id?: unknown } })?.lookup
    const lookup = rawLookup?.kind === 'legal_entity' && typeof rawLookup.client_id === 'string' && /^[0-9a-f-]{36}$/i.test(rawLookup.client_id)
      ? { kind: 'legal_entity' as const, clientId: rawLookup.client_id }
      : undefined
    return [{ question, options, multi: (q as { multi?: unknown })?.multi === true, ...(lookup ? { lookup } : {}) }]
  })
}

export function encodeEvent(event: TuiEvent): string {
  return JSON.stringify(event) + '\n'
}

// Split a decoded chunk into whole events, returning any trailing partial line
// for the caller to prepend to the next chunk. A JSON object can and will be
// split across network chunks, so parsing per-chunk without this drops events.
export function decodeEvents(buffer: string): { events: TuiEvent[]; rest: string } {
  const lines = buffer.split('\n')
  const rest = lines.pop() ?? ''
  const events: TuiEvent[] = []
  for (const line of lines) {
    if (!line.trim()) continue
    try {
      events.push(JSON.parse(line) as TuiEvent)
    } catch {
      // A malformed line is not worth killing the turn over.
    }
  }
  return { events, rest }
}

// ── Receipt labels ──────────────────────────────────────────────────────────

const TOOL_VERBS: Record<string, string> = {
  search_clients: 'Searching clients',
  get_client: 'Reading client',
  create_client: 'Creating client',
  update_client: 'Updating client',
  search_jobs: 'Searching jobs',
  get_job: 'Reading job',
  create_job: 'Creating job',
  update_job: 'Updating job',
  update_job_status: 'Moving job',
  delete_job: 'Deleting job',
  toggle_task: 'Updating task',
  list_todos: 'Reading to-dos',
  create_todo: 'Adding to-do',
  complete_todo: 'Completing to-do',
  list_events: 'Reading calendar',
  create_event: 'Adding to calendar',
  update_event: 'Updating calendar event',
  delete_event: 'Deleting event',
  list_documents: 'Reading documents',
  create_document: 'Creating document',
  delete_document: 'Deleting document',
  get_document: 'Reading document',
  get_proposal: 'Reading proposal',
  delete_client: 'Deleting client',
  crm_read: 'Looking it up',
  crm_write: 'Updating the CRM',
  prepare_contract: 'Reading what is agreed so far',
  create_contract: 'Drafting contract (takes a minute)',
  update_contract: 'Revising contract',
  prepare_proposal: 'Reading what is known about the job',
  create_proposal: 'Drafting proposal (takes a minute)',
  update_proposal: 'Updating proposal',
  create_deliverable: 'Adding deliverable',
  upload_to_portal: 'Uploading to the portal',
  list_deliverables: 'Reading deliverables',
  get_dashboard_stats: 'Checking the numbers',
  ask_arlo: 'Asking you',
  list_subscriptions: 'Reading subscriptions',
  add_subscription: 'Adding subscription',
  update_subscription: 'Updating subscription',
  cancel_subscription: 'Cancelling subscription',
  send_portal_login: 'Sending portal login',
  send_proposal: 'Sending proposal',
  send_document_to_client: 'Sending document',
  remember: 'Remembering that',
  update_memory: 'Updating memory',
  forget: 'Forgetting that',
  list_xero_contacts: 'Reading Xero contacts',
  create_xero_contact: 'Creating Xero contact',
  update_xero_contact: 'Updating Xero contact',
  list_xero_repeating_invoices: 'Reading repeating invoices',
  create_xero_repeating_invoice: 'Setting up repeating invoice',
  update_xero_repeating_invoice: 'Changing repeating invoice',
  delete_xero_repeating_invoice: 'Stopping repeating invoice',
  create_xero_invoice: 'Raising Xero invoice',
  list_xero_invoices: 'Reading Xero invoices',
  approve_xero_invoice: 'Approving Xero invoice',
  send_xero_invoice: 'Emailing Xero invoice',
  void_xero_invoice: 'Voiding Xero invoice',
  delete_xero_invoice: 'Deleting Xero invoice',
  get_xero_invoice_detail: 'Reading Xero invoice',
  remove_xero_payment: 'Removing Xero payment',
  update_xero_invoice: 'Updating Xero invoice',
  list_recent_emails: 'Reading recent email',
  read_emails: 'Reading email',
  get_content_backlog: 'Checking retainer backlog',
  work_out_travel: 'Working out travel',
  snooze_flag: 'Snoozing that',
  resolve_flag: 'Marking that resolved',
  waive_retainer_month: 'Waiving that month',
  unwaive_retainer_month: 'Un-waiving that month',
  get_your_week: 'Reading Your week',
  hide_week_item: 'Putting that row away',
  get_settings: 'Reading settings',
  update_setting: 'Changing a setting',
  job_location: 'Updating shoot location',
  confirm_shoot: 'Updating that shoot',
  shot_list: 'Updating shot list',
  add_revision: 'Logging revision',
  answer_revision: 'Answering revision',
  set_delivery_status: 'Updating file status',
  send_delivery_file: 'Sending file to client',
  delete_delivery_file: 'Deleting file',
  delete_client_photo: 'Deleting photo',
  list_portal_people: 'Reading portal logins',
  add_portal_person: 'Adding portal login',
  resend_portal_invite: 'Resending portal invite',
  remove_portal_person: 'Removing portal login',
  mark_notifications_read: 'Clearing notifications',
  unhide_week_item: 'Bringing that row back',
  email_suggestion: 'Doing that',
  refresh_crm: 'Refreshing the CRM',
  web_search: 'Searching the web',
}

// The most identifying free-text argument, if the call has one. A receipt that
// says `Searching clients — "hamilton"` is worth far more than one that says
// `search_clients`, and IDs are noise, so only human-meaningful strings qualify.
const DETAIL_KEYS = ['query', 'name', 'title', 'deliverable_title', 'search', 'status', 'reference', 'destination']

export function toolLabel(name: string, input: Record<string, unknown>): string {
  // A new client and their first job are one call now, so one receipt says both.
  const newClient = (input.new_client as { name?: unknown } | undefined)?.name
  if (name === 'create_job' && typeof newClient === 'string' && newClient.trim()) {
    return `Creating client and job — ${newClient.trim()}`
  }
  const verb = TOOL_VERBS[name] ?? name.replace(/_/g, ' ')
  for (const key of DETAIL_KEYS) {
    const value = input[key]
    if (typeof value === 'string' && value.trim() && value.length <= 60) {
      return `${verb} — ${value.trim()}`
    }
  }
  return verb
}

// A one-line human summary of what came back, from the JSON the executor
// returns. Best-effort by design: an unrecognised shape just gets no detail
// rather than a wrong one.
export function summariseResult(raw: string): { ok: boolean; detail?: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: true }
  }

  // An empty list says nothing worth a label ("0 jobs" under "Reading what is
  // agreed so far"), so a count only shows when there is something to count.
  if (Array.isArray(parsed)) {
    return parsed.length ? { ok: true, detail: `${parsed.length} ${parsed.length === 1 ? 'result' : 'results'}` } : { ok: true }
  }
  if (!parsed || typeof parsed !== 'object') return { ok: true }

  const obj = parsed as Record<string, unknown>

  if (obj.status === 'confirmation_required') return { ok: true, detail: 'needs confirmation' }
  if (typeof obj.error === 'string') return { ok: false, detail: obj.error.slice(0, 120) }
  if (obj.success === false) return { ok: false, detail: 'failed' }

  // work_out_travel: the figure is the point of the receipt.
  if (typeof obj.return_km === 'number' && typeof obj.charge_nzd === 'number') {
    return { ok: true, detail: `${obj.return_km} km return · $${obj.charge_nzd}` }
  }

  // The list-shaped tools return the rows under some plural key.
  for (const [key, value] of Object.entries(obj)) {
    if (Array.isArray(value)) {
      return value.length ? { ok: true, detail: `${value.length} ${key.replace(/_/g, ' ')}` } : { ok: true }
    }
  }

  return { ok: true }
}
