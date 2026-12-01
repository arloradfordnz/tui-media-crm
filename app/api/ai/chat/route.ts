import { threadSince } from '@/lib/tui/thread'
import Anthropic from '@anthropic-ai/sdk'
import { NextRequest, after } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'
import { TOOLS, MUTATING_TOOLS, executeTool } from '@/lib/ai-tools'
import { WEB_SEARCH_TOOL_BASIC } from '@/lib/web-search'
import { buildDashboardSystem } from '@/lib/assistant-persona'
import { getContentBacklog, summariseBacklog } from '@/lib/content-backlog'
import { encodeEvent, toolLabel, summariseResult, sanitiseAsk, type TuiEvent } from '@/lib/tui/receipts'
import { recordPendingAction } from '@/lib/assistant-approvals'
import { tidyPunctuation } from '@/lib/tui/text'
import { listMemories, formatMemories } from '@/lib/ai-memory'
import { noteForTool, joinTurnNotes } from '@/lib/tui/tool-notes'

// Dashboard surface of the Tui assistant. Same persona and same tool set as
// the Telegram brain (lib/assistant-agent.ts) — this route just swaps the
// delivery: streamed text into the chat panel instead of send_message.
//
// By default both sides of an exchange are logged into sms_messages, the same
// table the Telegram loop reads and writes, so the Tui AI page, the ⌘K
// overlay and Telegram are one continuous conversation.
//
// `persist: false` opts out of that, and the Today panel sends it. A question
// asked in passing while looking at the dashboard should not land in the
// middle of a Telegram thread, and should not be there waiting the next time
// the dashboard is opened. Nothing else changes: the same tools run, and the
// same reads happen. It is only the logging that is skipped.

// A turn can run several model rounds, tool writes, a web search, and a full
// contract draft on Opus (a minute or more on its own). 300s is the Hobby
// plan's ceiling with Fluid compute, which is also the project's default; the
// 60 this used to say was cutting the default DOWN, not raising it.
export const maxDuration = 300

// Static system prompt — stable across turns, cached with a cache_control
// breakpoint and reused on every request.
const STATIC_SYSTEM = buildDashboardSystem()

