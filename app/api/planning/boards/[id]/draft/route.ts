import Anthropic from '@anthropic-ai/sdk'
import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'
import { IDEA_FORMATS } from '@/lib/planning'

type Params = { params: Promise<{ id: string }> }

// Tui's first draft: a brief or call notes in, shot cards (or
// a month of ideas) out. It only proposes; the editor adds the cards to the
// board where Arlo can see and change them, so nothing here writes the board.

const FILM_SYSTEM = `You plan short films for Arlo Radford, a videographer in Nelson, New Zealand (weddings, testimonials, brand films).
From the brief, suggest the shots worth getting, in the order the film would run. Keep it loose: a line each, not a technical shot list.
Reply with JSON only, no prose, in exactly this shape:
{"shots":[{"title":"","location":"","notes":""}]}
Rules:
- title is one short line saying what is in the shot.
- notes only when something is worth remembering on the day; otherwise "".
- location only when the brief names a place.
- Plain New Zealand English. No em dashes. Do not invent facts about the client.`

const IDEAS_SYSTEM = `You come up with monthly social media content ideas for Tui Media, a videographer making short-form video for builders and renovators in Nelson, New Zealand.
From the brief, suggest 6 to 8 ideas for the month.
Reply with JSON only, no prose, in exactly this shape:
{"ideas":[{"title":"","format":"","hook":"","notes":""}]}
Rules:
- format is one of: ${IDEA_FORMATS.join(', ')}.
- hook is the first line or first three seconds.
- notes says what to film in one or two sentences.
- Plain New Zealand English. No em dashes. Do not invent facts about the client.`

export async function POST(request: Request, { params }: Params) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) return Response.json({ error: 'No Anthropic key set.' }, { status: 500 })
  const { id } = await params
  const { brief } = await request.json().catch(() => ({}))
  const supabase = await createServerSupabaseClient()
  const { data: board } = await supabase
    .from('plan_boards')
    .select('id, kind, title, jobs(name, job_type, notes, deliverables(title, description)), clients(name, industry, notes)')
    .eq('id', id)
    .single()
  if (!board) return Response.json({ error: 'Not found.' }, { status: 404 })

  const job = board.jobs as unknown as { name: string; job_type: string | null; notes: string | null; deliverables: { title: string; description: string | null }[] } | null
  const client = board.clients as unknown as { name: string; industry: string | null; notes: string | null } | null
  const context = [
    `Board: ${board.title}`,
    client && `Client: ${client.name}${client.industry ? ` (${client.industry})` : ''}`,
    client?.notes && `Client notes:\n${client.notes.slice(0, 2000)}`,
    job && `Job: ${job.name}${job.job_type ? ` (${job.job_type})` : ''}`,
    job?.notes && `Job notes:\n${job.notes.slice(0, 2500)}`,
    job?.deliverables?.length && `Deliverables:\n${job.deliverables.map((d) => `- ${d.title}${d.description ? `: ${d.description}` : ''}`).join('\n')}`,
    typeof brief === 'string' && brief.trim() && `Brief from Arlo:\n${brief.trim().slice(0, 6000)}`,
  ].filter(Boolean).join('\n\n')

  try {
    const anthropic = new Anthropic({ apiKey })
    const res = await anthropic.messages.create({
      model: 'claude-sonnet-5-5',
      output_config: { effort: 'low' },
      max_tokens: 6000,
      system: board.kind === 'ideas' ? IDEAS_SYSTEM : FILM_SYSTEM,
      messages: [{ role: 'user', content: `${context}\n\nWrite the draft.` }],
    })
    const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
    const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)
    const parsed = JSON.parse(json)
    return Response.json(parsed)
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : 'Tui could not write a draft.' }, { status: 500 })
  }
}
