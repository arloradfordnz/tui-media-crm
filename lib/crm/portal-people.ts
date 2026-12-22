import type { SupabaseClient } from '@supabase/supabase-js'
import { emailPortalPasswordLink } from '@/lib/portal-setup-link'

// People in a client's portal besides the main contact: the one implementation
// behind the client page (app/actions/portal-people.ts, which explains the
// feature) and Tui's tools.
//
// Every function takes the SERVICE-ROLE client, because logins live in
// Supabase Auth. The caller must already have checked that this is Arlo.

type Admin = SupabaseClient

export type PortalPerson = { userId: string; name: string; email: string; lastSignInAt: string | null }
export type PeopleResult = { ok: true; email?: string } | { ok: false; error: string }

export async function listPeople(admin: Admin, clientId: string): Promise<PortalPerson[]> {
  const { data: rows } = await admin.from('client_users').select('user_id, name, created_at').eq('client_id', clientId).eq('is_primary', false).order('created_at')
  const users = await Promise.all((rows ?? []).map((r) => admin.auth.admin.getUserById(r.user_id as string)))
  return (rows ?? []).map((r, i) => ({
    userId: r.user_id as string,
    name: (r.name as string | null) ?? '',
    email: users[i].data?.user?.email ?? '',
    lastSignInAt: users[i].data?.user?.last_sign_in_at ?? null,
  }))
}

export async function addPerson(admin: Admin, clientId: string, name: string, email: string): Promise<PeopleResult> {
  name = name.trim()
  email = email.trim().toLowerCase()
  if (!name) return { ok: false, error: 'Enter their name.' }
  if (!email || !email.includes('@')) return { ok: false, error: 'Enter an email address.' }

  const { data: client } = await admin.from('clients').select('id, name').eq('id', clientId).maybeSingle()
  if (!client) return { ok: false, error: 'Client not found.' }

  // Never take over an existing login, whoever it belongs to: an admin, this
  // client's main contact, or someone in another client's portal.
  const { data: list } = await admin.auth.admin.listUsers({ perPage: 1000 })
  if (list?.users.some((u) => u.email?.toLowerCase() === email)) {
    return { ok: false, error: 'That email already has a login.' }
  }

  const { data: created, error } = await admin.auth.admin.createUser({
    email,
    // Arlo is vouching for the address; the password link is the proof.
    email_confirm: true,
    app_metadata: { role: 'client', client_id: clientId },
    user_metadata: { name },
  })
  if (error || !created?.user) return { ok: false, error: error?.message ?? 'Could not create the login.' }

  const { error: linkError } = await admin
    .from('client_users')
    .insert({ user_id: created.user.id, client_id: clientId, name, is_primary: false })
  if (linkError) {
    // A login with no client_users row reaches nothing; roll it back.
    await admin.auth.admin.deleteUser(created.user.id)
    return { ok: false, error: linkError.message }
  }

  const sent = await emailPortalPasswordLink(admin, {
    email, name, clientId, kind: 'setup', audience: 'person', clientName: client.name as string,
  })
  if (!sent.ok) return { ok: false, error: `Added, but the invite email failed: ${sent.error}` }
  return { ok: true, email }
}

/** The row, if userId really is an extra person on this client. */
async function findPerson(admin: Admin, clientId: string, userId: string) {
  const { data } = await admin
    .from('client_users')
    .select('user_id, name, clients(name)')
    .eq('user_id', userId)
    .eq('client_id', clientId)
    .eq('is_primary', false)
    .maybeSingle()
  return data
}

export async function resendInvite(admin: Admin, clientId: string, userId: string): Promise<PeopleResult> {
  const person = await findPerson(admin, clientId, userId)
  if (!person) return { ok: false, error: 'That person is not in this portal.' }
  const { data } = await admin.auth.admin.getUserById(userId)
  const email = data?.user?.email
  if (!email) return { ok: false, error: 'That login has no email address.' }

  const client = person.clients as unknown as { name: string } | null
  const sent = await emailPortalPasswordLink(admin, {
    email, name: (person.name as string | null) ?? '', clientId, kind: 'setup', audience: 'person', clientName: client?.name ?? '',
  })
  if (!sent.ok) return sent
  return { ok: true, email }
}

/** Delete the person's login. Their past revision requests keep their name. */
export async function removePerson(admin: Admin, clientId: string, userId: string): Promise<PeopleResult> {
  // The id comes from outside: it must be an extra person on this client,
  // never the main contact, an admin, or anyone else's login.
  if (!(await findPerson(admin, clientId, userId))) return { ok: false, error: 'That person is not in this portal.' }
  const { error } = await admin.auth.admin.deleteUser(userId)
  return error ? { ok: false, error: error.message } : { ok: true }
}