async function getDynamicContext(supabase: ReturnType<typeof createServerSupabaseClient> extends Promise<infer T> ? T : never) {
  const now = new Date()
  // NZ wall-clock, not UTC — the model needs the real local day and time or it
  // greets wrong and miscompares dates.
  const todayISO = now.toLocaleDateString('en-CA', { timeZone: 'Pacific/Auckland' })
  const nowNZ = now.toLocaleString('en-NZ', { timeZone: 'Pacific/Auckland', weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', hour12: true })
  const weekFromNow = new Date(now.getTime() + 7 * 86400000).toLocaleDateString('en-CA', { timeZone: 'Pacific/Auckland' })
  const staleThreshold = new Date(now.getTime() - 7 * 86400000).toISOString()

  // All parallel — one round-trip's worth of latency for the whole context.
  //
  // What goes in here is a latency trade, and the exchange rate is brutally in
  // favour of loading more: every tool round costs a full model call, measured
  // at ~1.4s, while one more query inside this existing parallel wave costs
  // nothing (they all finish together) and a few hundred uncached tokens.
  //
  // The client roster is here rather than behind search_clients — a name to
  // an id has no meaningful staleness window and nobody ever asks Tui to
  // "check" a client roster, so it is safe to answer from context with zero
  // rounds and no expectation of a receipt.
  //
  // Outstanding Xero invoices used to be here too, and it was a mistake: it
  // meant a direct "is that invoice sent" or "who owes me money" COULD be
  // answered from a snapshot that might be minutes old, and the model did
  // exactly that — no tool call, no receipt, and (worse) no guarantee the
  // answer was still true. Telling it in the prompt to call the real tool
  // for a direct check anyway did not reliably hold. So money status is
  // mechanical now, the same fix as the confirm button: it is not in
  // context, at all, which means the ONLY way to answer a Xero question is
  // to actually call list_xero_invoices / get_xero_invoice_detail — a real
  // receipt every time, not a prompt asking nicely for one.
  //
  // IMAP is still deliberately absent for the same reason web search would
  // be: a live round trip on every single message. Xero invoices are simply
  // not fetched here at all now, live or cached.
  const since = await threadSince(now)
  const [
    { data: weekEvents },
    { data: activeJobs },
    { count: totalClients },
    { data: overdueTasks },
    { data: stalledJobs },
    { data: recentThread },
    backlog,
    { data: clientRoster },
    memories,
    { data: earlierLookups },
  ] = await Promise.all([
    supabase.from('events').select('title, event_type, date, start_time').gte('date', todayISO).lte('date', weekFromNow).order('date').order('start_time').limit(7),
    supabase.from('jobs').select('name, status, clients(name)').not('status', 'in', '("delivered","archived")').order('created_at', { ascending: false }).limit(8),
    supabase.from('clients').select('*', { count: 'exact', head: true }),
    supabase.from('job_tasks').select('title, due_date, jobs(name)').eq('completed', false).not('due_date', 'is', null).lte('due_date', todayISO).order('due_date').limit(10),
    supabase.from('jobs').select('name, status, updated_at, clients(name)').in('status', ['editing', 'review']).lt('updated_at', staleThreshold).order('updated_at').limit(10),
    supabase.from('sms_messages').select('direction, body, created_at').gte('created_at', since).order('created_at', { ascending: false }).limit(8),
    getContentBacklog(supabase, now).catch(() => null),
    supabase.from('clients').select('id, name').order('name').limit(60),
    listMemories(supabase).catch(() => []),
    // What the tools found on earlier turns today (lib/tui/tool-notes.ts). Its
    // own query, so a database without the column yet loses only this block.
    supabase.from('sms_messages').select('tool_notes, created_at').eq('direction', 'outbound').not('tool_notes', 'is', null).gte('created_at', since).order('created_at', { ascending: false }).limit(6),
  ])

  const clientName = (j: { clients: unknown }) => (j.clients as { name: string } | null)?.name

  const lines = [`current_time_nz: ${nowNZ} (today: ${todayISO}). Clients: ${totalClients ?? 0}.`]

  if ((weekEvents ?? []).length > 0)
    lines.push(`Schedule (7d): ${(weekEvents ?? []).map(e => `${e.date?.split('T')[0]} ${e.start_time || ''} ${e.title} (${e.event_type})`).join(' | ')}`)

  if ((activeJobs ?? []).length > 0)
    lines.push(`Active jobs: ${(activeJobs ?? []).map(j => `"${j.name}" [${j.status}]${clientName(j) ? ` — ${clientName(j)}` : ''}`).join(' | ')}`)

  if ((overdueTasks ?? []).length > 0)
    lines.push(`Overdue tasks: ${(overdueTasks ?? []).map(t => `"${t.title}" due ${t.due_date}${(t.jobs as unknown as { name: string } | null)?.name ? ` (${(t.jobs as unknown as { name: string }).name})` : ''}`).join(' | ')}`)

  if ((stalledJobs ?? []).length > 0)
    lines.push(`Stalled 7d+ in editing/review: ${(stalledJobs ?? []).map(j => `"${j.name}" [${j.status}]${clientName(j) ? ` — ${clientName(j)}` : ''}`).join(' | ')}`)

  const backlogText = backlog ? summariseBacklog(backlog) : ''
  if (backlogText) lines.push(backlogText)

  // The roster is here so "invoice Sky" resolves to a real client_id without a
  // search_clients round. IDs included deliberately: a name alone would still
  // force the lookup it is here to save.
  if ((clientRoster ?? []).length > 0)
    lines.push(`Clients (id — name, use these IDs directly instead of calling search_clients): ${(clientRoster ?? []).map(c => `${c.id} — ${c.name}`).join(' | ')}`)


  const memoryText = formatMemories(memories)
  if (memoryText) lines.push(memoryText)

  if ((recentThread ?? []).length > 0)
    lines.push(`Recent thread with Arlo (oldest first, today's conversation): ${(recentThread ?? []).slice().reverse().map(m => `${m.direction === 'inbound' ? 'Arlo' : 'You'}: ${m.body}`).join(' | ')}`)

  if ((earlierLookups ?? []).length > 0)
    lines.push(`EARLIER LOOKUPS. What your tools returned on your last few turns, oldest first (long text clipped, long lists cut). Reuse these ids and facts for follow-ups instead of searching again. Anything written since then: trust the write's result over these.\n${(earlierLookups ?? []).slice().reverse().map((r: { tool_notes: string; created_at: string }) => `[${new Date(r.created_at).toLocaleTimeString('en-NZ', { timeZone: 'Pacific/Auckland', hour: 'numeric', minute: '2-digit' })}]\n${r.tool_notes}`).join('\n')}`)

  return lines.join('\n')
}

// A turn can fail for reasons that are worth naming. "Something went wrong"
// on an expired key or an empty credit balance costs an afternoon of debugging
// the wrong thing — this is a single-operator tool, and the person reading the
// message is the person who can fix the account.
function describeFailure(err: unknown): string {
  const status = (err as { status?: number })?.status
  // Belt and braces on the shape. The SDK's APIError carries the parsed body
  // on .error, but it also stringifies the whole body into .message, and which
  // one survives depends on where in the stream the failure surfaced — so
  // match against both rather than guessing.
  const detail = (err as { error?: { error?: { message?: string } } })?.error?.error?.message ?? ''
  const raw = err instanceof Error ? err.message : String(err ?? '')
  const message = `${detail} ${raw}`

  if (/credit balance/i.test(message)) {
    return 'Out of Anthropic API credit, so I can\'t think right now. Top up the account and I\'ll be back.'
  }
  if (status === 401 || /api key/i.test(message)) {
    return 'My Anthropic API key is being rejected. Worth checking ANTHROPIC_API_KEY.'
  }
  if (status === 429) {
    return 'Rate limited by Anthropic. Give it a minute and ask again.'
  }
  if (status === 529 || status === 503) {
    return 'Anthropic is overloaded right now. Try again shortly.'
  }
  // Name the actual error. A bare "something went wrong" sent the last
  // investigation looking in the wrong place.
  const short = (detail || raw).replace(/\s+/g, ' ').trim().slice(0, 140)
  return short ? `Something went wrong on my end (${short}). Try again.` : 'Something went wrong there. Try again.'
}

// ── "I'm sending it now" with nothing behind it ─────────────────────────────
//
// Three separate times Tui answered "Sending INV-0168 to Sky Automotive now."
// and never called send_xero_invoice. No tool_use block means no receipt, no
// confirmation card, and no invoice — Arlo read a sentence saying the thing
// had happened when nothing had. The prompt was told twice to always follow an
// opener with the tool call; it held in isolated tests and did not hold in
// practice, which is the point at which prompting stops being the fix.
//
// So the claim is checked against what actually ran. Sentence-initial, present
// tense, first person: "Sending X now", "I'm marking that delivered",
// "Drafting the invoice". Deliberately narrow — past-tense description of
// history ("that was sent last week"), questions and offers ("want me to send
// it?") all have to miss, because the response to a match is to force a tool
// call, and forcing one that was never needed is its own small harm.
const ACTION_CLAIM =
  /(^|[.!?]\s+)(i'?m\s+|i\s+will\s+|i'?ll\s+|let me\s+)?(sending|send|creating|create|drafting|draft|raising|raise|updating|update|marking|mark|moving|move|deleting|delete|approving|approve|voiding|void|logging|log|invoicing|emailing|email)\b/i

// A question or an offer is not a claim, however it starts.
const OFFER_OR_QUESTION = /\?\s*$|\b(want me to|should i|shall i|do you want)\b/i

function claimsUnfulfilledAction(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return false
  if (OFFER_OR_QUESTION.test(trimmed)) return false
  return ACTION_CLAIM.test(trimmed)
}

// ── POST Handler ───────────────────────────────────────────────────────────────

export async function POST(request: NextRequest) {
  if (!(await getAuthUser())) return unauthorizedResponse()

  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) {
    return Response.json({ error: 'ANTHROPIC_API_KEY is not configured.' }, { status: 500 })
  }

  const { messages, approvals, persist: persistFlag } = await request.json()
  if (!messages || !Array.isArray(messages)) {
    return Response.json({ error: 'Messages array is required.' }, { status: 400 })
  }
  // Fingerprints the user has explicitly approved for THIS request. They are
  // bound to the tool name plus its exact arguments (lib/ai-tools
  // toolFingerprint), so approving one deletion cannot authorise a different
  // one, and they are never persisted — an approval dies with the request that
  // carried it.
  const approvedFingerprints: string[] = Array.isArray(approvals)
    ? approvals.filter((a: unknown): a is string => typeof a === 'string')
    : []

  // Default true: only a caller that explicitly opts out is ephemeral, so a
  // malformed or older client still gets the shared-thread behaviour.
  const persist = persistFlag !== false

  const anthropic = new Anthropic({ apiKey })
  const supabase = await createServerSupabaseClient()

  const apiMessages: Anthropic.MessageParam[] = messages.map((m: { role: string; content: string }) => ({
    role: m.role as 'user' | 'assistant',
    content: m.content,
  }))

  // Log the inbound message into the shared Telegram thread, in parallel with
  // building context so it costs no extra latency.
  const lastUser = [...apiMessages].reverse().find((m) => m.role === 'user')
  const inboundBody = typeof lastUser?.content === 'string' ? lastUser.content : null

  const [dynamicContext] = await Promise.all([
    getDynamicContext(supabase),
    persist && inboundBody && !inboundBody.startsWith('[Project context:')
      ? supabase.from('sms_messages').insert({ direction: 'inbound', body: inboundBody })
      : Promise.resolve(),
  ])

  const encoder = new TextEncoder()

  const stream = new ReadableStream({
    async start(controller) {
      // If the browser goes away mid-turn (a dropped signal, a backgrounded
      // phone), enqueue throws. That used to abort the turn wherever it was,
      // so a client could be created and the job that needed its id never
      // made. Now the turn finishes its work regardless and only the
      // streaming stops.
      let open = true
      const send = (event: TuiEvent) => {
        if (!open) return
        try {
          controller.enqueue(encoder.encode(encodeEvent(event)))
        } catch {
          open = false
        }
      }
      const close = () => {
        if (!open) return
        open = false
        try { controller.close() } catch { /* already closed */ }
      }

      let mutated = false
      // A digest of every tool call this turn, saved with the reply so the
      // next message can reuse what was found (lib/tui/tool-notes.ts).
      const turnNotes: string[] = []
      const saveOutbound = async (body: string) => {
        const tool_notes = joinTurnNotes(turnNotes)
        const { error } = await supabase.from('sms_messages').insert({ direction: 'outbound', body, ...(tool_notes ? { tool_notes } : {}) })
        // Before the migration lands the column is missing; keep the words.
        if (error && tool_notes) await supabase.from('sms_messages').insert({ direction: 'outbound', body })
      }
      try {
        const currentMessages: Anthropic.MessageParam[] = [...apiMessages]
        let finalText = ''
        const maxRounds = 10
        // Set for exactly one round after an unfulfilled action claim, so the
        // model has to produce a tool_use block instead of another sentence.
        let forceToolUse = false
        let alreadyForced = false

        // Two cache breakpoints: one after the large static system prompt, one
        // after the tool list. The static prompt hits the cache on every turn
        // regardless of changing live context; the second breakpoint extends
        // the cache over system + tools so a stable live context also hits.
        //
        // Web search sits last so the breakpoint covers it too. It runs on
        // Anthropic's side; see lib/web-search.ts.
        const cachedTools: Anthropic.ToolUnion[] = [
          ...TOOLS,
          { ...WEB_SEARCH_TOOL_BASIC, cache_control: { type: 'ephemeral' } },
        ]
        const systemBlocks: Anthropic.TextBlockParam[] = [
          { type: 'text', text: STATIC_SYSTEM, cache_control: { type: 'ephemeral' } },
          { type: 'text', text: dynamicContext },
        ]

        for (let round = 0; round < maxRounds; round++) {
          const anthropicStream = anthropic.messages.stream({
            // Haiku 5.5: a tenth of Haiku 4.5's price and much better at
            // following the prompt, which is most of what goes wrong here.
            // It thinks by default; effort 'low' lets it skip thinking on a
            // one-liner and still think through a pasted email thread, which
            // keeps a routine reply as quick as 4.5's was. Thinking blocks
            // ride along in finalMessage.content and are echoed back
            // unchanged with the tool results below, as the API requires.
            model: 'claude-haiku-5-5',
            output_config: { effort: 'low' },
            // Thinking draws from the same budget as the reply, so the old
            // 1024 ceiling could cut an answer off after a long think.
            max_tokens: 4096,
            system: systemBlocks,
            messages: currentMessages,
            tools: cachedTools,
            // 'any' = must call some tool, model picks which. Only ever set by
            // the unfulfilled-claim guard below, and only once per turn.
            ...(forceToolUse ? { tool_choice: { type: 'any' as const } } : {}),
          })
          forceToolUse = false

          // This round's prose on its own. finalText spans the whole turn, and
          // the claim check has to look at what was just said, not at an
          // opener from two rounds ago that was already honoured.
          let roundText = ''
          anthropicStream.on('text', (text) => {
            finalText += text
            roundText += text
            send({ t: 'text', v: text })
          })

          // A web search is a receipt like any other tool, and it has to start
          // spinning the moment the model decides to search, not when the round
          // is over, or there is nothing to animate. The query is still being
          // streamed when the call starts, so it joins the receipt on finish.
          const searchQueries = new Map<string, string>()
          anthropicStream.on('contentBlock', (block) => {
            if (block.type === 'server_tool_use' && block.name === 'web_search') {
              const q = (block.input as { query?: unknown } | null)?.query
              if (typeof q === 'string') searchQueries.set(block.id, q)
            }
          })
          anthropicStream.on('streamEvent', (ev) => {
            if (ev.type !== 'content_block_start') return
            const block = ev.content_block
            if (block.type === 'server_tool_use' && block.name === 'web_search') {
              send({ t: 'tool', id: block.id, name: 'web_search', label: toolLabel('web_search', {}) })
            } else if (block.type === 'web_search_tool_result') {
              // A failed search is still a 200, with an error object where the
              // list of results would be.
              const hits = Array.isArray(block.content) ? block.content.length : null
              const q = searchQueries.get(block.tool_use_id)
              const count = hits === null ? 'search failed' : `${hits} ${hits === 1 ? 'result' : 'results'}`
              send({ t: 'tool_done', id: block.tool_use_id, ok: hits !== null, detail: q ? `${q} · ${count}` : count })
            }
          })

          const finalMessage = await anthropicStream.finalMessage()

          // Web searches run inside that call, on Anthropic's side, so what is
          // known after it is already stale. Their receipts were emitted live
          // from the stream above; this is only for the claim guard below.
          const searches = finalMessage.content.filter(
            (b): b is Anthropic.ServerToolUseBlock => b.type === 'server_tool_use' && b.name === 'web_search'
          )

          // A long search can pause the turn. Resume from where it stopped,
          // with no new user message.
          if (finalMessage.stop_reason === 'pause_turn') {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            currentMessages.push({ role: 'assistant', content: finalMessage.content as any })
            continue
          }

          const toolUseBlocks = finalMessage.content.filter(
            (block) => block.type === 'tool_use'
          )

          if (toolUseBlocks.length === 0) {
            // Said it was doing something, did nothing. Give it exactly one
            // forced round rather than letting the claim stand.
            //
            // For a CONFIRM_TOOLS action this lands exactly where it should:
            // the forced call comes back confirmation_required, the card
            // appears, and nothing actually happens until Arlo presses it. If
            // the guard misfires on a turn that genuinely needed no tool, the
            // model picks a read and the cost is one stray receipt — a far
            // better failure than a phantom send.
            // A round that searched the web did act, just not through tool_use,
            // so "Searching for them now." is not an unfulfilled claim.
            if (!alreadyForced && !mutated && searches.length === 0 && claimsUnfulfilledAction(roundText)) {
              alreadyForced = true
              forceToolUse = true
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              currentMessages.push({ role: 'assistant', content: finalMessage.content as any })
              currentMessages.push({
                role: 'user',
                content:
                  'You just said you were doing that, but you did not call the tool, so nothing happened. Make the call now with the arguments you already have. Do not reply with text.',
              })
              continue
            }

            // Log the reply into the shared thread so the Telegram brain knows
            // what was already discussed here and doesn't re-flag it.
            //
            // after(), not await: this insert is a full Supabase round trip
            // (~130ms) that used to sit between the last word of the reply and
            // the 'done' event, with the composer disabled for all of it. The
            // Telegram brain does not need the row before Arlo can type his
            // next message, so it goes out after the response flushes. A bare
            // floating promise would be frozen at flush on Vercel (see
            // AGENTS.md on the Xero cache) — after() is the one that survives.
            if (persist && finalText.trim()) {
              const body = tidyPunctuation(finalText.trim())
              after(() => saveOutbound(body))
            }
            send({ t: 'done' })
            close()
            return
          }

          // ask_arlo is not a tool to run, it is a question for Arlo. It is
          // pulled out of the round, shown as a popup once anything else in the
          // round has run, and then the turn ends: his tapped answers arrive
          // as his next message.
          const askBlocks = toolUseBlocks.filter((b) => b.type === 'tool_use' && b.name === 'ask_arlo')
          const runBlocks = toolUseBlocks.filter((b) => !(b.type === 'tool_use' && b.name === 'ask_arlo'))

          // Announce every call BEFORE running it, so the receipt appears while
          // the work is in flight rather than after it. This is the whole point
          // of the rewrite: a turn that voids an invoice should not look
          // identical to a turn that reads the calendar.
          for (const block of runBlocks) {
            if (block.type !== 'tool_use') continue
            send({
              t: 'tool',
              id: block.id,
              name: block.name,
              label: toolLabel(block.name, block.input as Record<string, unknown>),
            })
          }

          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          currentMessages.push({ role: 'assistant', content: finalMessage.content as any })

          // Run tool calls in parallel — most are independent Supabase queries,
          // so fanning them out hides round-trip latency when the model asks
          // for several lookups at once.
          const results = await Promise.all(
            runBlocks.map(async (block) => {
              if (block.type !== 'tool_use') return null
              const result = await executeTool(block.name, block.input as Record<string, unknown>, supabase, { approvals: approvedFingerprints })
              return { block, result }
            })
          )

          const toolResults: Anthropic.ToolResultBlockParam[] = []
          for (const entry of results) {
            if (!entry) continue
            const { block, result } = entry
            toolResults.push({ type: 'tool_result', tool_use_id: block.id, content: result })
            const note = noteForTool(block.name, block.input as Record<string, unknown>, result)
            if (note) turnNotes.push(note)

            const { ok, detail } = summariseResult(result)

            // Tell the page the moment a write lands, not at the end of the
            // turn. The model often writes in round one and then spends
            // another round or two reading things back before it says
            // anything, so a single `mutated` at the end meant the job board
            // behind the chat sat stale for seconds after the work was
            // already done. Emitting per write makes the dashboard move while
            // Tui is still talking.
            if (MUTATING_TOOLS.has(block.name) && ok) {
              mutated = true
              send({ t: 'mutated' })
            }

            send({ t: 'tool_done', id: block.id, ok, detail })

            try {
              const parsed = JSON.parse(result)
              // The invoice as Xero now has it, so Arlo can check it here
              // instead of opening Xero. Before the confirm card, so the Send
              // button sits under the invoice it sends.
              if (parsed.invoice_preview && !parsed.error) send({ t: 'invoice', invoice: parsed.invoice_preview })
              // A destructive call the user has not approved. Surface the
              // fingerprint so the UI can offer a real approve button rather
              // than relying on the model to relay the question faithfully.
              if (parsed.status === 'confirmation_required' && parsed.fingerprint) {
                // Park the exact call so /api/ai/confirm can run it verbatim
                // when Arlo taps the button, without asking the model to
                // reissue it. Best-effort: if the store is unavailable the
                // button falls back to the old "tell the model yes" path.
                await recordPendingAction(supabase, {
                  fingerprint: parsed.fingerprint,
                  toolName: block.name,
                  toolInput: block.input as Record<string, unknown>,
                  description: parsed.action ?? 'Confirm this action.',
                }).catch(() => null)
                send({ t: 'confirm', fingerprint: parsed.fingerprint, action: parsed.action ?? 'Confirm this action.', tone: parsed.tone === 'go' ? 'go' : 'danger' })
              }
              if (parsed.success) {
                if (parsed.client?.id) send({ t: 'link', path: `/dashboard/clients/${parsed.client.id}`, label: `View ${parsed.client.name || 'Client'}` })
                if (parsed.job?.id) send({ t: 'link', path: `/dashboard/jobs/${parsed.job.id}`, label: `View ${parsed.job.name || 'Job'}` })
                if (parsed.document?.id) send({ t: 'link', path: `/dashboard/documents/${parsed.document.id}`, label: `View ${parsed.document.name || 'Document'}` })
                if (parsed.event?.id) send({ t: 'link', path: `/dashboard/calendar`, label: 'View Calendar' })
                if (parsed.proposal?.id && parsed.proposal?.job_id) send({ t: 'link', path: `/dashboard/jobs/${parsed.proposal.job_id}/proposal/${parsed.proposal.id}`, label: 'View proposal' })
              }
            } catch { /* not JSON or no link needed */ }
          }

          // Every tool_use needs a tool_result, ask_arlo included. A malformed
          // ask gets an error back so the model can fix it on the next round
          // instead of the turn dying on an unmatched tool call.
          for (const b of askBlocks) {
            if (b.type !== 'tool_use') continue
            const ok = sanitiseAsk(b.input).length > 0
            toolResults.push({
              type: 'tool_result',
              tool_use_id: b.id,
              content: ok ? 'Shown to Arlo as a popup.' : 'Each question needs a question, and either at least two options or none (for a typed answer). Ask again, or ask in plain text.',
              ...(ok ? {} : { is_error: true }),
            })
          }

          currentMessages.push({ role: 'user', content: toolResults })

          if (askBlocks.length > 0) {
            const block = askBlocks[0]
            const questions = block.type === 'tool_use' ? sanitiseAsk(block.input) : []
            if (questions.length > 0 && block.type === 'tool_use') {
              send({ t: 'ask', id: block.id, questions })
              // The shared thread gets a plain-text version, so the Telegram
              // brain knows what was asked if the answer comes in there.
              if (persist) {
                const asked = tidyPunctuation(`${finalText.trim() ? finalText.trim() + ' ' : ''}${questions.map((q) => (q.options.length ? `${q.question} (${q.options.map((o) => o.label).join(' / ')})` : q.question)).join(' ')}`)
                after(() => saveOutbound(asked))
              }
              if (mutated) send({ t: 'mutated' })
              send({ t: 'done' })
              close()
              return
            }
          }
        }

        send({ t: 'text', v: '\n\n(Reached maximum tool rounds.)' })
        if (mutated) send({ t: 'mutated' })
        send({ t: 'done' })
        close()
      } catch (err) {
        console.error('AI chat error:', err)
        // If something already saved, "try again" is the wrong advice: it
        // makes doubles. Say what is true.
        const why = describeFailure(err)
        send({ t: 'error', v: mutated ? `The ticked steps above saved, but I fell over finishing up. Don't resend it. ${why.replace(/ Try again\.$/, '')}` : why })
        close()
      }
    },
  })

  return new Response(stream, {
    headers: {
      // Newline-delimited JSON. Not text/event-stream: this is a plain fetch
      // reader, not EventSource, and NDJSON keeps the framing to one newline.
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
    },
  })
}
