import type { SupabaseClient } from '@supabase/supabase-js'
import { SETTING_INSTAGRAM_CALENDAR, SETTING_WEEK_HIDDEN_KINDS, WEEK_KINDS } from '@/lib/crm/setting-keys'
import { getGoogleAccount } from '@/lib/google'
import { SETTING_CALENDAR_ID, SETTING_CALENDAR_NAME, listGoogleCalendars, syncGoogleCalendar } from '@/lib/google-calendar'

// App settings Tui can read and change, by name.
//
// Things the CRM works out for itself (the Instagram post days on the
// calendar, the kinds of row in Your week) have no record to delete, so asking
// Tui to get rid of one used to end in "I can't". Each is a setting here
// instead. A closed list on purpose: app_settings also holds calendar links
// and bookkeeping, which are never read back or written by name.

type Db = SupabaseClient

const onOff = (v: string) => {
  const s = v.trim().toLowerCase()
  if (['on', 'true', 'yes'].includes(s)) return { value: 'on' }
  if (['off', 'false', 'no'].includes(s)) return { value: 'off' }
  return { error: 'Use "on" or "off".' }
}

type Def = { about: string; fallback: string; parse: (v: string) => { value: string } | { error: string } }

const SETTINGS: Record<string, Def> = {
  [SETTING_INSTAGRAM_CALENDAR]: {
    about: 'Show the Tuesday and Friday Instagram post days on the CRM calendar: on or off.',
    fallback: 'off',
    parse: onOff,
  },
  [SETTING_WEEK_HIDDEN_KINDS]: {
    about: `Kinds of row Your week never shows, as a comma list. Empty shows everything. Kinds: ${Object.entries(WEEK_KINDS).map(([k, v]) => `${k} (${v})`).join(', ')}.`,
    fallback: '',
    parse: (v) => {
      const kinds = [...new Set(v.split(',').map((s) => s.trim()).filter(Boolean))]
      const bad = kinds.filter((k) => !(k in WEEK_KINDS))
      return bad.length ? { error: `Not a kind of row: ${bad.join(', ')}. Kinds: ${Object.keys(WEEK_KINDS).join(', ')}.` } : { value: kinds.join(',') }
    },
  },
  retainer_invoice_day: {
    about: 'Day of the month retainers are invoiced, 1 to 28.',
    fallback: '',
    parse: (v) => {
      const n = Number(v)
      return Number.isInteger(n) && n >= 1 && n <= 28 ? { value: String(n) } : { error: 'Use a day from 1 to 28.' }
    },
  },
  retainer_invoice_reminder: {
    about: 'The retainer invoice day banner on the Money page: on or off.',
    fallback: 'on',
    parse: onOff,
  },
  admin_ips: {
    about: 'IP addresses that count as Arlo, not a client, when a portal link is opened. Comma list.',
    fallback: '',
    parse: parseAdminIps,
  },
}

export function parseAdminIps(raw: string): { value: string } | { error: string } {
  const ips = [...new Set(raw.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))]
  // Deliberately permissive: IPv6, IPv4 and CGNAT addresses all show up here
  // and a strict pattern would reject a real one. An address that never
  // matches simply never suppresses anything.
  const bad = ips.find((ip) => ip.length > 45 || /[^0-9a-fA-F:.]/.test(ip))
  return bad ? { error: `"${bad}" doesn't look like an IP address.` } : { value: ips.join(',') }
}

export const SETTING_KEYS = [...Object.keys(SETTINGS), 'google_calendar']

export async function readSettings(db: Db) {
  const { data, error } = await db.from('app_settings').select('key, value').in('key', [...Object.keys(SETTINGS), SETTING_CALENDAR_NAME])
  if (error) return { error: error.message }
  const stored = new Map((data ?? []).map((r) => [r.key as string, r.value as string]))
  return {
    settings: [
      ...Object.entries(SETTINGS).map(([key, d]) => ({ key, value: stored.get(key) ?? d.fallback, about: d.about })),
      { key: 'google_calendar', value: stored.get(SETTING_CALENDAR_NAME) ?? '', about: 'Name of the Google calendar the CRM syncs with.' },
    ],
  }
}

/** `admin` is only needed for google_calendar, which syncs straight away. */
export async function writeSetting(db: Db, admin: Db | null, key: string, value: string): Promise<{ error: string } | { key: string; value: string; note?: string }> {
  if (key === 'google_calendar') return chooseGoogleCalendar(admin, value)
  const def = Object.hasOwn(SETTINGS, key) ? SETTINGS[key] : null
  if (!def) return { error: `No setting called "${key}". Settings: ${SETTING_KEYS.join(', ')}.` }
  const parsed = def.parse(value)
  if ('error' in parsed) return parsed
  const { error } = await db.from('app_settings').upsert({ key, value: parsed.value, updated_at: new Date().toISOString() }, { onConflict: 'key' })
  return error ? { error: error.message } : { key, value: parsed.value }
}

async function chooseGoogleCalendar(admin: Db | null, wanted: string): Promise<{ error: string } | { key: string; value: string; note?: string }> {
  if (!admin) return { error: 'The server cannot reach the database right now.' }
  const account = await getGoogleAccount()
  if (!account) return { error: 'Google is not connected. Arlo connects it in Settings.' }
  let calendars
  try {
    calendars = await listGoogleCalendars(account)
  } catch (err) {
    return { error: `Could not list the calendars: ${err instanceof Error ? err.message : 'unknown error'}` }
  }
  const name = wanted.trim().toLowerCase()
  const choice = calendars.find((c) => c.id === wanted || c.name.toLowerCase() === name)
  if (!choice) return { error: `No calendar called "${wanted}". Calendars: ${calendars.map((c) => c.name).join(', ')}.` }
  const now = new Date().toISOString()
  const { error } = await admin.from('app_settings').upsert([
    { key: SETTING_CALENDAR_ID, value: choice.id, updated_at: now },
    { key: SETTING_CALENDAR_NAME, value: choice.name, updated_at: now },
  ])
  if (error) return { error: error.message }
  const r = await syncGoogleCalendar(admin)
  return { key: 'google_calendar', value: choice.name, ...(r.ok ? {} : { note: `Saved, but the first sync failed: ${r.error}` }) }
}
