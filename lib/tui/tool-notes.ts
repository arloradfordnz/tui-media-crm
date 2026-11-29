// Tui's working memory between turns.
//
// Only the words of a conversation go back to the model on the next message
// (components/TuiThread.tsx sends role + text). Everything a tool returned,
// the job id, its shoot date, the client it belongs to, was gone by the
// follow-up, and the prompt says never to guess an id, so "when's the shoot?"
// after "find Sky's job" searched for Sky's job all over again.
//
// So each reply is stored with a digest of that turn's tool calls
// (sms_messages.tool_notes), and the chat route puts the recent digests back
// into the context. The digest keeps the shape of the result (ids, names,
// statuses, dates, amounts) and drops the bulk: long text is clipped and long
// lists are cut to their first few rows.

const STRING_MAX = 140
const LIST_MAX = 6
const DEPTH_MAX = 4
const NOTE_MAX = 1400
const TURN_MAX = 4000

// Calls whose results are already in the context every turn, or say nothing
// worth carrying forward.
const SKIP = new Set(['remember', 'update_memory', 'forget', 'ask_arlo'])

function compact(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'string') {
    const s = value.replace(/\s+/g, ' ').trim()
    if (!s) return undefined
    return s.length > STRING_MAX ? `${s.slice(0, STRING_MAX)}…` : s
  }
  if (typeof value !== 'object') return value
  if (Array.isArray(value)) {
    if (value.length === 0) return undefined
    const head = value.slice(0, LIST_MAX).map((v) => compact(v, depth + 1)).filter((v) => v !== undefined)
    return value.length > LIST_MAX ? [...head, `…${value.length - LIST_MAX} more`] : head
  }
  const obj = value as Record<string, unknown>
  // Deep in a result, an object is only worth its identity.
  if (depth >= DEPTH_MAX) {
    const id = obj.id ?? obj.InvoiceID ?? obj.ContactID
    const name = obj.name ?? obj.title ?? obj.InvoiceNumber ?? obj.Name
    return id || name ? { ...(id ? { id } : {}), ...(name ? { name } : {}) } : undefined
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'fingerprint' || k === 'instruction') continue
    const c = compact(v, depth + 1)
    if (c !== undefined) out[k] = c
  }
  return Object.keys(out).length ? out : undefined
}

function clip(s: string, max: number) {
  return s.length > max ? `${s.slice(0, max)}…(cut)` : s
}

export function noteForTool(name: string, input: Record<string, unknown>, result: string): string | null {
  if (SKIP.has(name)) return null
  let parsed: unknown = result
  try { parsed = JSON.parse(result) } catch { /* plain text result */ }
  const args = JSON.stringify(compact(input) ?? {})
  const out = typeof parsed === 'string' ? compact(parsed) : JSON.stringify(compact(parsed) ?? {})
  return clip(`${name}(${clip(args, 240)}) → ${out ?? 'ok'}`, NOTE_MAX)
}

export function joinTurnNotes(notes: string[]): string | null {
  if (notes.length === 0) return null
  return clip(notes.join('\n'), TURN_MAX)
}
