import type { SupabaseClient } from '@supabase/supabase-js'
import { getCalendarChoice, syncGoogleCalendar } from '@/lib/google-calendar'
import { getGoogleAccount } from '@/lib/google'

/**
 * Push the CRM's calendar to Google now, and say what happened.
 *
 * Writing an events row does not by itself put anything on the calendar: the
 * dashboard layout runs lib/google-calendar.ts's sync lazily (at most every
 * five minutes, and only while a dashboard page is being loaded). The MCP
 * tools have no dashboard page to ride on, so after any write that touches
 * events they call this, which runs the very same sync immediately. The result
 * goes back to Claude, so "it's on your Business calendar" is something it was
 * told rather than something it assumed.
 *
 * Never throws: the write has already happened, and a calendar that cannot be
 * reached must not turn a saved event into a failed tool call. The next
 * dashboard visit syncs it anyway.
 */
export type CalendarOutcome = {
  /** True when the sync ran and Google accepted what was pushed. */
  synced: boolean
  /** The Google calendar events are written to, e.g. "Business". Null when none is connected or chosen. */
  calendar: string | null
  pushed?: { created: number; updated: number; removed: number; remaining: number }
  note?: string
  error?: string
}

export async function syncCalendarNow(admin: SupabaseClient): Promise<CalendarOutcome> {
  try {
    const [account, choice] = await Promise.all([getGoogleAccount(), getCalendarChoice(admin)])
    if (!account) return { synced: false, calendar: null, note: 'Google is not connected in Settings, so nothing was pushed to a calendar. The change is saved in the CRM.' }
    if (!choice) return { synced: false, calendar: null, note: 'No Google calendar is chosen in Settings, so nothing was pushed to a calendar. The change is saved in the CRM.' }

    const status = await syncGoogleCalendar(admin)
    if (!status.ok) return { synced: false, calendar: choice.name, error: status.error, note: 'Saved in the CRM; the push to Google failed and will be retried on the next dashboard visit.' }
    return {
      synced: true,
      calendar: choice.name,
      pushed: status.pushed,
      ...(status.pushed && status.pushed.remaining > 0 ? { note: `${status.pushed.remaining} calendar changes are still queued and will go out on the next sync.` } : {}),
    }
  } catch (err) {
    return { synced: false, calendar: null, error: err instanceof Error ? err.message : String(err) }
  }
}
