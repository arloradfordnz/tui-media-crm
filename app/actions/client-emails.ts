'use server'

import { revalidatePath } from 'next/cache'
import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser } from '@/lib/supabase-admin'
import { executeTool } from '@/lib/ai-tools'
import { actionHref as hrefFor, type EmailAction } from '@/lib/email-actions'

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

type ActionOutcome = { ok: boolean; error?: string; href?: string }

/** Do the one thing a client email suggested (lib/email-actions.ts): add the
 *  event, move the booking, or add the reminder. Runs through the same tool
 *  code Tui uses, so the event syncs to Google Calendar the same way. What it
 *  made is kept on the row so Undo can take it back. */
export async function runEmailAction(emailId: string): Promise<ActionOutcome> {
  if (!(await getAuthUser())) return { ok: false, error: 'Signed out' }
  const supabase = await createServerSupabaseClient()
  const { data: row } = await supabase
    .from('client_emails')
    .select('client_id, suggested_action, action_done_at')
    .eq('id', emailId)
    .maybeSingle()
  const action = row?.suggested_action as EmailAction | null | undefined
  if (!row || !action) return { ok: false, error: 'Nothing to do' }
  if (row.action_done_at) return { ok: true, href: hrefFor(action) }

  let result: Record<string, unknown>
  if (action.type === 'add_event') {
    const out = JSON.parse(await executeTool('create_event', {
      title: action.title,
      event_type: action.event_type,
      date: action.date,
      start_time: action.start_time ?? '',
      end_time: action.end_time ?? '',
      notes: action.notes ?? '',
      job_id: action.job_id ?? '',
      client_id: row.client_id,
    }, supabase))
    if (!out.success) return { ok: false, error: out.error ?? 'Could not add it' }
    result = { event_id: out.event.id }
  } else if (action.type === 'move_event') {
    const { data: before } = await supabase.from('events').select('date, start_time, end_time').eq('id', action.event_id).maybeSingle()
    if (!before) return { ok: false, error: 'That booking is gone' }
    const input: Record<string, unknown> = { event_id: action.event_id, date: action.date }
    if (action.start_time) input.start_time = action.start_time
    if (action.end_time) input.end_time = action.end_time
    const out = JSON.parse(await executeTool('update_event', input, supabase))
    if (!out.success) return { ok: false, error: out.error ?? 'Could not move it' }
    result = { event_id: action.event_id, prev: { date: before.date, start_time: before.start_time, end_time: before.end_time } }
  } else {
    const out = JSON.parse(await executeTool('create_todo', {
      title: action.title,
      due_date: action.due_date ?? '',
      linked_client_id: row.client_id,
    }, supabase))
    if (!out.success) return { ok: false, error: out.error ?? 'Could not add it' }
    result = { todo_id: out.todo.id }
  }

  await supabase.from('client_emails').update({ action_done_at: new Date().toISOString(), action_result: result }).eq('id', emailId)
  revalidatePath('/dashboard')
  revalidatePath('/dashboard/calendar')
  return { ok: true, href: hrefFor(action) }
}

/** Take back what runEmailAction did. */
export async function undoEmailAction(emailId: string): Promise<ActionOutcome> {
  if (!(await getAuthUser())) return { ok: false, error: 'Signed out' }
  const supabase = await createServerSupabaseClient()
  const { data: row } = await supabase
    .from('client_emails')
    .select('suggested_action, action_result')
    .eq('id', emailId)
    .maybeSingle()
  const action = row?.suggested_action as EmailAction | null | undefined
  const result = row?.action_result as { event_id?: string; todo_id?: string; prev?: Record<string, unknown> } | null
  if (!action || !result) return { ok: true }

  const res = action.type === 'add_event' && result.event_id
    ? await supabase.from('events').delete().eq('id', result.event_id)
    : action.type === 'move_event' && result.event_id && result.prev
      ? await supabase.from('events').update(result.prev).eq('id', result.event_id)
      : action.type === 'add_todo' && result.todo_id
        ? await supabase.from('todos').delete().eq('id', result.todo_id)
        : { error: null }
  if (res.error) return { ok: false, error: res.error.message }

  await supabase.from('client_emails').update({ action_done_at: null, action_result: null }).eq('id', emailId)
  revalidatePath('/dashboard')
  revalidatePath('/dashboard/calendar')
  return { ok: true }
}
