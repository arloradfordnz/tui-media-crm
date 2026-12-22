'use client'

import { useActionState, useState, useOptimistic, useTransition, useRef, useEffect } from 'react'
import { updateJob, updateJobStatus, deleteJob, toggleTask, addRevision, respondToRevision } from '@/app/actions/jobs'
import { createProposal } from '@/app/actions/proposals'
import { formatNZD, formatDate, statusLabel, statusBadgeClass, timeAgo, stripJobPrefix } from '@/lib/format'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { ArrowLeft, Trash2, CheckCircle2, Circle, Film, RotateCcw, Activity as ActivityIcon, MapPin, Calendar, FileText, Upload, Download, FileVideo, Plus, Pencil, X, CheckCheck, MessageSquare, Megaphone } from 'lucide-react'
import CustomSelect from '@/components/CustomSelect'
import NumberStepper from '@/components/NumberStepper'
import RecordTabs, { RecordPanel } from '@/components/RecordTabs'
import ConfirmSheet, { type ConfirmSpec } from '@/components/ConfirmSheet'
import { useToast } from '@/components/Toast'
import DatePicker from '@/components/DatePicker'
import JobTimeTracker, { type TimeEntry } from './JobTimeTracker'
import { useMediaQuery } from '@/lib/useMediaQuery'
import { isVideoMime } from '@/lib/media-kind'
import { uploadVideoPoster } from '@/lib/video-poster'
import Field from '@/components/Field'
import ShootLocations from './ShootLocations'
import type { JobLocation } from '@/app/actions/job-locations'

const JOB_STATUSES = ['enquiry', 'booked', 'editing', 'review', 'live', 'delivered', 'handed_over', 'cancelled']

// Two generations of job live in this table, so the checklist can't render a
// fixed list of phases any more. A wedding shot in 2024 has preshoot/shootday/
// postproduction/delivery tasks; a video ad project has strategise/script/film/
// edit/launch/handover. Hardcoding either set renders the other job's tasks
// nowhere at all — silently, since the render already skips empty phases.
//
// So: order by this list where a phase is known, and fall through to the task's
// own order for anything that isn't (a hand-written phase, or a phase added to
// a template later without touching this file).
const PHASE_ORDER = [
  'strategise', 'script', 'film', 'edit', 'launch', 'handover',
  'preshoot', 'shootday', 'postproduction', 'delivery',
]

// The whole offer is "one month of managed ads, then you get everything". The
// date that month ends is the one deadline on a video ad project that costs
// money to miss — past it, work is being done for free — so it is stated in
// words on the record rather than left as a date the reader has to subtract
// today from.
function campaignStatus(
  launchedAt: string | null,
  endsAt: string | null,
  handoverAt: string | null
): { message: string; tone: string } | null {
  if (handoverAt) {
    return { message: `Handed over ${formatDate(handoverAt)}. Nothing left to run.`, tone: 'alert-success' }
  }
  if (!launchedAt) {
    return { message: 'Not launched yet. The managed month starts the day it goes live.', tone: 'alert-info' }
  }
  if (!endsAt) return null

  // Whole days, computed off calendar dates rather than timestamps, so a
  // campaign launched at 9am and one launched at 5pm agree on "3 days left".
  const startOfDay = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
  const days = Math.round((startOfDay(new Date(endsAt)) - startOfDay(new Date())) / 86_400_000)

  if (days < 0) {
    return {
      message: `The managed month ended ${formatDate(endsAt)} — ${Math.abs(days)} ${Math.abs(days) === 1 ? 'day' : 'days'} ago. Hand over the ad account, footage and cuts.`,
      tone: 'alert-danger',
    }
  }
  if (days === 0) return { message: 'The managed month ends today. Time to hand over.', tone: 'alert-warning' }
  if (days <= 7) {
    return { message: `${days} ${days === 1 ? 'day' : 'days'} left of the managed month — ends ${formatDate(endsAt)}.`, tone: 'alert-warning' }
  }
  return { message: `Live. Managed until ${formatDate(endsAt)} (${days} days).`, tone: 'alert-info' }
}

function phasesPresent(tasks: Task[]): string[] {
  const seen: string[] = []
  for (const t of tasks) if (!seen.includes(t.phase)) seen.push(t.phase)
  return seen.sort((a, b) => {
    const ai = PHASE_ORDER.indexOf(a)
    const bi = PHASE_ORDER.indexOf(b)
    if (ai === -1 && bi === -1) return 0
    if (ai === -1) return 1
    if (bi === -1) return -1
    return ai - bi
  })
}

type Task = { id: string; phase: string; title: string; completed: boolean }

type JobData = {
  id: string
  name: string
  jobType: string | null
  status: string
  shootDate: string | null
  shootLocation: string | null
  locations: JobLocation[]
  quoteValue: number | null
  expectedAmount: number | null
  expectedPaymentDate: string | null
  revisionLimit: number
  revisionsUsed: number
  hourlyRate: number
  estimatedHours: number
  notes: string | null
  adPlatform: string | null
  adAccountRef: string | null
  adSpendBudget: number | null
  campaignLaunchedAt: string | null
  campaignEndsAt: string | null
  handoverAt: string | null
  client: { id: string; name: string }
  tasks: Task[]
  deliverables: { id: string; title: string; description: string | null; completed: boolean; deliveryFiles: { id: string; originalName: string; versionLabel: string; deliveryStatus: string; createdAt: string; fileUrl: string; personalNote: string | null }[] }[]
  revisions: RevisionData[]
  proposals: { id: string; status: string; token: string; totalValue: number; priceLabel: string | null; sentAt: string | null; respondedAt: string | null; createdAt: string }[]
  activities: { id: string; action: string; details: string | null; createdAt: string }[]
  timeEntries: TimeEntry[]
}

// One record, four questions. The page was a 780-line single scroll: proposal,
// details, tasks, deliverables, revisions, time, activity, all stacked. Every
// visit meant scrolling past four things you did not come for, and on a phone
// the activity log at the bottom was effectively unreachable.
//
// The split follows what you actually arrive wanting to know — what's left to
// do, what's been sent, what it's worth, what's happened — rather than the
// order the tables happen to be in.
type Tab = 'work' | 'deliverables' | 'money' | 'activity'

