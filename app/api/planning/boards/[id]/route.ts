import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'
import { deleteObject } from '@/lib/r2'
import { normaliseDoc } from '@/lib/planning'

type Params = { params: Promise<{ id: string }> }

// Autosave. The editor sends the whole document with the version it started
// from; the write only lands if nobody saved in between (a second tab, the
// phone). Otherwise it is a 409 and the editor offers a reload rather than
// quietly overwriting the newer board.
export async function PUT(request: Request, { params }: Params) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const { id } = await params
  const body = await request.json().catch(() => null)
  if (!body || typeof body.version !== 'number') return Response.json({ error: 'version is required.' }, { status: 400 })

  const update: Record<string, unknown> = { version: body.version + 1, updated_at: new Date().toISOString() }
  if (body.doc !== undefined) {
    const doc = normaliseDoc(body.doc)
    // A board is cards and text; images live in R2. Anything this size is a bug.
    if (JSON.stringify(doc).length > 4_000_000) return Response.json({ error: 'This board is too big to save.' }, { status: 413 })
    update.doc = doc
  }
  if (typeof body.title === 'string') update.title = body.title.slice(0, 200)

  const supabase = await createServerSupabaseClient()
  const { data, error } = await supabase.from('plan_boards').update(update).eq('id', id).eq('version', body.version).select('version').maybeSingle()
  if (error) return Response.json({ error: error.message }, { status: 500 })
  if (!data) return Response.json({ error: 'This board was changed somewhere else.' }, { status: 409 })
  return Response.json({ version: data.version })
}

export async function DELETE(_request: Request, { params }: Params) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const { id } = await params
  const supabase = await createServerSupabaseClient()
  const [{ data: board }, { data: assets }] = await Promise.all([
    supabase.from('plan_boards').select('id, job_id, client_id, title').eq('id', id).single(),
    supabase.from('plan_assets').select('file_name').eq('board_id', id),
  ])
  if (!board) return Response.json({ error: 'Not found.' }, { status: 404 })
  await Promise.all((assets ?? []).map((a) => deleteObject(a.file_name).catch(() => {})))
  const { error } = await supabase.from('plan_boards').delete().eq('id', id)
  if (error) return Response.json({ error: error.message }, { status: 500 })
  await supabase.from('activities').insert({ action: 'plan_deleted', details: `Planning board "${board.title}" deleted`, job_id: board.job_id, client_id: board.client_id })
  return Response.json({ ok: true })
}
