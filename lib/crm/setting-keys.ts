// Setting names and Your week row kinds, apart from lib/crm/settings.ts so the
// calendar and Your week can read them without loading the Google client.

export const SETTING_INSTAGRAM_CALENDAR = 'instagram_calendar'
export const SETTING_WEEK_HIDDEN_KINDS = 'week_hidden_kinds'

/** Every kind of row lib/attention.ts can put in Your week. */
export const WEEK_KINDS: Record<string, string> = {
  revision_request: 'Revision requests from clients',
  client_email: 'Client emails waiting on a reply',
  overdue_task: 'Overdue job tasks',
  overdue_deadline: 'Deadlines that have passed',
  shoot_without_prep: 'Shoots coming up with nothing prepared',
  handover_due: 'Campaign handovers due',
  content_backlog: 'Retainer videos owed',
  shoot_pack: 'Shoot pack the evening before a shoot',
  shoot_check: 'Asking whether a shoot happened',
  shoot_location: 'Asking where a shoot was',
  wedding_enquiry: 'Wedding enquiries with a drafted reply',
  instagram_post: 'Instagram post due or missed',
  month_setup: 'Monthly content jobs that were made',
  month_setup_skipped: 'Monthly content jobs that were skipped',
  retainer_billing: 'Retainers Xero is not billing correctly',
  stalled_job: 'Jobs stuck in editing or review',
  stale_proposal: 'Proposals with no answer',
  cold_lead: 'Leads gone quiet',
}

/** The hidden kinds, from the stored comma list. */
export function parseHiddenKinds(value: string | null | undefined): string[] {
  return (value ?? '').split(',').map((s) => s.trim()).filter((k) => k in WEEK_KINDS)
}
