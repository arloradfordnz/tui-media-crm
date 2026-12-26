'use server'

import { revalidatePath } from 'next/cache'
import { createAdminClient, getAuthUser } from '@/lib/supabase-admin'
import { writeShotList } from '@/lib/shoot-pack'
import { setShootLocation, setShootOutcome } from '@/lib/crm/shoot-outcome'
import type { ShootOutcome } from '@/lib/shoot-check'
import type { PlacePick } from '@/lib/job-locations'

export async function makeShotList(eventId: string): Promise<{ ok: true; shotList: string } | { ok: false; error: string }> {
  if (!(await getAuthUser())) return { ok: false, error: 'Not signed in.' }
  const db = createAdminClient()
  if (!db) return { ok: false, error: 'Not configured.' }
  const res = await writeShotList(db, eventId)
  revalidatePath(`/dashboard/shoots/${eventId}`)
  return res
}

/** Hand edits to the shot list, saved as typed. */
export async function saveShotList(eventId: string, text: string): Promise<{ ok: boolean }> {
  if (!(await getAuthUser())) return { ok: false }
  const db = createAdminClient()
  if (!db) return { ok: false }
  const { error } = await db.from('events').update({ shot_list: text.trim() || null, shot_list_at: new Date().toISOString() }).eq('id', eventId)
  revalidatePath(`/dashboard/shoots/${eventId}`)
  return { ok: !error }
}

// The after-shoot questions on Your week. Neither refreshes the dashboard: the
// row stays put to show the answer, Undo and the next question, and is gone
// the next time the page loads.

/** Did it go ahead? null takes the answer back. */
export async function answerShoot(eventId: string, outcome: ShootOutcome | null): Promise<{ error?: string }> {
  if (!(await getAuthUser())) return { error: 'Signed out' }
  const db = createAdminClient()
  if (!db) return { error: 'Not configured.' }
  return setShootOutcome(db, eventId, outcome)
}

/** Where was it? */
export async function locateShoot(eventId: string, pick: PlacePick, sessionToken?: string): Promise<{ error?: string; warning?: string }> {
  if (!(await getAuthUser())) return { error: 'Signed out' }
  const db = createAdminClient()
  if (!db) return { error: 'Not configured.' }
  return setShootLocation(db, eventId, pick, sessionToken)
}
