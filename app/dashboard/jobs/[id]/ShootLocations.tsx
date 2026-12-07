'use client'

import { useState, useTransition } from 'react'
import { MapPin, Plus, Trash2, RefreshCw, Car } from 'lucide-react'
import LocationInput from '@/components/LocationInput'
import DatePicker from '@/components/DatePicker'
import { useToast } from '@/components/Toast'
import {
  addJobLocation, changeJobLocation, recalcJobLocation, removeJobLocation, setJobLocationDate,
  type JobLocation,
} from '@/app/actions/job-locations'

/**
 * Where this job is shot, and how far each site is from home and back.
 * Saves as it goes (no Save button): each pick, date and removal is its own
 * write, so it sits outside the job form on purpose.
 *
 * A retainer month usually has two shoots at different sites, hence a list
 * with "Add location" rather than one field.
 */
export default function ShootLocations({ jobId, initial }: { jobId: string; initial: JobLocation[] }) {
  const [rows, setRows] = useState<JobLocation[]>(initial)
  const [adding, setAdding] = useState(initial.length === 0)
  const [busy, setBusy] = useState<string | null>(null)
  const [, start] = useTransition()
  const toast = useToast()

  const totalKm = rows.reduce((s, r) => s + (r.returnKm ?? 0), 0)
  const missing = rows.filter((r) => r.returnKm === null).length

  function report(res: { ok: true; warning?: string } | { ok: false; error: string }) {
    if (!res.ok) toast({ tone: 'error', title: 'Location not saved', detail: res.error })
    else if (res.warning) toast({ tone: 'info', title: 'Location saved', detail: res.warning })
  }

  return (
    <div className="card space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <MapPin className="w-4 h-4" style={{ color: 'var(--accent)' }} />
          <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Shoot locations</h3>
        </div>
        {rows.length > 1 && totalKm > 0 && (
          <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            {totalKm.toFixed(1)} km total{missing ? ` (${missing} not worked out)` : ''}
          </span>
        )}
      </div>

      {rows.map((r) => (
        <div key={r.id} className="job-location-row">
          <div className="job-location-address" title={r.address}>
            <LocationInput
              defaultValue={r.address}
              commitOnBlur
              disabled={busy === r.id}
              onPick={(pick, token) => {
                setBusy(r.id)
                start(async () => {
                  const res = await changeJobLocation(r.id, pick, token)
                  if (res.ok) setRows((all) => all.map((x) => (x.id === r.id ? res.location : x)))
                  report(res)
                  setBusy(null)
                })
              }}
            />
          </div>
          <div className="job-location-date">
            <DatePicker
              value={r.shootDate ?? ''}
              placeholder="Shoot day"
              className="field-input"
              onChange={(v) => {
                setRows((all) => all.map((x) => (x.id === r.id ? { ...x, shootDate: v || null } : x)))
                start(async () => { await setJobLocationDate(r.id, v || null) })
              }}
            />
          </div>
          <div className="job-location-km">
            {busy === r.id ? (
              <span style={{ color: 'var(--text-tertiary)' }}>Working out…</span>
            ) : r.returnKm !== null ? (
              <span title={r.driveMinutes ? `About ${r.driveMinutes} min driving, there and back` : undefined}>
                <Car className="w-3.5 h-3.5 inline -mt-0.5 mr-1" style={{ color: 'var(--text-tertiary)' }} />
                {r.returnKm.toFixed(1)} km return
              </span>
            ) : (
              <button
                type="button"
                className="btn-secondary btn-xs"
                onClick={() => {
                  setBusy(r.id)
                  start(async () => {
                    const res = await recalcJobLocation(r.id)
                    if (res.ok) setRows((all) => all.map((x) => (x.id === r.id ? res.location : x)))
                    report(res)
                    setBusy(null)
                  })
                }}
              >
                <RefreshCw className="w-3 h-3" /> Work out km
              </button>
            )}
          </div>
          <button
            type="button"
            className="btn-icon"
            aria-label="Remove location"
            onClick={() => {
              setRows((all) => all.filter((x) => x.id !== r.id))
              start(async () => { await removeJobLocation(r.id) })
            }}
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      ))}

      {adding ? (
        <div style={{ opacity: busy === 'new' ? 0.6 : 1 }}>
          <LocationInput
            autoFocus={rows.length > 0}
            disabled={busy === 'new'}
            onPick={(pick, token) => {
              setBusy('new')
              start(async () => {
                const res = await addJobLocation(jobId, pick, token)
                if (res.ok) {
                  setRows((all) => [...all, res.location])
                  setAdding(false)
                }
                report(res)
                setBusy(null)
              })
            }}
          />
          {busy === 'new' && <p className="text-xs mt-1" style={{ color: 'var(--text-tertiary)' }}>Saving and working out the distance…</p>}
        </div>
      ) : (
        <button type="button" className="btn-secondary btn-sm" onClick={() => setAdding(true)}>
          <Plus className="w-3.5 h-3.5" /> Add location
        </button>
      )}

      <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
        Distances are by road from home and back, for the mileage log.{' '}
        <a href="/api/mileage" style={{ color: 'var(--accent)' }}>Download this tax year&apos;s mileage (CSV)</a>
      </p>
    </div>
  )
}
