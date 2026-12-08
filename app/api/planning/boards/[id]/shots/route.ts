import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'

type Params = { params: Promise<{ id: string }> }

// Ticking a shot off on set. Kept apart from the board document so the
// laptop's autosave can never undo a tick made on the phone.
export async function POST(request: Request, { params }: Params) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const { id } = await params
  const { shotId, done } = await request.json().catch(() => ({}))
  if (!shotId || typeof shotId !== 'string') return Response.json({ error: 'shotId is required.' }, { status: 400 })
  const supabase = await createServerSupabaseClient()
  const { data: board } = await supabase.from('plan_boards').select('shot_done').eq('id', id).single()
  if (!board) return Response.json({ error: 'Not found.' }, { status: 404 })
  const next = { ...(board.shot_done as Record<string, string>) }
  if (done) next[shotId] = new Date().toISOString()
  else delete next[shotId]
  const { error } = await supabase.from('plan_boards').update({ shot_done: next }).eq('id', id)
  if (error) return Response.json({ error: error.message }, { status: 500 })
  return Response.json({ shotDone: next })
}
