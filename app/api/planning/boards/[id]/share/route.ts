import { createServerSupabaseClient } from '@/lib/supabase'
import { getAuthUser, unauthorizedResponse } from '@/lib/supabase-admin'
import { sendPlanSharedEmail } from '@/lib/email'

type Params = { params: Promise<{ id: string }> }

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://dashboard.tuimedia.nz'

// Put the board on the client's portal (or take it off). Sharing again after
// the client asked for changes clears their answer, so the portal asks them to
// look again rather than still saying "Changes requested".
export async function POST(request: Request, { params }: Params) {
  if (!(await getAuthUser())) return unauthorizedResponse()
  const { id } = await params
  const { shared, email } = await request.json().catch(() => ({}))
  const supabase = await createServerSupabaseClient()
  const { data: board } = await supabase
    .from('plan_boards')
    .select('id, title, kind, job_id, client_id, approval, jobs(brand), clients(name, email, portal_token, brand)')
    .eq('id', id)
    .single()
  if (!board) return Response.json({ error: 'Not found.' }, { status: 404 })

  const sharedAt = shared ? new Date().toISOString() : null
  const update: Record<string, unknown> = { shared_at: sharedAt }
  if (shared && board.approval === 'changes') update.approval = null
  const { error } = await supabase.from('plan_boards').update(update).eq('id', id)
  if (error) return Response.json({ error: error.message }, { status: 500 })

  const client = board.clients as unknown as { name: string; email: string | null; portal_token: string | null; brand: string | null } | null
  let emailed = false
  if (shared && email && client?.email && client.portal_token) {
    const brand = (board.jobs as unknown as { brand: string | null } | null)?.brand ?? client.brand
    try {
      await sendPlanSharedEmail(client.email, client.name, board.title, board.kind as 'film' | 'ideas', `${APP_URL}/portal/client/${client.portal_token}`, board.client_id ?? undefined, board.job_id, brand)
      emailed = true
    } catch (e) {
      console.error('[planning/share email]', e)
    }
  }
  await supabase.from('activities').insert({
    action: shared ? 'plan_shared' : 'plan_unshared',
    details: shared ? `Planning board "${board.title}" put on the client portal${emailed ? ' and emailed' : ''}` : `Planning board "${board.title}" taken off the client portal`,
    job_id: board.job_id,
    client_id: board.client_id,
  })
  return Response.json({ sharedAt, approval: update.approval === null ? null : board.approval, emailed, hasEmail: !!client?.email })
}
