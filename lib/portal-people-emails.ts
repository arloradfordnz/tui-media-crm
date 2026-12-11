import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * The email addresses of everyone in a client's portal besides the main
 * contact (the client_users rows without is_primary; app/actions/portal-people.ts),
 * keyed by client id. Addresses live on the auth user, not in client_users,
 * so each is one auth lookup; there are only ever a handful.
 *
 * Never throws: a failed lookup means those people miss one email, which must
 * not stop the main contact getting it.
 */
export async function portalPeopleEmails(admin: SupabaseClient, clientIds?: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  try {
    let q = admin.from('client_users').select('user_id, client_id').eq('is_primary', false)
    if (clientIds) {
      if (clientIds.length === 0) return out
      q = q.in('client_id', clientIds)
    }
    const { data: rows } = await q
    const users = await Promise.all((rows ?? []).map((r) => admin.auth.admin.getUserById(r.user_id as string).catch(() => null)))
    ;(rows ?? []).forEach((r, i) => {
      const email = users[i]?.data?.user?.email?.trim().toLowerCase()
      if (!email) return
      const list = out.get(r.client_id as string) ?? []
      list.push(email)
      out.set(r.client_id as string, list)
    })
  } catch (err) {
    console.error('[portal people emails]', err)
  }
  return out
}
