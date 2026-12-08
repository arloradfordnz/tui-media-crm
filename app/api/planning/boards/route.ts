import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'
import { TEMPLATES, templateDoc, suggestTemplate, type TemplateId } from '@/lib/planning'
import { stripJobPrefix } from '@/lib/format'

// Make a job's planning board, or hand back the one it already has. One board
// per job (plan_boards_job_id_key), so pressing Plan twice opens the same board.
export async function POST(request: Request) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const { jobId, template } = await request.json().catch(() => ({}))
  if (!jobId) return Response.json({ error: 'jobId is required.' }, { status: 400 })
  const supabase = await createServerSupabaseClient()

  const [{ data: existing }, { data: job }] = await Promise.all([
    supabase.from('plan_boards').select('id').eq('job_id', jobId).maybeSingle(),
    supabase.from('jobs').select('id, name, job_type, brand, client_id, clients(brand)').eq('id', jobId).single(),
  ])
  if (existing) return Response.json({ id: existing.id, existed: true })
  if (!job) return Response.json({ error: 'That job is gone.' }, { status: 404 })

  const brand = (job.brand as string | null) ?? (job.clients as unknown as { brand: string | null } | null)?.brand ?? null
  const tpl = TEMPLATES.find((t) => t.id === template) ?? TEMPLATES.find((t) => t.id === suggestTemplate(job.job_type, brand))!
  const { data, error } = await supabase.from('plan_boards').insert({
    job_id: job.id,
    client_id: job.client_id,
    kind: tpl.kind,
    template: tpl.id as TemplateId,
    title: stripJobPrefix(job.name),
    doc: templateDoc(tpl.id),
  }).select('id').single()

  if (error) {
    // Two tabs pressing Plan at once: the second insert loses the race on the
    // unique index, and the board the first one made is the answer.
    const { data: again } = await supabase.from('plan_boards').select('id').eq('job_id', jobId).maybeSingle()
    if (again) return Response.json({ id: again.id, existed: true })
    return Response.json({ error: error.message }, { status: 500 })
  }
  await supabase.from('activities').insert({ action: 'plan_created', details: `Planning board started (${tpl.label})`, job_id: job.id, client_id: job.client_id })
  return Response.json({ id: data.id, existed: false })
}
