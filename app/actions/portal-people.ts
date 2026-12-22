'use server'

import { revalidatePath } from 'next/cache'
import { createAdminClient, getAuthUser } from '@/lib/supabase-admin'
// The work itself is in lib/crm/portal-people.ts, which Tui calls too.
import { addPerson, resendInvite, removePerson, type PeopleResult, type PortalPerson } from '@/lib/crm/portal-people'

/**
 * People in a client's portal besides the main contact.
 *
 * The main contact's login is made by "Send portal login" (lib/send-to-client.ts)
 * and is the client_users row with is_primary. Anyone else, the marketing
 * manager, a co-owner, is added here: a login of their own that sees the same
 * client's portal, can watch and download, and can ask for revisions. Their
 * requests carry their name (app/actions/portal.ts).
 *
 * Admin only. getAuthUser() is null for client accounts as well as for
 * signed-out callers, so no client can add people to their own portal.
 */

export type { PortalPerson, PeopleResult }

type Admin = NonNullable<ReturnType<typeof createAdminClient>>

async function asArlo(clientId: string, run: (admin: Admin) => Promise<PeopleResult>): Promise<PeopleResult> {
  const admin = createAdminClient()
  if (!admin) return { ok: false, error: 'Supabase is not configured.' }
  if (!(await getAuthUser())) return { ok: false, error: 'Not signed in.' }
  const res = await run(admin)
  revalidatePath(`/dashboard/clients/${clientId}`)
  return res
}

export async function addPortalPerson(clientId: string, name: string, email: string): Promise<PeopleResult> {
  return asArlo(clientId, (admin) => addPerson(admin, clientId, name, email))
}

export async function resendPortalPersonInvite(clientId: string, userId: string): Promise<PeopleResult> {
  return asArlo(clientId, (admin) => resendInvite(admin, clientId, userId))
}

/** Delete the person's login. Their past revision requests keep their name. */
export async function removePortalPerson(clientId: string, userId: string): Promise<PeopleResult> {
  return asArlo(clientId, (admin) => removePerson(admin, clientId, userId))
}
