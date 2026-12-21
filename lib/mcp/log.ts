import type { SupabaseClient } from '@supabase/supabase-js'

// The audit trail: one mcp_tool_calls row per tools/call.

export type ToolKind = 'read' | 'write' | 'client'
const MAX_RESULT_CHARS = 20_000

/**
 * Written BEFORE the tool runs. For anything that changes data or contacts a
 * client, a failed insert aborts the call: a write never happens unrecorded.
 */
export async function startCall(admin: SupabaseClient, c: { tool: string; kind: ToolKind; userId: string; clientId: string; input: unknown }): Promise<{ id: string | null }> {
  const { data, error } = await admin.from('mcp_tool_calls')
    .insert({ tool: c.tool, kind: c.kind, user_id: c.userId, client_id: c.clientId, input: c.input ?? {} })
    .select('id').single()
  if (error || !data) {
    console.error('[mcp] could not log tool call start:', error?.message)
    if (c.kind !== 'read') throw new Error('The audit log is unavailable, so this change was not made.')
    return { id: null }
  }
  return { id: data.id as string }
}

export async function finishCall(admin: SupabaseClient, id: string | null, f: { ok: boolean; result: unknown; ms: number }) {
  if (!id) return
  let text = typeof f.result === 'string' ? f.result : JSON.stringify(f.result)
  if (text.length > MAX_RESULT_CHARS) text = `${text.slice(0, MAX_RESULT_CHARS)}… [truncated, ${text.length} chars]`
  const { error } = await admin.from('mcp_tool_calls').update({ status: f.ok ? 'ok' : 'error', result: text, duration_ms: f.ms }).eq('id', id)
  if (error) console.error('[mcp] could not log tool call result:', error.message)
}
