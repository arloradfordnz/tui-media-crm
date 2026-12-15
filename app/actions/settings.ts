'use server'

import { revalidatePath } from 'next/cache'
import { createServerSupabaseClient } from '@/lib/supabase'
import { createAdminClient, getAuthUser } from '@/lib/supabase-admin'
import { checkPassword } from '@/lib/password-strength'
import { breachCount } from '@/lib/pwned'
import { disconnectGoogle, getGoogleAccount } from '@/lib/google'
import { SETTING_CALENDAR_ID, SETTING_CALENDAR_NAME, listGoogleCalendars, syncGoogleCalendar } from '@/lib/google-calendar'

export async function changePassword(prevState: { error?: string; success?: boolean } | undefined, formData: FormData) {
  const currentPassword = formData.get('currentPassword') as string
  const newPassword = formData.get('newPassword') as string
  const confirmPassword = formData.get('confirmPassword') as string

  if (!currentPassword || !newPassword) return { error: 'All fields are required.' }
  if (newPassword !== confirmPassword) return { error: 'New passwords do not match.' }

  const supabase = await createServerSupabaseClient()

  // Re-authenticate to verify current password. Only the address is read
  // here, so the request-cached identity is the right one to use — the
  // signInWithPassword below is what actually proves the old password.
  const user = await getAuthUser()
  if (!user?.email) return { error: 'Not authenticated.' }

  const strength = checkPassword(newPassword, [user.email])
  if (!strength.ok) return { error: strength.problem ?? 'Choose a stronger password.' }
  if (newPassword === currentPassword) return { error: 'Choose a password you haven’t used before.' }
  if (await breachCount(newPassword)) {
    return { error: 'That password has appeared in a data breach, so anyone can guess it. Choose a different one.' }
  }

  const { error: signInError } = await supabase.auth.signInWithPassword({ email: user.email, password: currentPassword })
  if (signInError) return { error: 'Current password is incorrect.' }

  const { error } = await supabase.auth.updateUser({ password: newPassword })
  if (error) return { error: error.message }

  return { success: true }
}

export async function saveAppSetting(key: string, value: string) {
  const supabase = await createServerSupabaseClient()
  if (!(await getAuthUser())) return { error: 'Not authenticated.' }

  const { error } = await supabase
    .from('app_settings')
    .upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: 'key' })

  if (error) return { error: error.message }
  revalidatePath('/dashboard/settings')
  return { success: true }
}

export async function getAppSetting(key: string): Promise<string | null> {
  const supabase = await createServerSupabaseClient()
  const { data } = await supabase.from('app_settings').select('value').eq('key', key).maybeSingle()
  return data?.value ?? null
}

export async function saveRetainerInvoiceDay(prevState: { error?: string; success?: boolean } | undefined, formData: FormData) {
  const dayRaw = formData.get('retainerInvoiceDay') as string
  const day = parseInt(dayRaw, 10)
  if (!day || day < 1 || day > 28) return { error: 'Please enter a day between 1 and 28.' }
  const off = await saveAppSetting('retainer_invoice_reminder', formData.get('reminderOff') ? 'off' : 'on')
  if ('error' in off && off.error) return off
  return saveAppSetting('retainer_invoice_day', String(day))
}

// ── Portal self-view ─────────────────────────────────────────────────────────
// Which IPs count as "Arlo, not a client" when someone opens a portal link.
// See lib/admin-ip.ts — this is the allow-list it reads, and it lives in the
// database rather than only in ADMIN_IPS so it can be changed without a deploy.
export async function saveAdminIps(prevState: { error?: string; success?: boolean } | undefined, formData: FormData) {
  const raw = (formData.get('adminIps') as string) || ''
  const ips = [...new Set(
    raw.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)
  )]
  // Deliberately permissive: IPv6, IPv4 and CGNAT addresses all show up here
  // and a strict pattern would reject a real one. An address that never
  // matches simply never suppresses anything.
  const bad = ips.find((ip) => ip.length > 45 || /[^0-9a-fA-F:.]/.test(ip))
  if (bad) return { error: `"${bad}" doesn't look like an IP address.` }
  return saveAppSetting('admin_ips', ips.join(','))
}

// ── Google ───────────────────────────────────────────────────────────────────
// Connecting happens through /api/auth/google/start (Google's own sign-in).
// These are the two things the Settings card does once connected.

/** Choose which Google calendar the CRM syncs with, then sync straight away so
 *  "did that work?" is answered by a number rather than a wait. */
export async function saveGoogleCalendar(prevState: { error?: string; success?: string } | undefined, formData: FormData) {
  if (!(await getAuthUser())) return { error: 'Not authenticated.' }
  const admin = createAdminClient()
  if (!admin) return { error: 'The server cannot reach the database right now.' }
  const account = await getGoogleAccount()
  if (!account) return { error: 'Google is not connected. Connect it first.' }

  const calendarId = ((formData.get('calendarId') as string) || '').trim()
  let calendars
  try {
    calendars = await listGoogleCalendars(account)
  } catch (err) {
    return { error: `Could not list your calendars: ${err instanceof Error ? err.message : 'unknown error'}` }
  }
  const choice = calendars.find((c) => c.id === calendarId)
  if (!choice) return { error: 'Choose a calendar.' }

  const now = new Date().toISOString()
  await admin.from('app_settings').upsert([
    { key: SETTING_CALENDAR_ID, value: choice.id, updated_at: now },
    { key: SETTING_CALENDAR_NAME, value: choice.name, updated_at: now },
  ])
  const r = await syncGoogleCalendar(admin)
  revalidatePath('/dashboard/settings')
  revalidatePath('/dashboard/calendar')
  revalidatePath('/dashboard')
  if (!r.ok) return { error: `Saved, but the first sync failed: ${r.error}` }
  const more = r.pushed?.remaining ? ` ${r.pushed.remaining} more will follow over the next few minutes.` : ''
  return { success: `Syncing with "${choice.name}". ${r.pulled?.added ?? 0} events came in, ${r.pushed?.created ?? 0} went out.${more}` }
}

/** Take the CRM's events back off Google Calendar, remove Google's events from
 *  the CRM, and forget the account. Email stops until Google is connected again. */
export async function disconnectGoogleAccount(): Promise<{ error?: string; success?: string }> {
  if (!(await getAuthUser())) return { error: 'Not authenticated.' }
  const admin = createAdminClient()
  if (!admin) return { error: 'The server cannot reach the database right now.' }
  await syncGoogleCalendar(admin, { removeAll: true })
  await disconnectGoogle()
  await Promise.all([
    admin.from('app_settings').delete().in('key', [SETTING_CALENDAR_ID, SETTING_CALENDAR_NAME]),
    admin.from('google_calendar_push').delete().neq('event_id', '00000000-0000-0000-0000-000000000000'),
  ])
  // With the account gone the pull side has nothing to read, so one more run
  // clears the mirrored events off the CRM calendar.
  await syncGoogleCalendar(admin)
  revalidatePath('/dashboard/settings')
  revalidatePath('/dashboard/calendar')
  revalidatePath('/dashboard')
  return { success: 'Disconnected.' }
}
