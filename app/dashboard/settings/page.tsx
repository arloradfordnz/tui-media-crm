import { createServerSupabaseClient, getVerifiedUser } from '@/lib/supabase'
import SettingsForm from './SettingsForm'
import RetainerInvoiceSettings from './RetainerInvoiceSettings'
import PortalNotificationSettings from './PortalNotificationSettings'
import GoogleSettings from './GoogleSettings'
import MemorySettings from './MemorySettings'
import { listMemories } from '@/lib/ai-memory'
import { createAdminClient } from '@/lib/supabase-admin'
import { getGoogleAccount, getGoogleStatus, googleConfigured } from '@/lib/google'
import { getCalendarChoice, listGoogleCalendars, STATUS_KEY, type SyncStatus } from '@/lib/google-calendar'
import { APP_VERSION } from '@/lib/version'
import { getAppSetting } from '@/app/actions/settings'
import { getAdminIps, getRequestIp } from '@/lib/admin-ip'

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ google?: string; google_error?: string }> }) {
  const supabase = await createServerSupabaseClient()

  // One wave for everything on the page. The identity joins it too: the
  // dashboard layout has already resolved it for this request. The calendar
  // list needs a live Google call, so it rides in the same wave off the
  // (cached) account rather than after it.
  const admin = createAdminClient()
  const [user, retainerInvoiceDay, reminderSetting, adminIps, requestIp, memories, google, calendars, calendarChoice, syncStatus, params] = await Promise.all([
    getVerifiedUser(),
    getAppSetting('retainer_invoice_day'),
    getAppSetting('retainer_invoice_reminder'),
    getAdminIps(),
    getRequestIp(),
    listMemories(supabase).catch(() => null),
    getGoogleStatus(),
    getGoogleAccount().then((a) => (a ? listGoogleCalendars(a).catch(() => null) : null)),
    admin ? getCalendarChoice(admin) : null,
    admin ? admin.from('kv_cache').select('value').eq('key', STATUS_KEY).maybeSingle() : null,
    searchParams,
  ])
  const flash = params.google === 'connected'
    ? { ok: true, message: 'Google connected. Choose the calendar to sync below.' }
    : params.google_error ? { ok: false, message: params.google_error } : null

  return (
    <div className="space-y-6">
      <div className="page-header">
        <div className="page-header-left">
          <h1 className="page-title">Settings</h1>
        </div>
      </div>

      {/* Profile */}
      <div className="card">
        <h2 className="text-sm font-semibold mb-4" style={{ color: 'var(--text-primary)' }}>Profile</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <p className="label">Name</p>
            <p className="text-sm mt-1" style={{ color: 'var(--text-primary)' }}>{user?.user_metadata?.name || '—'}</p>
          </div>
          <div>
            <p className="label">Email</p>
            <p className="text-sm mt-1" style={{ color: 'var(--text-primary)' }}>{user?.email || '—'}</p>
          </div>
        </div>
      </div>

      {/* Tui's long-term memory */}
      <MemorySettings memories={memories} />

      {/* Change Password */}
      <SettingsForm email={user?.email} />

      {/* Retainer Invoice Day */}
      <RetainerInvoiceSettings reminderOff={reminderSetting === 'off'} currentDay={retainerInvoiceDay ? parseInt(retainerInvoiceDay, 10) : 1} />

      {/* Gmail and Google Calendar */}
      <GoogleSettings
        configured={googleConfigured()}
        email={google?.email ?? null}
        tokenError={google?.error ?? null}
        calendars={calendars}
        calendarId={calendarChoice?.id ?? ''}
        status={(syncStatus?.data?.value as SyncStatus | undefined) ?? null}
        flash={flash}
      />

      {/* Portal self-view */}
      <PortalNotificationSettings currentIps={adminIps} requestIp={requestIp} />

      {/* App Info */}
      <div className="card">
        <h2 className="text-sm font-semibold mb-4" style={{ color: 'var(--text-primary)' }}>App Info</h2>
        <div className="space-y-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
          <p>
            Tui Media Operating System{' '}
            <span style={{ color: 'var(--text-primary)', fontVariantNumeric: 'tabular-nums' }}>
              v{APP_VERSION}
            </span>
          </p>
          <p>Next.js + Supabase + Tailwind CSS</p>
        </div>
      </div>
    </div>
  )
}
