'use client'

import { useActionState, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { saveGoogleCalendar, disconnectGoogleAccount } from '@/app/actions/settings'
import { Mail } from 'lucide-react'
import Field from '@/components/Field'
import CustomSelect from '@/components/CustomSelect'
import type { SyncStatus } from '@/lib/google-calendar'

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-NZ', { timeZone: 'Pacific/Auckland', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

export default function GoogleSettings({
  configured, email, tokenError, calendars, calendarId, status, flash,
}: {
  /** GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set. */
  configured: boolean
  email: string | null
  /** Google refused the stored sign-in (revoked, expired). */
  tokenError: string | null
  calendars: { id: string; name: string; primary: boolean }[] | null
  calendarId: string
  status: SyncStatus | null
  /** From the sign-in redirect: connected, or why it failed. */
  flash: { ok: boolean; message: string } | null
}) {
  const [state, action, pending] = useActionState(saveGoogleCalendar, undefined)
  const [disconnecting, startDisconnect] = useTransition()
  const [disconnectMsg, setDisconnectMsg] = useState<string | null>(null)
  const router = useRouter()

  function disconnect() {
    if (!confirm('Disconnect Google? Client emails stop sending and the calendar stops syncing until you connect again.')) return
    startDisconnect(async () => {
      const r = await disconnectGoogleAccount()
      setDisconnectMsg(r.error ?? null)
      router.replace('/dashboard/settings')
    })
  }

  return (
    <div className="card">
      <h2 className="text-sm font-semibold mb-1" style={{ color: 'var(--text-primary)' }}>
        <span className="flex items-center gap-2"><Mail className="w-4 h-4" /> Google email and calendar</span>
      </h2>
      <p className="text-xs mb-4" style={{ color: 'var(--text-tertiary)' }}>
        Client emails go out from this Gmail account and land in its Sent folder, so replies come straight back to you. Tui and the dashboard read the inbox (never marking anything read), and one Google calendar syncs both ways with the CRM calendar.
      </p>

      {flash && (
        <p className="text-sm mb-4" style={{ color: flash.ok ? 'var(--success)' : 'var(--danger)' }}>{flash.message}</p>
      )}

      {!configured ? (
        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
          Not set up on the server yet. Add <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code> to the environment (the steps are at the top of <code>lib/google.ts</code>), then come back here to connect.
        </p>
      ) : !email ? (
        <a href="/api/auth/google/start" className="btn-primary inline-flex">Connect Google</a>
      ) : (
        <div className="space-y-4">
          <div>
            <p className="label">Connected as</p>
            <p className="text-sm mt-1" style={{ color: 'var(--text-primary)' }}>{email}</p>
            {tokenError && (
              <p className="text-sm mt-2" style={{ color: 'var(--danger)' }}>
                Google stopped accepting this sign-in, so email and calendar are paused. <a href="/api/auth/google/start" className="underline">Reconnect</a>.
              </p>
            )}
          </div>

          {calendars && calendars.length > 0 && (
            <form action={action} className="space-y-4">
              <Field label="Calendar" hint="Synced both ways with the CRM calendar">
                <CustomSelect
                  name="calendarId"
                  defaultValue={calendarId}
                  placeholder="Select..."
                  options={[{ value: '', label: 'Select...' }, ...calendars.map((c) => ({ value: c.id, label: c.primary ? `${c.name} (main)` : c.name }))]}
                />
              </Field>
              <div className="flex flex-wrap items-center gap-3">
                <button type="submit" disabled={pending} className="btn-primary">{pending ? 'Syncing…' : 'Save'}</button>
                <button type="button" onClick={disconnect} disabled={disconnecting || pending} className="btn-secondary">
                  {disconnecting ? 'Disconnecting…' : 'Disconnect'}
                </button>
              </div>
            </form>
          )}
          {calendars === null && !tokenError && (
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-sm" style={{ color: 'var(--danger)' }}>Could not load your calendars from Google.</p>
              <button type="button" onClick={disconnect} disabled={disconnecting} className="btn-secondary">Disconnect</button>
            </div>
          )}
        </div>
      )}

      {state?.error && <p className="text-sm mt-3" style={{ color: 'var(--danger)' }}>{state.error}</p>}
      {state?.success && <p className="text-sm mt-3" style={{ color: 'var(--success)' }}>{state.success}</p>}
      {disconnectMsg && <p className="text-sm mt-3" style={{ color: 'var(--danger)' }}>{disconnectMsg}</p>}
      {email && calendarId && status && (
        <p className="text-xs mt-3" style={{ color: status.ok ? 'var(--text-tertiary)' : 'var(--danger)' }}>
          {status.ok
            ? `Last sync ${when(status.at)}: ${status.pulled?.added ?? 0} in, ${status.pushed?.created ?? 0} out, ${(status.pulled?.updated ?? 0) + (status.pushed?.updated ?? 0)} updated, ${(status.pulled?.removed ?? 0) + (status.pushed?.removed ?? 0)} removed.`
            : `Last sync failed: ${status.error}`}
        </p>
      )}
    </div>
  )
}
