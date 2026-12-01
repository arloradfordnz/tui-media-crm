import type { SupabaseClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase-admin'

// The Tui thread. Telegram and every dashboard surface read and write the same
// sms_messages rows, so there is exactly one conversation with Tui regardless
// of where you happen to be typing.
export type ThreadMessage = {
  direction: 'inbound' | 'outbound'
  body: string
  created_at: string
}

// The conversation starts fresh every day at midnight NZ time, and whenever
// Arlo types /clear. Nothing is deleted: rows from before that point are
// simply not shown and not sent to the model. What Tui should keep for good is
// in ai_memories, which this does not touch.
const CLEARED_AT_KEY = 'tui_thread_cleared_at'

/** Midnight at the start of the current NZ day, as an ISO timestamp. */
export function nzDayStartISO(now: Date = new Date()): string {
  const day = now.toLocaleDateString('en-CA', { timeZone: 'Pacific/Auckland' })
  const utcMidnight = Date.parse(`${day}T00:00:00Z`)
  const at = new Date(utcMidnight)
  const offset =
    Date.parse(at.toLocaleString('en-US', { timeZone: 'Pacific/Auckland' })) -
    Date.parse(at.toLocaleString('en-US', { timeZone: 'UTC' }))
  return new Date(utcMidnight - offset).toISOString()
}

/**
 * Where the visible conversation starts: midnight NZ today, or the last
 * /clear if that was later. app_settings is admin-only, so it is read with the
 * service role; a failed read falls back to midnight rather than breaking chat.
 */
export async function threadSince(now: Date = new Date()): Promise<string> {
  const midnight = nzDayStartISO(now)
  try {
    const admin = createAdminClient()
    if (!admin) return midnight
    const { data } = await admin.from('app_settings').select('value').eq('key', CLEARED_AT_KEY).maybeSingle()
    const cleared = typeof data?.value === 'string' ? data.value : null
    return cleared && cleared > midnight ? cleared : midnight
  } catch {
    return midnight
  }
}

/** /clear: everything said before now drops out of every surface and the model's view. */
export async function clearTuiThread(): Promise<boolean> {
  const admin = createAdminClient()
  if (!admin) return false
  const { error } = await admin
    .from('app_settings')
    .upsert({ key: CLEARED_AT_KEY, value: new Date().toISOString(), updated_at: new Date().toISOString() })
  return !error
}

// Oldest-first, which is the order the UI renders and the order the model
// wants. The query itself is newest-first because that is the only way to take
// the LAST n rows without a full scan.
export async function getTuiThread(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: SupabaseClient<any, any, any>,
  limit = 12
): Promise<ThreadMessage[]> {
  const { data } = await supabase
    .from('sms_messages')
    .select('direction, body, created_at')
    .gte('created_at', await threadSince())
    .order('created_at', { ascending: false })
    .limit(limit)

  return ((data ?? []) as ThreadMessage[]).slice().reverse()
}
