import type { SupabaseClient } from '@supabase/supabase-js'
import { actionHref, type EmailAction } from '@/lib/email-actions'

// Doing, or taking back, the one thing a client email suggested: the button on
// Your week (app/actions/client-emails.ts) and Tui's email_suggestion tool.

type Db = SupabaseClient
export type ActionOutcome = { ok: boolean; error?: string; href?: string }
/** executeTool from lib/ai-tools.ts, handed in so the two files do not import each other. */
type RunTool = (name: string, input: Record<string, unknown>, db: Db) => Promise<string>

/** Do the one thing a client email suggested (lib/email-actions.ts): add the
 *  event, move the booking, or add the reminder. Runs through the same tool
 *  code Tui uses, so the event syncs to Google Calendar the same way. What it
 *  made is kept on the row so Undo can take it back. */
export async function runSuggestion(supabase: Db, emailId: string, runTool: RunTool): Promise<ActionOutcome> {
  const { data: row } = await supabase
    .from('client_emails')
    .select('client_id, suggested_action, action_done_at')
    .eq('id', emailId)
    .maybeSingle()
  const action = row?.suggested_action as EmailAction | null | undefined
  if (!row || !action) return { ok: false, error: 'Nothing to do' }
  if (row.action_done_at) return { ok: true, href: actionHref(action) }

  let result: Record<string, unknown>
  if (action.type === 'add_event') {
    const out = JSON.parse(await runTool('create_event', {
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
    const out = JSON.parse(await runTool('update_event', input, supabase))
    if (!out.success) return { ok: false, error: out.error ?? 'Could not move it' }
    result = { event_id: action.event_id, prev: { date: before.date, start_time: before.start_time, end_time: before.end_time } }
  } else {
    const out = JSON.parse(await runTool('create_todo', {
      title: action.title,
      due_date: action.due_date ?? '',
      linked_client_id: row.client_id,
    }, supabase))
    if (!out.success) return { ok: false, error: out.error ?? 'Could not add it' }
    result = { todo_id: out.todo.id }
  }

  await supabase.from('client_emails').update({ action_done_at: new Date().toISOString(), action_result: result }).eq('id', emailId)
  return { ok: true, href: actionHref(action) }
}

/** Take back what runSuggestion did. */
export async function undoSuggestion(supabase: Db, emailId: string): Promise<ActionOutcome> {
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
  return { ok: true }
}