export default function JobRecord({ job }: { job: JobData }) {
  // The revision email links to ?revision=<id>. Land on the tab that holds it
  // rather than on Work, so answering a revision request is one click from the
  // inbox instead of a hunt through tabs.
  const searchParams = useSearchParams()
  const focusRevision = searchParams.get('revision')
  const [tab, setTab] = useState<Tab>(focusRevision ? 'deliverables' : 'work')
  const [state, action, pending] = useActionState(updateJob, undefined)
  const campaignWindow = campaignStatus(job.campaignLaunchedAt, job.campaignEndsAt, job.handoverAt)
  const [revState, revAction, revPending] = useActionState(addRevision, undefined)
  // The files a revision can be about: every uploaded file on the job, newest
  // first, labelled with its deliverable when the job has more than one.
  const revisionFiles = job.deliverables
    .flatMap((d) => d.deliveryFiles.map((f) => ({ f, d })))
    .sort((a, b) => b.f.createdAt.localeCompare(a.f.createdAt))
    .map(({ f, d }) => ({ value: f.id, label: job.deliverables.length > 1 ? `${f.originalName} · ${d.title}` : f.originalName }))
  const [, startTransition] = useTransition()
  const [deleting, setDeleting] = useState(false)
  const [confirmSpec, setConfirm] = useState<ConfirmSpec | null>(null)
  const toast = useToast()
  const [uploadingFor, setUploadingFor] = useState<string | null>(null)
  const [uploadProgress, setUploadProgress] = useState(0)
  const [uploadStage, setUploadStage] = useState<'idle' | 'preparing' | 'uploading' | 'finalising'>('idle')
  // Which file of a multi-file upload is going up, for "2 of 5".
  const [uploadIndex, setUploadIndex] = useState<{ done: number; total: number; name: string } | null>(null)
  // Deliverables whose long file list Arlo has opened. A batch of headshots
  // is a dozen rows otherwise, so past FILES_SHOWN a deliverable shows one
  // summary line until it is opened.
  const [openFileLists, setOpenFileLists] = useState<Record<string, boolean>>({})
  type UploadedFile = { id: string; originalName: string; versionLabel: string; deliveryStatus: string; createdAt: string; fileUrl: string; personalNote: string | null }
  const [uploadedFiles, setUploadedFiles] = useState<Record<string, UploadedFile[]>>(() => {
    const map: Record<string, UploadedFile[]> = {}
    for (const d of job.deliverables) {
      map[d.id] = d.deliveryFiles.map(f => ({ ...f, fileUrl: f.fileUrl || '', personalNote: f.personalNote || null }))
    }
    return map
  })
  const [deliverables, setDeliverables] = useState(job.deliverables)
  const [newDeliverableTitle, setNewDeliverableTitle] = useState('')
  const [editingDeliverable, setEditingDeliverable] = useState<string | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [revisionLimit, setRevisionLimit] = useState(job.revisionLimit)

  // Optimistic task state — updates instantly on click
  const [optimisticTasks, setOptimisticTask] = useOptimistic(
    job.tasks,
    (tasks: Task[], { id, completed }: { id: string; completed: boolean }) =>
      tasks.map((t) => (t.id === id ? { ...t, completed } : t))
  )

  function handleStatusChange(newStatus: string) {
    startTransition(async () => {
      try {
        await updateJobStatus(job.id, newStatus)
      } catch (err) {
        console.error(err)
      }
    })
  }

  function handleToggleTask(taskId: string, currentCompleted: boolean) {
    const newCompleted = !currentCompleted
    startTransition(async () => {
      setOptimisticTask({ id: taskId, completed: newCompleted })
      await toggleTask(taskId, newCompleted)
    })
  }

  function handleDelete() {
    setConfirm({
      title: `Delete ${stripJobPrefix(job.name)}?`,
      body: 'Its tasks, deliverables, uploaded files and shoot booking all go with it. There is no undo.',
      confirmLabel: 'Delete job',
      destructive: true,
      onConfirm: () => {
        setDeleting(true)
        void deleteJob(job.id)
      },
    })
  }

  // Several files can be picked or dropped at once. Four go up at a time:
  // each file costs three round trips (start, PUT, finalise) before its bytes
  // even matter, so one-by-one spent most of a batch of photos waiting on
  // latency. The bar is ONE bar for the whole batch, weighted by bytes, so it
  // starts at 0 and only moves forward instead of refilling for every file.
  // Every file is finalised quietly and the client gets one email at the end.
  async function handleFileUpload(deliverableId: string, files: File[], versionLabel: string, notes: string) {
    setUploadingFor(deliverableId)
    setUploadStage('preparing')
    setUploadProgress(0)
    setUploadIndex({ done: 0, total: files.length, name: files[0]?.name ?? '' })

    const totalBytes = files.reduce((sum, f) => sum + Math.max(f.size, 1), 0)
    const loaded = new Map<number, number>()
    let shown = 0
    let frame = 0
    const report = (i: number, bytes: number) => {
      loaded.set(i, Math.max(loaded.get(i) ?? 0, bytes))
      if (frame) return
      // At most one re-render per frame, however many uploads are reporting.
      frame = requestAnimationFrame(() => {
        frame = 0
        let sum = 0
        for (const v of loaded.values()) sum += v
        const pct = Math.min(100, Math.floor((sum / totalBytes) * 100))
        if (pct > shown) { shown = pct; setUploadProgress(pct) }
      })
    }

    const single = files.length === 1
    let failed = 0
    let done = 0
    let lastOk: string | null = null
    let next = 0
    await Promise.all(Array.from({ length: Math.min(4, files.length) }, async () => {
      while (next < files.length) {
        const i = next++
        const id = await uploadOneFile(deliverableId, files[i], versionLabel, notes, single, (bytes) => report(i, bytes))
        if (id) lastOk = id
        else failed++
        // A failed file still counts as finished for the bar.
        report(i, Math.max(files[i].size, 1))
        done++
        setUploadIndex({ done, total: files.length, name: files[i].name })
      }
    }))
    if (frame) cancelAnimationFrame(frame)

    // One email (and one notification) for the whole batch.
    if (!single && lastOk) {
      fetch('/api/deliverables/upload', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileId: lastOk, notify: true, announceOnly: true }),
      }).catch(() => {})
    }
    if (!single && files.length > failed) {
      const ok = files.length - failed
      toast({ tone: 'success', title: `${ok} file${ok === 1 ? '' : 's'} uploaded` })
    }
    setUploadingFor(null)
    setUploadStage('idle')
    setUploadProgress(0)
    setUploadIndex(null)
  }

  // Returns the new file's id, or null if it failed (after saying so).
  async function uploadOneFile(deliverableId: string, file: File, versionLabel: string, notes: string, notify: boolean, onBytes: (loaded: number) => void): Promise<string | null> {
    let fileId: string | null = null
    try {
      // Step 1: presigned URL + pending DB row.
      const initRes = await fetch('/api/deliverables/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deliverableId,
          fileName: file.name,
          fileSize: file.size,
          mimeType: file.type || 'application/octet-stream',
          versionLabel,
          notes,
        }),
      })
      const init = await initRes.json()
      if (!initRes.ok || !init.uploadUrl) throw new Error(init.error || 'Failed to start upload')
      fileId = init.fileId as string

      // Step 2: PUT to R2 with progress tracking via XHR (fetch can't report upload progress).
      setUploadStage('uploading')
      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest()
        xhr.open('PUT', init.uploadUrl)
        xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream')
        xhr.upload.onprogress = (e) => {
          onBytes(e.loaded)
        }
        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) resolve()
          else reject(new Error(`R2 upload failed (${xhr.status})`))
        }
        xhr.onerror = () => reject(new Error('Network error during upload'))
        xhr.onabort = () => reject(new Error('Upload aborted'))
        xhr.send(file)
      })

      // Step 3: finalise.
      const doneRes = await fetch('/api/deliverables/upload', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileId, notify }),
      })
      const done = await doneRes.json()
      if (!doneRes.ok || !done.file) throw new Error(done.error || 'Failed to finalise upload')
      // The portal's poster frame for a video, in the background.
      if (isVideoMime(file.type, file.name)) uploadVideoPoster(done.file.id, file).catch(() => {})

      setUploadedFiles((prev) => ({
        ...prev,
        [deliverableId]: [...(prev[deliverableId] || []), {
          id: done.file.id,
          originalName: done.file.original_name,
          versionLabel: done.file.version_label,
          deliveryStatus: done.file.delivery_status,
          createdAt: done.file.created_at,
          fileUrl: done.file.file_url || '',
          personalNote: done.file.personal_note,
        }],
      }))
      return done.file.id as string
    } catch (e) {
      console.error('[upload]', e)
      toast({ tone: 'error', title: `${file.name} didn't upload`, detail: (e as Error).message })
      if (fileId) {
        fetch('/api/deliverables/upload', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fileId }),
        }).catch(() => {})
      }
      return null
    }
  }

  async function handleStatusChange_file(fileId: string, deliverableId: string, newStatus: string) {
    await fetch('/api/deliverables/status', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId, status: newStatus }),
    })
    setUploadedFiles((prev) => ({
      ...prev,
      [deliverableId]: (prev[deliverableId] || []).map((f) =>
        f.id === fileId ? { ...f, deliveryStatus: newStatus } : f
      ),
    }))
  }

  async function handleAddDeliverable() {
    if (!newDeliverableTitle.trim()) return
    const res = await fetch('/api/deliverables', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: job.id, title: newDeliverableTitle.trim() }),
    })
    const data = await res.json()
    if (data.deliverable) {
      setDeliverables((prev) => [...prev, { ...data.deliverable, deliveryFiles: [] }])
      setUploadedFiles((prev) => ({ ...prev, [data.deliverable.id]: [] }))
      setNewDeliverableTitle('')
    }
  }

  async function handleEditDeliverable(id: string) {
    if (!editTitle.trim()) return
    await fetch('/api/deliverables', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, title: editTitle.trim() }),
    })
    setDeliverables((prev) => prev.map((d) => d.id === id ? { ...d, title: editTitle.trim() } : d))
    setEditingDeliverable(null)
  }

  function handleDeleteDeliverable(id: string) {
    const title = deliverables.find((d) => d.id === id)?.title ?? 'this deliverable'
    setConfirm({
      title: `Delete "${title}"?`,
      body: 'Every version uploaded against it goes too, including anything the client has already seen.',
      confirmLabel: 'Delete deliverable',
      destructive: true,
      onConfirm: async () => {
        await fetch('/api/deliverables', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id }),
        })
        setDeliverables((prev) => prev.filter((d) => d.id !== id))
      },
    })
  }

  function handleDeleteFile(deliverableId: string, file: UploadedFile) {
    setConfirm({
      title: `Remove "${file.originalName}"?`,
      body: 'It comes off this deliverable and the client portal, and the uploaded copy is deleted. The deliverable and its other versions stay. There is no undo.',
      confirmLabel: 'Remove file',
      destructive: true,
      onConfirm: async () => {
        const res = await fetch('/api/deliverables/upload', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fileId: file.id }),
        }).catch(() => null)
        if (!res?.ok) {
          toast({ tone: 'error', title: `${file.originalName} wasn't removed`, detail: 'Try again in a moment.' })
          return
        }
        setUploadedFiles((prev) => ({ ...prev, [deliverableId]: (prev[deliverableId] || []).filter((f) => f.id !== file.id) }))
        toast({ tone: 'success', title: `${file.originalName} removed` })
      },
    })
  }

  async function handleRevisionLimitChange(val: number) {
    setRevisionLimit(val)
    await fetch('/api/jobs/revision-limit', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: job.id, revisionLimit: val }),
    })
  }

  return (
    <div className="space-y-6">
      <Link href="/dashboard/jobs" className="inline-flex items-center gap-2 text-sm hit-pad" style={{ color: 'var(--text-secondary)' }}>
        <ArrowLeft className="w-4 h-4" /> Back to Jobs
      </Link>

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div>
          <h1 className="page-title">{stripJobPrefix(job.name)}</h1>
          <div className="flex items-center gap-4 mt-2 text-sm" style={{ color: 'var(--text-secondary)' }}>
            <Link href={`/dashboard/clients/${job.client.id}`} style={{ color: 'var(--accent)' }}>{job.client.name}</Link>
            {job.shootDate && <span className="flex items-center gap-1"><Calendar className="w-3.5 h-3.5" /> {formatDate(job.shootDate)}</span>}
            {job.shootLocation && <span className="flex items-center gap-1"><MapPin className="w-3.5 h-3.5" /> {job.shootLocation}{job.locations.length > 1 ? ` +${job.locations.length - 1} more` : ''}</span>}
          </div>
        </div>
        <div className="flex items-center gap-3">
          {job.quoteValue && <span className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>{formatNZD(job.quoteValue)}</span>}
          <div style={{ minWidth: '160px' }}>
            <CustomSelect
              value={job.status}
              onChange={handleStatusChange}
              options={JOB_STATUSES.map((s) => ({ value: s, label: statusLabel(s) }))}
            />
          </div>
        </div>
      </div>

      <RecordTabs
        label="Job sections"
        active={tab}
        onChange={(id) => setTab(id as Tab)}
        tabs={[
          { id: 'work', label: 'Work' },
          { id: 'deliverables', label: 'Deliverables', count: deliverables.length },
          { id: 'money', label: 'Money' },
          { id: 'activity', label: 'Activity', count: job.activities.length },
        ]}
      />

      <RecordPanel id="work" active={tab === 'work'}>
        {/* Job Type & Notes */}
        <form action={action} className="card space-y-4">
          <input type="hidden" name="jobId" value={job.id} />
          <input type="hidden" name="status" value={job.status} />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Job Name">
              <input name="name" defaultValue={job.name} className="field-input" />
      </Field>
            <Field label="Shoot Date">
              <DatePicker name="shootDate" defaultValue={job.shootDate?.split('T')[0] || ''} className="field-input" />
      </Field>
            <Field label="Quote Value (NZD)">
              <input name="quoteValue" type="number" step="0.01" defaultValue={job.quoteValue || ''} className="field-input" />
      </Field>
            <Field label="Expected Payment (NZD)">
              <input name="expectedAmount" type="number" step="0.01" defaultValue={job.expectedAmount ?? ''} className="field-input" placeholder="Defaults to quote" />
      </Field>
            <Field label="Expected Payment Date">
              <DatePicker name="expectedPaymentDate" defaultValue={job.expectedPaymentDate ?? ''} className="field-input" />
      </Field>
            <Field label="Estimated Hours">
              <input name="estimatedHours" type="number" step="0.5" min={0} defaultValue={job.estimatedHours || ''} className="field-input" placeholder="e.g. 20" />
      </Field>
          </div>

          {/* The managed month.
              Only on video ad projects — a wedding has no ad account, and
              showing six empty campaign fields on every legacy job would bury
              the ones that matter. The fields still submit as part of this same
              form, so there is one Save for the whole tab. */}
          {job.jobType === 'video_ads' && (
            <div className="pt-4" style={{ borderTop: '1px solid var(--bg-border)' }}>
              <div className="flex items-center gap-2 mb-4">
                <Megaphone className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Campaign</h3>
              </div>

              {campaignWindow && (
                <div className={`alert ${campaignWindow.tone} mb-4`}>
                  <span>{campaignWindow.message}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label="Ad Platform">
                  <CustomSelect
                    name="adPlatform"
                    defaultValue={job.adPlatform || ''}
                    options={[
                      { value: '', label: 'Select...' },
                      { value: 'meta', label: 'Meta (Facebook / Instagram)' },
                      { value: 'google', label: 'Google' },
                      { value: 'both', label: 'Meta + Google' },
                    ]}
                  />
          </Field>
                <Field label="Ad Account">
                  <input name="adAccountRef" defaultValue={job.adAccountRef || ''} className="field-input" placeholder="Account name or ID — this gets handed over" />
          </Field>
                {/* Their spend, not our revenue. Kept out of quote_value and
                    lifetime_value on purpose: media spend is paid direct to the
                    platform and counting it would inflate every finance figure. */}
                <Field label="Their Monthly Ad Spend (NZD)">
                  <input name="adSpendBudget" type="number" step="0.01" min={0} defaultValue={job.adSpendBudget ?? ''} className="field-input" placeholder="Paid direct to the platform" />
          </Field>
                <Field label="Campaign Launched">
                  <DatePicker name="campaignLaunchedAt" defaultValue={job.campaignLaunchedAt?.split('T')[0] || ''} className="field-input" />
          </Field>
                <Field label="Managed Until">
                  <DatePicker name="campaignEndsAt" defaultValue={job.campaignEndsAt?.split('T')[0] || ''} className="field-input" />
          </Field>
                <Field label="Handed Over">
                  <DatePicker name="handoverAt" defaultValue={job.handoverAt?.split('T')[0] || ''} className="field-input" />
          </Field>
              </div>
              <p className="text-xs mt-3" style={{ color: 'var(--text-tertiary)' }}>
                Leave <em>Managed until</em> blank and it&apos;s set to one month after launch.
              </p>
            </div>
          )}

          <Field label="Notes">
            <textarea name="notes" rows={3} defaultValue={job.notes || ''} className="field-input" />
      </Field>
          {state?.error && <div className="alert alert-danger">{state.error}</div>}
          <button type="submit" disabled={pending} className="btn-primary">{pending ? 'Saving...' : 'Save Changes'}</button>
        </form>

        <ShootLocations jobId={job.id} initial={job.locations} />

        {/* Task Checklist */}
        <div className="card">
          <h3 className="text-sm font-semibold mb-4" style={{ color: 'var(--text-primary)' }}>Task Checklist</h3>
          {optimisticTasks.length === 0 ? (
            <p className="text-sm" style={{ color: 'var(--text-tertiary)' }}>No tasks for this job.</p>
          ) : (
            phasesPresent(optimisticTasks).map((phase) => {
              const phaseTasks = optimisticTasks.filter((t) => t.phase === phase)
              if (phaseTasks.length === 0) return null
              const done = phaseTasks.filter((t) => t.completed).length
              return (
                <div key={phase} className="mb-5">
                  <div className="flex items-center justify-between mb-2">
                    <span className="label">{statusLabel(phase)}</span>
                    <span className="text-xs" style={{ color: 'var(--text-tertiary)' }}>{done}/{phaseTasks.length}</span>
                  </div>
                  {phaseTasks.map((t) => (
                    <button
                      key={t.id}
                      onClick={() => handleToggleTask(t.id, t.completed)}
                      className="flex items-center gap-3 py-2 w-full text-left rounded-lg px-2 -mx-2"
                      style={{ marginBottom: '2px' }}
                    >
                      {t.completed
                        ? <CheckCircle2 className="w-5 h-5 shrink-0" style={{ color: 'var(--success)' }} />
                        : <Circle className="w-5 h-5 shrink-0" style={{ color: 'var(--text-tertiary)' }} />
                      }
                      <span className="text-sm" style={{ color: t.completed ? 'var(--text-tertiary)' : 'var(--text-primary)', textDecoration: t.completed ? 'line-through' : 'none' }}>
                        {t.title}
                      </span>
                    </button>
                  ))}
                </div>
              )
            })
          )}
        </div>
      </RecordPanel>

      <RecordPanel id="deliverables" active={tab === 'deliverables'}>
        {/* Deliverables */}
        <div className="card">
          <h3 className="text-sm font-semibold mb-4" style={{ color: 'var(--text-primary)' }}>Deliverables</h3>
          {deliverables.length === 0 ? (
            <p className="text-sm mb-4" style={{ color: 'var(--text-tertiary)' }}>No deliverables defined.</p>
          ) : (
            deliverables.map((d) => {
              const files = uploadedFiles[d.id] || []
              return (
                <div key={d.id} className="py-4 rounded-lg" style={{ background: 'var(--bg-elevated)', padding: '12px', marginBottom: '8px' }}>
                  <div className="flex items-center gap-3 mb-3">
                    <Film className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                    {editingDeliverable === d.id ? (
                      <div className="flex items-center gap-2 flex-1">
                        <input
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          className="field-input text-sm flex-1"
                          autoFocus
                          onKeyDown={(e) => { if (e.key === 'Enter') handleEditDeliverable(d.id); if (e.key === 'Escape') setEditingDeliverable(null) }}
                        />
                        <button onClick={() => handleEditDeliverable(d.id)} className="btn-primary btn-xs">Save</button>
                        <button onClick={() => setEditingDeliverable(null)} className="btn-icon"><X className="w-4 h-4" /></button>
                      </div>
                    ) : (
                      <>
                        <span
                          className="text-sm font-medium cursor-pointer"
                          style={{ color: 'var(--text-primary)' }}
                          onClick={() => { setEditingDeliverable(d.id); setEditTitle(d.title) }}
                          title="Click to edit"
                        >
                          {d.title}
                        </span>
                        {d.completed && <span className="badge badge-success">Complete</span>}
                        <div className="ml-auto flex items-center gap-1">
                          <button onClick={() => { setEditingDeliverable(d.id); setEditTitle(d.title) }} className="btn-icon" title="Edit"><Pencil className="w-3.5 h-3.5" /></button>
                          <button onClick={() => handleDeleteDeliverable(d.id)} className="btn-icon" style={{ color: 'var(--danger)' }} title="Delete"><Trash2 className="w-3.5 h-3.5" /></button>
                        </div>
                      </>
                    )}
                  </div>
                  {d.description && <p className="text-xs mb-3 ml-7" style={{ color: 'var(--text-secondary)' }}>{d.description}</p>}

                  {/* Uploaded files list */}
                  {files.length > FILES_SHOWN && !openFileLists[d.id] && (
                    <button
                      type="button"
                      onClick={() => setOpenFileLists((o) => ({ ...o, [d.id]: true }))}
                      className="ml-7 mb-3 flex items-center gap-3 p-3 rounded-lg text-left"
                      style={{ background: 'var(--bg-elevated)', width: 'calc(100% - 1.75rem)' }}
                    >
                      <FileVideo className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
                      <span className="text-sm flex-1 min-w-0 truncate" style={{ color: 'var(--text-primary)' }}>
                        {files.length} files
                        <span style={{ color: 'var(--text-tertiary)' }}> · {fileStatusSummary(files)}</span>
                      </span>
                      <span className="text-xs shrink-0" style={{ color: 'var(--accent)' }}>Show all</span>
                    </button>
                  )}
                  {files.length > 0 && (files.length <= FILES_SHOWN || openFileLists[d.id]) && (
                    <div className="sm:ml-7 space-y-1 mb-3">
                      {files.length > FILES_SHOWN && (
                        <button
                          type="button"
                          onClick={() => setOpenFileLists((o) => ({ ...o, [d.id]: false }))}
                          className="text-xs"
                          style={{ color: 'var(--accent)' }}
                        >
                          Hide {files.length} files
                        </button>
                      )}
                      {files.map((f) => (
                        // One line per file: name, version, status, download. Two
                        // lines each made a batch of photos a wall of rows.
                        <div key={f.id} className="flex items-center gap-3 px-3 py-1.5 rounded-lg" style={{ background: 'var(--bg-elevated)' }}>
                          <FileVideo className="w-4 h-4 shrink-0 hidden sm:block" style={{ color: 'var(--accent)' }} />
                          {/* A phone has no room for name, version, status and
                              download on one line (the name was squeezed to
                              nothing), so the name takes its own line there. */}
                          <div className="flex-1 min-w-0 flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-1.5 py-1 sm:py-0">
                            <p className="text-sm truncate basis-full sm:flex-1 min-w-0" style={{ color: 'var(--text-primary)' }} title={f.personalNote ? `${f.originalName}: ${f.personalNote}` : f.originalName}>
                              {f.originalName}
                              {f.personalNote && <span className="text-xs" style={{ color: 'var(--text-tertiary)' }}> · {f.personalNote}</span>}
                            </p>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className={`badge ${f.versionLabel === 'final_delivery' ? 'badge-success' : f.versionLabel === 'revised_cut' ? 'badge-warning' : f.versionLabel === 'raw_files' ? 'badge-muted' : 'badge-accent'}`}>
                                {statusLabel(f.versionLabel)}
                              </span>
                              <div style={{ minWidth: '110px' }}>
                                <CustomSelect
                                  className="custom-select-compact"
                                  value={f.deliveryStatus}
                                  onChange={(v) => handleStatusChange_file(f.id, d.id, v)}
                                  options={[
                                    { value: 'not_sent', label: 'Not Sent' },
                                    { value: 'sent', label: 'Sent' },
                                    { value: 'viewed', label: 'Viewed' },
                                    { value: 'approved', label: 'Approved' },
                                  ]}
                                />
                              </div>
                            </div>
                          </div>
                          <a href={`/api/deliverables/download?id=${f.id}`} className="btn-icon" title="Download">
                            <Download className="w-4 h-4" />
                          </a>
                          <button type="button" onClick={() => handleDeleteFile(d.id, f)} className="btn-icon" style={{ color: 'var(--danger)' }} title="Remove file" aria-label={`Remove ${f.originalName}`}>
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Upload form */}
                  <DeliverableUploadForm
                    deliverableId={d.id}
                    uploading={uploadingFor === d.id}
                    progress={uploadingFor === d.id ? uploadProgress : 0}
                    stage={uploadingFor === d.id ? uploadStage : 'idle'}
                    current={uploadingFor === d.id ? uploadIndex : null}
                    onUpload={handleFileUpload}
                  />
                </div>
              )
            })
          )}

          {/* Add new deliverable */}
          <div className="flex items-center gap-3 mt-4">
            <input
              value={newDeliverableTitle}
              onChange={(e) => setNewDeliverableTitle(e.target.value)}
              placeholder="Add a new deliverable..."
              className="field-input text-sm flex-1"
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddDeliverable() } }}
            />
            <button onClick={handleAddDeliverable} disabled={!newDeliverableTitle.trim()} className="btn-primary btn-sm">
              <Plus className="w-3.5 h-3.5" /> Add
            </button>
          </div>
        </div>

        {/* Revision Tracker */}
        <div className="card">
          <div className="flex items-center justify-between flex-wrap gap-x-4 gap-y-2 mb-4">
            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Revisions</h3>
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2">
                <label className="text-xs whitespace-nowrap" style={{ color: 'var(--text-secondary)' }}>Rounds allowed</label>
                <NumberStepper value={revisionLimit} onChange={handleRevisionLimitChange} label="Rounds allowed" />
              </div>
              <span className="text-sm whitespace-nowrap" style={{ color: job.revisionsUsed >= revisionLimit ? 'var(--danger)' : 'var(--text-secondary)' }}>
                {job.revisionsUsed} of {revisionLimit} used
              </span>
            </div>
          </div>
          {groupRevisionsByVideo(job.revisions).map((g) => (
            <div key={g.key} className="mb-4 last:mb-0">
              {g.title && (
                <div className="flex items-center gap-2 mb-2">
                  <Film className="w-3.5 h-3.5" style={{ color: 'var(--text-tertiary)' }} />
                  <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{g.title}</span>
                  <span className="text-xs" style={{ color: 'var(--text-tertiary)' }}>{g.items.length} round{g.items.length !== 1 ? 's' : ''}</span>
                </div>
              )}
              {g.items.map((r) => (
                <RevisionItem key={r.id} revision={r} jobId={job.id} focused={r.id === focusRevision} />
              ))}
            </div>
          ))}
          {job.revisionsUsed < revisionLimit && (revisionFiles.length === 0 ? (
            <p className="text-xs mt-4" style={{ color: 'var(--text-tertiary)' }}>Upload a video or photo first. Each revision is logged against the file it is about.</p>
          ) : (
            <form action={revAction} className="revision-add mt-4">
              <input type="hidden" name="jobId" value={job.id} />
              {/* Every revision names the file it is about, newest first. */}
              <CustomSelect
                name="fileId"
                required
                defaultValue={revisionFiles[0].value}
                options={revisionFiles}
                className="revision-add-file"
              />
              <input name="request" required placeholder="Describe the changes..." className="field-input revision-add-text" />
              <button type="submit" disabled={revPending} className="btn-secondary">{revPending ? '...' : 'Add Revision'}</button>
              {revState?.error && <p className="text-sm basis-full" style={{ color: 'var(--danger)' }}>{revState.error}</p>}
            </form>
          ))}
        </div>
      </RecordPanel>

      <RecordPanel id="money" active={tab === 'money'}>
        {/* Proposal */}
        <div className="card">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Proposal</h3>
            {job.proposals.length > 0 && (
              <span className={`badge ${statusBadgeClass(job.proposals[0].status)}`}>{statusLabel(job.proposals[0].status)}</span>
            )}
          </div>
          {job.proposals.length > 0 ? (
            <div className="space-y-3">
              {job.proposals.map((p) => (
                <div key={p.id} className="flex items-center justify-between">
                  <div>
                    <p className="text-sm" style={{ color: 'var(--text-primary)' }}>{p.priceLabel ?? formatNZD(p.totalValue)}</p>
                    <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
                      Created {formatDate(p.createdAt)}
                      {p.sentAt && ` · Sent ${formatDate(p.sentAt)}`}
                      {p.respondedAt && ` · Responded ${formatDate(p.respondedAt)}`}
                    </p>
                  </div>
                  <Link href={`/dashboard/jobs/${job.id}/proposal/${p.id}`} className="btn-secondary btn-sm">
                    <FileText className="w-3.5 h-3.5" /> {p.status === 'draft' ? 'Edit Proposal' : 'View Proposal'}
                  </Link>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex items-center justify-between">
              <p className="text-sm" style={{ color: 'var(--text-tertiary)' }}>No proposal created yet.</p>
              <form action={async () => { await createProposal(job.id) }}>
                <button type="submit" className="btn-primary btn-sm">
                  <FileText className="w-3.5 h-3.5" /> Create Proposal
                </button>
              </form>
            </div>
          )}
        </div>

        {/* Time Tracking */}
        <JobTimeTracker jobId={job.id} hourlyRate={job.hourlyRate} estimatedHours={job.estimatedHours} entries={job.timeEntries} />
      </RecordPanel>

      <RecordPanel id="activity" active={tab === 'activity'}>
        {/* Activity Log */}
        <div className="card">
          <h3 className="text-sm font-semibold mb-4" style={{ color: 'var(--text-primary)' }}>Activity</h3>
          {job.activities.length === 0 ? (
            <p className="text-sm" style={{ color: 'var(--text-tertiary)' }}>No activity recorded.</p>
          ) : (
            job.activities.map((a) => (
              <div key={a.id} className="flex items-start gap-3 py-2 rounded-lg px-2" style={{ marginBottom: '2px' }}>
                <ActivityIcon className="w-3.5 h-3.5 mt-0.5 shrink-0" style={{ color: 'var(--text-tertiary)' }} />
                <div>
                  <p className="text-sm" style={{ color: 'var(--text-primary)' }}>{a.details || statusLabel(a.action)}</p>
                  <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>{timeAgo(a.createdAt)}</p>
                </div>
              </div>
            ))
          )}
        </div>
      </RecordPanel>

      {/* Delete */}
      <div className="pt-6 mt-4">
        <button onClick={handleDelete} disabled={deleting} className="btn-danger">
          <Trash2 className="w-4 h-4" /> {deleting ? 'Deleting...' : 'Delete Job'}
        </button>
      </div>

      <ConfirmSheet spec={confirmSpec} onClose={() => setConfirm(null)} />
    </div>
  )
}

type RevisionData = { id: string; deliverableId: string | null; videoTitle: string | null; fileName: string | null; requestedBy: string | null; round: number; request: string; status: string; reply: string | null; createdAt: string }

// One section per video, in the order the first request for it came in.
// Revisions logged before they were tied to a video sit under "Whole job".
// A job with no video-linked revisions shows a flat list, no headings.
function groupRevisionsByVideo(revisions: RevisionData[]) {
  const anyLinked = revisions.some((r) => r.deliverableId)
  if (!anyLinked) return [{ key: 'all', title: null as string | null, items: revisions }]
  const groups = new Map<string, { key: string; title: string | null; items: RevisionData[]; first: string }>()
  for (const r of revisions) {
    const key = r.deliverableId ?? 'job'
    const title = r.deliverableId ? (r.videoTitle ?? 'Deleted video') : 'Whole job'
    const g = groups.get(key) ?? { key, title, items: [], first: r.createdAt }
    g.items.push(r)
    if (r.createdAt < g.first) g.first = r.createdAt
    groups.set(key, g)
  }
  return [...groups.values()]
    .sort((a, b) => a.first.localeCompare(b.first))
    .map((g) => ({ ...g, items: g.items.sort((a, b) => a.round - b.round || a.createdAt.localeCompare(b.createdAt)) }))
}

function RevisionItem({ revision, jobId, focused = false }: { revision: RevisionData; jobId: string; focused?: boolean }) {
  const rowRef = useRef<HTMLDivElement>(null)

  // Scroll the linked revision into view and ring it, so arriving from the
  // email you are looking straight at the thing you came to answer.
  useEffect(() => {
    if (!focused) return
    rowRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [focused])

  const [status, setStatus] = useState(revision.status)
  const [reply, setReply] = useState(revision.reply)
  const [replyOpen, setReplyOpen] = useState(false)
  const [replyText, setReplyText] = useState('')
  const [busy, setBusy] = useState<'accepted' | 'declined' | 'reply' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const resolved = status === 'accepted' || status === 'declined' || status === 'done'

  async function respond(response: 'accepted' | 'declined' | 'reply') {
    setBusy(response)
    setError(null)
    const res = await respondToRevision(revision.id, jobId, response, replyText)
    setBusy(null)
    if (res?.error) {
      setError(res.error)
      return
    }
    if (response !== 'reply') setStatus(response)
    if (replyText.trim()) setReply(replyText.trim())
    setReplyText('')
    setReplyOpen(false)
    setNotice(res?.emailed ? 'Client notified by email' : 'Saved — no client email on file')
  }

  return (
    <div
      ref={rowRef}
      className={`py-3 rounded-lg px-3${focused ? ' revision-focused' : ''}`}
      style={{ background: 'var(--bg-elevated)', marginBottom: '4px', opacity: status === 'done' ? 0.55 : 1 }}
    >
      <div className="flex items-center gap-2 mb-1 flex-wrap">
        {status === 'accepted' || status === 'done'
          ? <CheckCheck className="w-3.5 h-3.5" style={{ color: 'var(--success)' }} />
          : status === 'declined'
            ? <X className="w-3.5 h-3.5" style={{ color: 'var(--danger)' }} />
            : <RotateCcw className="w-3.5 h-3.5" style={{ color: 'var(--warning)' }} />
        }
        <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>Round {revision.round}</span>
        <span className="text-xs" style={{ color: 'var(--text-tertiary)' }}>{formatDate(revision.createdAt)}</span>
        <span className={`badge badge-sm ${statusBadgeClass(status)}`}>{statusLabel(status)}</span>
        {notice && <span className="text-xs ml-auto" style={{ color: 'var(--text-tertiary)' }}>{notice}</span>}
      </div>
      {(revision.fileName || revision.requestedBy) && (
        <p className="revision-about ml-6">
          {revision.fileName && <><FileVideo className="w-3.5 h-3.5 shrink-0" /><span className="truncate">{revision.fileName}</span></>}
          {revision.requestedBy && <span className="revision-by">{revision.fileName ? '· ' : ''}from {revision.requestedBy}</span>}
        </p>
      )}
      <p className="text-sm ml-6" style={{ color: 'var(--text-secondary)' }}>{revision.request}</p>

      {reply && (
        <div className="ml-6 mt-2 p-2.5 rounded-md" style={{ background: 'var(--bg-surface)' }}>
          <p className="label mb-1">Your reply</p>
          <p className="text-sm whitespace-pre-wrap" style={{ color: 'var(--text-primary)' }}>{reply}</p>
        </div>
      )}

      {!resolved && (
        <div className="ml-6 mt-3 space-y-2">
          {replyOpen && (
            <textarea
              value={replyText}
              onChange={(e) => setReplyText(e.target.value)}
              rows={3}
              className="field-input text-sm"
              placeholder="Write a note to the client... (sent with your response)"
              autoFocus
            />
          )}
          <div className="flex items-center gap-2 flex-wrap">
            <button type="button" disabled={busy !== null} onClick={() => respond('accepted')} className="btn-primary btn-xs">
              <CheckCheck className="w-3.5 h-3.5" /> {busy === 'accepted' ? 'Accepting...' : 'Accept'}
            </button>
            <button type="button" disabled={busy !== null} onClick={() => respond('declined')} className="btn-secondary btn-xs" style={{ color: 'var(--danger)' }}>
              <X className="w-3.5 h-3.5" /> {busy === 'declined' ? 'Declining...' : 'Decline'}
            </button>
            {!replyOpen ? (
              <button type="button" disabled={busy !== null} onClick={() => setReplyOpen(true)} className="btn-secondary btn-xs">
                <MessageSquare className="w-3.5 h-3.5" /> Reply
              </button>
            ) : (
              <>
                <button type="button" disabled={busy !== null || !replyText.trim()} onClick={() => respond('reply')} className="btn-secondary btn-xs">
                  <MessageSquare className="w-3.5 h-3.5" /> {busy === 'reply' ? 'Sending...' : 'Send reply only'}
                </button>
                <button type="button" disabled={busy !== null} onClick={() => { setReplyOpen(false); setReplyText('') }} className="btn-icon"><X className="w-3.5 h-3.5" /></button>
              </>
            )}
          </div>
          {error && <p className="text-xs" style={{ color: 'var(--danger)' }}>{error}</p>}
        </div>
      )}
    </div>
  )
}

const VERSION_LABELS = [
  { value: 'first_cut', label: 'First Cut' },
  { value: 'revised_cut', label: 'Revised Cut' },
  { value: 'final_delivery', label: 'Final Delivery' },
  { value: 'raw_files', label: 'Raw Files' },
]

// One or many files: the picker and the drop zone both take several, and they
// all go up with the same version and notes. It used to keep only files[0],
// so picking ten headshots showed (and uploaded) one.
// More files than this on one deliverable collapse to a summary line.
const FILES_SHOWN = 3

// "10 sent, 2 viewed" for the collapsed line, in pipeline order.
function fileStatusSummary(files: { deliveryStatus: string }[]) {
  const order = ['not_sent', 'sent', 'viewed', 'approved']
  const counts = new Map<string, number>()
  for (const f of files) counts.set(f.deliveryStatus, (counts.get(f.deliveryStatus) ?? 0) + 1)
  return [...counts.entries()]
    .sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
    .map(([status, n]) => `${n} ${statusLabel(status).toLowerCase()}`)
    .join(', ')
}

function DeliverableUploadForm({ deliverableId, uploading, progress, stage, current, onUpload }: { deliverableId: string; uploading: boolean; progress: number; stage: 'idle' | 'preparing' | 'uploading' | 'finalising'; current: { done: number; total: number; name: string } | null; onUpload: (id: string, files: File[], version: string, notes: string) => void }) {
  const [expanded, setExpanded] = useState(false)
  const [files, setFiles] = useState<File[]>([])
  // Picking more adds to the list rather than replacing it, minus repeats.
  function addFiles(list: FileList | null) {
    if (!list?.length) return
    const incoming = Array.from(list)
    setFiles((prev) => [...prev, ...incoming.filter((f) => !prev.some((p) => p.name === f.name && p.size === f.size))])
  }
  const [version, setVersion] = useState('first_cut')
  const [notes, setNotes] = useState('')
  const [dragging, setDragging] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  // There is no drag-and-drop on a touch device, so the drop-zone copy is a
  // dead instruction there. Keyed on the input method rather than width: a
  // touchscreen laptop at desktop width still cannot drag a file in.
  const coarsePointer = useMediaQuery('(pointer: coarse)')

  // Auto-collapse once the upload finishes. This was a ref written and read
  // during render, with the resets deferred through queueMicrotask to dodge
  // the "setState during render" warning — which is a workaround for the
  // supported pattern rather than a use of it. Adjusting state against a
  // remembered previous value IS the supported pattern: React re-runs this
  // component before touching the DOM, so the collapsed state paints in the
  // same frame instead of a microtask later.
  const [wasUploading, setWasUploading] = useState(uploading)
  if (uploading !== wasUploading) {
    setWasUploading(uploading)
    if (!uploading) { setFiles([]); setNotes(''); setExpanded(false) }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (files.length === 0 || uploading) return
    onUpload(deliverableId, files, version, notes)
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault()
    setDragging(false)
    addFiles(e.dataTransfer.files)
  }

  if (!expanded) {
    return (
      <button onClick={() => setExpanded(true)} className="upload-indent flex items-center gap-2 text-xs py-2" style={{ color: 'var(--accent)' }}>
        <Upload className="w-3.5 h-3.5" /> Upload file
      </button>
    )
  }

  return (
    <form onSubmit={handleSubmit} className="upload-indent p-3 rounded-lg space-y-3" style={{ background: 'var(--bg-elevated)' }}>
      {/* Drop zone */}
      <div
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className="upload-drop"
        style={{
          borderColor: dragging ? 'var(--accent)' : files.length ? 'var(--success)' : undefined,
          background: dragging ? 'var(--accent-muted)' : undefined,
          cursor: 'pointer',
          minHeight: 72,
        }}
      >
        <input
          ref={inputRef}
          type="file"
          className="sr-only"
          multiple
          onChange={(e) => { addFiles(e.target.files); e.target.value = '' }}
        />
        {files.length > 0 ? (
          <div className="flex flex-col gap-1.5 w-full items-center">
            {/* Past a few, the names go: a count says enough, and Clear starts over. */}
            {files.slice(0, FILES_SHOWN).map((f, i) => (
              <div key={`${f.name}-${f.size}`} className="flex items-center gap-2">
                <FileVideo className="w-4 h-4 shrink-0" style={{ color: 'var(--success)' }} />
                <span className="text-sm truncate" style={{ color: 'var(--text-primary)', maxWidth: 240 }}>{f.name}</span>
                {!uploading && (
                  <button
                    type="button"
                    aria-label={`Remove ${f.name}`}
                    onClick={(e) => { e.stopPropagation(); setFiles((prev) => prev.filter((_, j) => j !== i)) }}
                    style={{ color: 'var(--text-tertiary)' }}
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            ))}
            {files.length > FILES_SHOWN && (
              <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
                and {files.length - FILES_SHOWN} more
                {!uploading && (
                  <button type="button" onClick={(e) => { e.stopPropagation(); setFiles([]) }} className="ml-2 text-xs" style={{ color: 'var(--accent)' }}>Clear all</button>
                )}
              </p>
            )}
            {!uploading && <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>{files.length} file{files.length === 1 ? '' : 's'}. Click or drop to add more.</p>}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-1 text-center pointer-events-none">
            <Upload className="w-5 h-5" style={{ color: 'var(--text-tertiary)' }} />
            <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
              {coarsePointer ? (
                <span style={{ color: 'var(--accent)' }}>Choose files</span>
              ) : (
                <>Drop files here or <span style={{ color: 'var(--accent)' }}>browse</span></>
              )}
            </p>
            <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>Any file type, as many as you like</p>
          </div>
        )}
      </div>

      <div className="upload-meta-grid">
        <Field label="Version">
          <CustomSelect value={version} onChange={setVersion} options={VERSION_LABELS} />
      </Field>
        <Field label="Notes">
          <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional notes..." className="field-input text-sm" />
      </Field>
      </div>
      {version === 'raw_files' && (
        <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
          Raw files show in the portal as a compact grid the client can preview and download. Nothing to approve, and no reminders.
        </p>
      )}
      {uploading && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs" style={{ color: 'var(--text-secondary)' }}>
            <span className="truncate">
              {stage === 'preparing'
                ? 'Starting upload...'
                : progress >= 100
                  ? 'Finishing...'
                  : current && current.total > 1
                    ? `Uploading ${current.total} files · ${current.done} done`
                    : `Uploading${current ? ` ${current.name}` : ''}`}
            </span>
            <span style={{ color: 'var(--text-primary)', fontVariantNumeric: 'tabular-nums' }}>{progress}%</span>
          </div>
          <div style={{ height: 6, background: 'var(--bg-surface)', borderRadius: 3, overflow: 'hidden' }}>
            <div
              style={{
                height: '100%',
                width: `${progress}%`,
                background: 'var(--accent)',
                // Linear and a touch longer than the gap between updates, so the
                // bar glides between them instead of stepping. No transition at
                // 0, so a new upload starts empty rather than sliding back.
                transition: progress === 0 ? 'none' : 'width 300ms linear',
              }}
            />
          </div>
        </div>
      )}
      <div className="flex gap-2">
        <button type="submit" disabled={files.length === 0 || uploading} className="btn-primary btn-sm">
          <Upload className="w-3.5 h-3.5" /> {uploading ? 'Uploading...' : files.length > 1 ? `Upload ${files.length} files` : 'Upload'}
        </button>
        <button type="button" disabled={uploading} onClick={() => { setExpanded(false); setFiles([]) }} className="btn-secondary btn-sm">Cancel</button>
      </div>
    </form>
  )
}
