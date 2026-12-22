'use server'

import { revalidatePath } from 'next/cache'
import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser } from '@/lib/supabase-admin'
import { executeTool } from '@/lib/ai-tools'
import { runSuggestion, undoSuggestion, type ActionOutcome } from '@/lib/crm/email-suggestion'

/**
 * Put a Your week row away. `snooze` hides it for a week; otherwise it is Done,
 * which holds until the thing it is about changes (the key carries a version,
 * see lib/attention.ts). Done on an overdue task ticks the task, and on a
 * client email marks it answered, so the record says what happened too.
 */
export async function putAwayAttention(
  key: string,
  opts: { snooze?: boolean; taskId?: string; emailId?: string } = {}
): Promise<{ ok: boolean }> {
  if (!(await getAuthUser())) return { ok: false }
  const supabase = await createServerSupabaseClient()

  if (!opts.snooze && opts.taskId) {
    const { error } = await supabase.from('job_tasks').update({ completed: true }).eq('id', opts.taskId)
    if (error) return { ok: false }
  } else if (!opts.snooze && opts.emailId) {
    const { error } = await supabase.from('client_emails').update({ answered_at: new Date().toISOString() }).eq('id', opts.emailId).is('answered_at', null)
    if (error) return { ok: false }
  } else {
    const until = opts.snooze ? new Date(Date.now() + 7 * 86400000).toISOString() : null
    const { error } = await supabase.from('attention_dismissals').upsert({ key, until }, { onConflict: 'key' })
    if (error) return { ok: false }
  }
  revalidatePath('/dashboard')
  return { ok: true }
}

/** Log a Tui Media Instagram post for today (NZ). Counted against the two
 *  weekly slots in lib/instagram-slots.ts. */
export async function logInstagramPost(): Promise<{ ok: boolean }> {
  if (!(await getAuthUser())) return { ok: false }
  const supabase = await createServerSupabaseClient()
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Pacific/Auckland' })
  const { error } = await supabase.from('social_posts').insert({ posted_on: today })
  revalidatePath('/dashboard')
  revalidatePath('/dashboard/calendar')
  return { ok: !error }
}

async function onSuggestion(run: (db: Awaited<ReturnType<typeof createServerSupabaseClient>>) => Promise<ActionOutcome>): Promise<ActionOutcome> {
  if (!(await getAuthUser())) return { ok: false, error: 'Signed out' }
  const res = await run(await createServerSupabaseClient())
  revalidatePath('/dashboard')
  revalidatePath('/dashboard/calendar')
  return res
}

/** Do the one thing a client email suggested (lib/crm/email-suggestion.ts). */
export async function runEmailAction(emailId: string): Promise<ActionOutcome> {
  return onSuggestion((db) => runSuggestion(db, emailId, executeTool))
}

/** Take back what runEmailAction did. */
export async function undoEmailAction(emailId: string): Promise<ActionOutcome> {
  return onSuggestion((db) => undoSuggestion(db, emailId))
}
