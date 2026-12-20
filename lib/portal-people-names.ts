import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * The names of everyone in one client's portal: the main contact first, then
 * the other people added on the client record (client_users without
 * is_primary; app/actions/portal-people.ts).
 *
 * Used to say who did something in the portal. The emailed portal link is
 * the same for everyone, so someone opening it without signing in is asked
 * which of these people they are, and the server only accepts a name from
 * this list.
 */
export async function portalPeopleNames(
  admin: SupabaseClient,
  client: { id: string; contact_person: string | null },
): Promise<string[]> {
  const { data } = await admin
    .from('client_users')
    .select('name, is_primary')
    .eq('client_id', client.id)
  const rows = (data ?? []) as { name: string | null; is_primary: boolean }[]
  const main = client.contact_person?.trim() || rows.find((r) => r.is_primary)?.name?.trim() || ''
  const others = rows.filter((r) => !r.is_primary).map((r) => r.name?.trim() ?? '')
  const out: string[] = []
  for (const n of [main, ...others]) {
    if (n && !out.some((o) => o.toLowerCase() === n.toLowerCase())) out.push(n)
  }
  return out
}
