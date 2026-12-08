'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Plus, X } from 'lucide-react'
import CustomSelect from '@/components/CustomSelect'
import { TEMPLATES, suggestTemplate, type TemplateId } from '@/lib/planning'
import { useToast } from '@/components/Toast'

type JobOption = { id: string; label: string; jobType: string | null; brand: string | null }

// Start a board: pick the job, then the template (suggested from the job).
export default function NewBoard({ jobs }: { jobs: JobOption[] }) {
  const router = useRouter()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [jobId, setJobId] = useState('')
  const [template, setTemplate] = useState<TemplateId | ''>('')
  const [busy, setBusy] = useState(false)
  const job = jobs.find((j) => j.id === jobId)
  const chosen = template || (job ? suggestTemplate(job.jobType, job.brand) : '')

  async function create() {
    if (!jobId) return
    setBusy(true)
    const res = await fetch('/api/planning/boards', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jobId, template: chosen }) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setBusy(false); toast({ tone: 'error', title: json.error || "Couldn't start the board" }); return }
    router.push(`/dashboard/planning/${json.id}`)
  }

  if (!open) return <button type="button" className="btn-primary" onClick={() => setOpen(true)}><Plus className="w-4 h-4" /> New board</button>

  return (
    <>
    <div className="pl-new-scrim" onClick={() => setOpen(false)} />
    <div className="pl-new">
      <div className="pl-insp-head">
        <span className="pl-insp-title">New board</span>
        <button type="button" className="pl-icon-btn" onClick={() => setOpen(false)} aria-label="Close"><X className="w-4 h-4" /></button>
      </div>
      {jobs.length === 0 ? (
        <p className="pl-hint">Every open job has a board already.</p>
      ) : (
        <>
          <div className="pl-field">
            <span className="pl-label">Job</span>
            <CustomSelect value={jobId} onChange={(v) => { setJobId(v); setTemplate('') }} options={[{ value: '', label: 'Pick a job' }, ...jobs.map((j) => ({ value: j.id, label: j.label }))]} />
          </div>
          <div className="pl-field">
            <span className="pl-label">Start from</span>
            <div className="pl-templates">
              {TEMPLATES.map((t) => (
                <button key={t.id} type="button" className={`pl-template${chosen === t.id ? ' is-on' : ''}`} onClick={() => setTemplate(t.id)}>
                  <span className="pl-template-name">{t.label}</span>
                  <span className="pl-template-blurb">{t.blurb}</span>
                </button>
              ))}
            </div>
          </div>
          <button type="button" className="btn-primary" disabled={!jobId || busy} onClick={create}>{busy ? 'Starting…' : 'Start the board'}</button>
        </>
      )}
    </div>
    </>
  )
}
