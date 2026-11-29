import { createServerSupabaseClient, getVerifiedUser } from '@/lib/supabase'
import SettingsForm from './SettingsForm'
import RetainerInvoiceSettings from './RetainerInvoiceSettings'
import PortalNotificationSettings from './PortalNotificationSettings'
import IcloudCalendarSettings from './IcloudCalendarSettings'
import IcloudPushSettings from './IcloudPushSettings'
import MemorySettings from './MemorySettings'
import MarketerSettings, { type MarketerRow } from './MarketerSettings'
import { listMemories } from '@/lib/ai-memory'
import { createAdminClient } from '@/lib/supabase-admin'
import { getCaldavConfig, STATUS_KEY } from '@/lib/icloud-push'
import { APP_VERSION } from '@/lib/version'
import { getAppSetting } from '@/app/actions/settings'
import { getAdminIps, getRequestIp } from '@/lib/admin-ip'

export default async function SettingsPage() {
  const supabase = await createServerSupabaseClient()

  // One wave for everything on the page. The iCloud config, the push status
  // and the marketer list used to be two more rounds awaited after this one,
  // though none of them depends on anything here. The identity joins it too:
  // the dashboard layout has already resolved it for this request.
  const admin = createAdminClient()
  const [user, retainerInvoiceDay, adminIps, requestIp, icloudUrl, memories, caldav, pushStatus, authListRes] = await Promise.all([
    getVerifiedUser(),
    getAppSetting('retainer_invoice_day'),
    getAdminIps(),
    getRequestIp(),
    getAppSetting('icloud_calendar_url'),
    listMemories(supabase).catch(() => null),
    // The password never leaves the server: the card is told only whether one
    // is saved. Status is what the last push did, so a failure is visible.
    admin ? getCaldavConfig(admin) : null,
    admin ? admin.from('kv_cache').select('value').eq('key', STATUS_KEY).maybeSingle() : null,
    admin ? admin.auth.admin.listUsers({ perPage: 1000 }) : null,
  ])
  const authList = authListRes?.data ?? null

  const marketers: MarketerRow[] = (authList?.users ?? [])
    .filter((u) => u.app_metadata?.role === 'marketer')
    .map((u) => ({
      id: u.id,
      email: u.email ?? '',
      name: (u.user_metadata?.name as string | undefined) ?? '',
      lastSignInAt: u.last_sign_in_at ?? null,
    }))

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

      {/* Marketing login */}
      <MarketerSettings marketers={marketers} />

      {/* Change Password */}
      <SettingsForm email={user?.email} />

      {/* Retainer Invoice Day */}
      <RetainerInvoiceSettings currentDay={retainerInvoiceDay ? parseInt(retainerInvoiceDay, 10) : 1} />

      {/* iPhone calendar */}
      <IcloudCalendarSettings currentUrl={icloudUrl ?? ''} />
      <IcloudPushSettings
        appleId={caldav?.user ?? ''}
        connected={!!caldav?.user && !!caldav?.password}
        calendars={caldav?.calendars ?? []}
        calendarUrl={caldav?.calendarUrl ?? ''}
        status={(pushStatus?.data?.value as { at: string; ok: boolean; error?: string; created?: number; updated?: number; removed?: number; remaining?: number } | undefined) ?? null}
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
