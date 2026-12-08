import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'

type Params = { params: Promise<{ id: string }> }

// Arlo's reply under a client's comment. It shows in the portal beside theirs.
export async function POST(request: Request, { params }: Params) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const { id } = await params
  const { body, itemId } = await request.json().catch(() => ({}))
  const text = typeof body === 'string' ? body.trim().slice(0, 4000) : ''
  if (!text) return Response.json({ error: 'Write something first.' }, { status: 400 })
  const supabase = await createServerSupabaseClient()
  const { data, error } = await supabase
    .from('plan_comments')
    .insert({ board_id: id, item_id: typeof itemId === 'string' ? itemId : null, author: 'arlo', body: text })
    .select('id, item_id, author, body, created_at')
    .single()
  if (error) return Response.json({ error: error.message }, { status: 500 })
  return Response.json({ comment: { id: data.id, itemId: data.item_id, author: data.author, body: data.body, createdAt: data.created_at } })
}
