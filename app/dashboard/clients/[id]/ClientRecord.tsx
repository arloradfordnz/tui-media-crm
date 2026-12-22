'use client'

import { useActionState, useState } from 'react'
import { type ClientBacklog } from '@/lib/content-backlog'
import { updateClient, deleteClient, updateClientTest } from '@/app/actions/clients'
import ConfirmSheet, { type ConfirmSpec } from '@/components/ConfirmSheet'
import { useToast } from '@/components/Toast'
import { formatNZD, formatDate, statusLabel, statusBadgeClass, timeAgo, stripJobPrefix } from '@/lib/format'
import Link from 'next/link'
import { ArrowLeft, Trash2, Ban, Briefcase, MessageSquare, StickyNote, UserCircle, Copy, Check, FileText, ExternalLink, Camera, Receipt, ClipboardList } from 'lucide-react'
import CustomSelect from '@/components/CustomSelect'
import PortalPeople from './PortalPeople'
import type { PortalPerson } from '@/app/actions/portal-people'
import {
  APPLICATION_QUESTIONS, INTEREST_OPTIONS, CUSTOMER_VALUE_OPTIONS, AD_SPEND_OPTIONS, START_OPTIONS, DECISION_OPTIONS, CAPACITY_OPTIONS,
  bandFor, withCurrent,
} from '@/lib/application-fields'
import DatePicker from '@/components/DatePicker'
import Field from '@/components/Field'
import ClientPhotos from './ClientPhotos'
import PortalAccountButton, { PortalStatus } from './PortalAccountButton'
import { CLIENT_CATEGORIES, INDUSTRIES, BRANDS, clientTypeLabel } from '@/lib/client-fields'
import { APP_URL } from '@/lib/app-config'

const PIPELINE_STAGES = ['enquiry', 'discovery', 'proposal', 'negotiation', 'won']
const LEAD_SOURCES = ['Referral', 'Website Application', 'Website', 'Social Media', 'Google', 'Word of Mouth', 'Other']

type ClientData = {
  id: string
  name: string
  contactPerson: string | null
  email: string | null
  phone: string | null
  location: string | null
  leadSource: string | null
  firstContact: string | null
  pipelineStage: string
  status: string
  clientCategory: string | null
  lifetimeValue: number
  monthlyRetainer: number | null
  shootsPerMonth: number | null
  videosPerMonth: number | null
  videosOpenEnded: boolean
  isVolunteer: boolean
  /** Test or junk enquiry: no automated email ever goes to it. */
  isTest: boolean
  retainerPausedFrom: string | null
  invoiceDay: number | null
  industry: string | null
  brand: string | null
  // The application answers, from the form on the site or taken over the phone.
  sells: string | null
  customerValue: number | null
  adSpendBudget: number | null
  decisionMaker: string | null
  capacity: string | null
  timeline: string | null
  interest: string | null
  customerValueBand: string | null
  adSpendBand: string | null
  notes: string | null
  tags: string | null
  portalToken: string | null
  portalInvitedAt: string | null
  /** Last portal sign-in. Set means the setup email arrived and was used. */
  portalSignedInAt: string | null
  /** 'sent' | 'failed' straight after creating the client, for the toast. */
  portalNotice: 'sent' | 'failed' | null
  /** Everyone in the portal besides the main contact. */
  portalPeople: PortalPerson[]
  documents: { id: string; name: string; docType: string; updatedAt: string }[]
  jobs: { id: string; name: string; jobType: string | null; status: string; quoteValue: number | null; shootDate: string | null }[]
  activities: { id: string; action: string; details: string | null; createdAt: string; job: { name: string } | null }[]
}

// The real month-by-month record, counted from videos actually uploaded to
// the portal.
//
// What was here before drew a tidy "Week 1 / Week 2 / Week 3" strip from
// shoots_per_month and never once checked whether a video existed. It showed
// the same confident schedule for a client two months behind as for one fully
// delivered — a fabricated schedule is worse than none, because it reads as
// information. This shows what happened, and says so when nothing did.
function RetainerSchedule({
  backlog,
  invoiceDay,
}: {
  backlog: ClientBacklog | null
  invoiceDay: number | null
}) {
  const now = new Date()

  let invoiceDate: string | null = null
  if (invoiceDay) {
    const d = new Date(now.getFullYear(), now.getMonth(), invoiceDay)
    invoiceDate = d.toLocaleDateString('en-NZ', { day: 'numeric', month: 'long', year: 'numeric' })
  }

  const months = backlog ? backlog.months.slice(-6) : []

  return (
    <div className="card" style={{ padding: '14px 18px' }}>
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)', letterSpacing: '-0.01em' }}>
          Content delivered
        </h3>
        {backlog && (
          <span className="text-xs" style={{ color: backlog.videosOwed > 0 ? 'var(--danger)' : 'var(--text-tertiary)' }}>
            {backlog.videosOwed > 0 ? `${backlog.videosOwed} owed` : backlog.pausedFrom ? 'paused' : 'up to date'}
          </span>
        )}
      </div>

      {months.length === 0 ? (
        <p className="text-sm" style={{ color: 'var(--text-tertiary)' }}>
          No month-named jobs yet, so there is no cadence to measure against.
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {months.map((m) => {
            const done = m.missing === 0 && m.expected > 0
            // No set amount: a month can't be short, only quiet.
            const colour = m.isCurrentMonth
              ? 'var(--text-secondary)'
              : m.waived
                ? 'var(--text-tertiary)'
              : backlog?.openEnded
                ? (m.uploaded > 0 ? 'var(--success)' : 'var(--text-tertiary)')
              : !m.jobExists
                ? 'var(--danger)'
                : m.missing > 0
                  ? 'var(--warning)'
                  : 'var(--success)'
            return (
              <div key={m.month} className="flex items-center gap-3">
                <Camera className="w-3.5 h-3.5 shrink-0" style={{ color: colour }} />
                <span className="text-sm font-medium w-28 shrink-0" style={{ color: 'var(--text-primary)' }}>
                  {m.label}
                </span>
                <span className="text-sm tabular-nums" style={{ color: colour }}>
                  {backlog?.openEnded ? m.uploaded : `${m.uploaded}/${m.expected}`}
                </span>
                <span className="text-sm truncate min-w-0" style={{ color: 'var(--text-tertiary)' }}>
                  {backlog?.openEnded
                    ? `${m.uploaded === 1 ? 'video' : 'videos'}${m.isCurrentMonth ? ' so far' : ''}`
                    : m.isCurrentMonth
                    ? 'in progress'
                    : m.waived
                      ? `waived${m.waiveReason ? `: ${m.waiveReason}` : ''}`
                    : !m.jobExists
                      ? 'job never created'
                      : done
                        ? 'delivered'
                        : `${m.missing} owed`}
                </span>
                {m.jobId && (
                  <Link href={`/dashboard/jobs/${m.jobId}`} className="text-xs ml-auto hit-pad" style={{ color: 'var(--accent)' }}>
                    Open
                  </Link>
                )}
              </div>
            )
          })}
        </div>
      )}

      <div className="flex items-center gap-3 mt-3 pt-2" style={{ borderTop: '1px solid var(--bg-border)' }}>
        <Receipt className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-secondary)' }} />
        <span className="text-sm font-medium w-28 shrink-0" style={{ color: 'var(--text-primary)' }}>Invoice</span>
        {invoiceDate ? (
          <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>{invoiceDate}</span>
        ) : (
          <span className="text-sm" style={{ color: 'var(--text-tertiary)' }}>
            No invoice day set —{' '}
            <Link href="/dashboard/settings" style={{ color: 'var(--accent)' }}>configure in Settings</Link>
          </span>
        )}
      </div>
    </div>
  )
}

const CATEGORY_OPTIONS = [
  { value: '', label: 'None' },
  ...CLIENT_CATEGORIES.map((c) => ({ value: c.value as string, label: c.label as string })),
]

const TABS = [
  { key: 'details', label: 'Details', icon: UserCircle },
  { key: 'jobs', label: 'Jobs', icon: Briefcase },
  { key: 'documents', label: 'Documents', icon: FileText },
  { key: 'photos', label: 'Photos', icon: Camera },
  { key: 'history', label: 'History', icon: MessageSquare },
  { key: 'notes', label: 'Notes', icon: StickyNote },
]

export default function ClientRecord({ client, completedJobs, activeTab, backlog }: { client: ClientData; completedJobs: number; activeTab: string; backlog: ClientBacklog | null }) {
  const [tab, setTab] = useState(activeTab)
  const [state, action, pending] = useActionState(updateClient, undefined)
  const [deleting, setDeleting] = useState(false)
  const [markingTest, setMarkingTest] = useState(false)
  const [copied, setCopied] = useState(false)
  const [confirmSpec, setConfirm] = useState<ConfirmSpec | null>(null)
  const toast = useToast()

  const portalLink = client.portalToken ? `${APP_URL}/portal/client/${client.portalToken}` : null

  async function copyPortalLink() {
    if (!portalLink) return
    try {
      await navigator.clipboard.writeText(portalLink)
    } catch {
      const ta = document.createElement('textarea')
      ta.value = portalLink
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      document.body.removeChild(ta)
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  const tags: string[] = client.tags ? JSON.parse(client.tags) : []
  const pipelineIndex = Math.max(0, PIPELINE_STAGES.indexOf(client.pipelineStage))

  function handleDelete() {
    setConfirm({
      title: `Delete ${client.name}?`,
      body: 'Their jobs, notes and history go with them. There is no undo.',
      confirmLabel: 'Delete client',
      destructive: true,
      onConfirm: () => { void reallyDelete() },
    })
  }

  async function toggleTest() {
    setMarkingTest(true)
    const result = await updateClientTest(client.id, !client.isTest)
    setMarkingTest(false)
    if (result.error) toast({ tone: 'error', title: "Couldn't update the client", detail: result.error })
    else toast({ tone: 'success', title: client.isTest ? `${client.name} is a real client again` : `${client.name} marked as test or junk`, detail: client.isTest ? undefined : 'No automated email will go to them.' })
  }

  async function reallyDelete() {
    setDeleting(true)
    try {
      const result = await deleteClient(client.id)
      // On success, deleteClient calls redirect() which throws and never reaches here.
      if (result && 'error' in result && result.error) {
        toast({ tone: 'error', title: `Couldn't delete ${client.name}`, detail: result.error })
        setDeleting(false)
      }
    } catch (err) {
      // Re-throw redirect errors so Next.js can handle them
      if (err && typeof err === 'object' && 'digest' in err) throw err
      console.error('Delete failed:', err)
      toast({ tone: 'error', title: `Couldn't delete ${client.name}`, detail: 'Something went wrong. The console has the details.' })
      setDeleting(false)
    }
  }

  return (
    <div className="space-y-6">
      <Link href="/dashboard/clients" className="inline-flex items-center gap-2 text-sm hit-pad" style={{ color: 'var(--text-secondary)' }}>
        <ArrowLeft className="w-4 h-4" /> Back to Clients
      </Link>

      {/* Header — wraps so the portal buttons drop under the name on a phone
          instead of running off the right edge. */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="page-title">{client.name}</h1>
          {client.contactPerson && (
            <p className="text-sm mt-0.5" style={{ color: 'var(--text-secondary)' }}>Contact: {client.contactPerson}</p>
          )}
          {client.email ? (
            <a href={`mailto:${client.email}`} className="text-sm mt-1 block" style={{ color: 'var(--text-secondary)', textDecoration: 'none' }} onMouseEnter={(e) => (e.currentTarget.style.textDecoration = 'underline')} onMouseLeave={(e) => (e.currentTarget.style.textDecoration = 'none')}>{client.email}</a>
          ) : (
            <p className="text-sm mt-1" style={{ color: 'var(--text-secondary)' }}>No email</p>
          )}
          <PortalStatus email={client.email} invitedAt={client.portalInvitedAt} signedInAt={client.portalSignedInAt} />
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          {portalLink && (
            <button onClick={copyPortalLink} className="btn-secondary btn-sm">
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied!' : 'Copy Client Portal Link'}
            </button>
          )}
          <PortalAccountButton
            clientId={client.id}
            invitedAt={client.portalInvitedAt}
            hasEmail={!!client.email}
            notice={client.portalNotice}
            email={client.email}
          />
          {clientTypeLabel(client.clientCategory, client.isVolunteer) && <span className="badge badge-accent">{clientTypeLabel(client.clientCategory, client.isVolunteer)}</span>}
          {client.isTest && <span className="badge badge-danger">Test / junk</span>}
          <span className={`badge ${statusBadgeClass(client.status)}`}>{statusLabel(client.status)}</span>
        </div>
      </div>

      {/* Stat strip */}
      <div className="grid grid-cols-3 gap-3 sm:gap-4 stat-strip">
        <div className="stat-card">
          {/* Volunteer work has no value to show, and $0 reads as unbilled. */}
          <div className="stat-value">{formatNZD(client.lifetimeValue)}</div>
          <div className="stat-label">{client.isVolunteer && !client.lifetimeValue ? 'Unpaid work' : 'Lifetime Value'}</div>
        </div>
        <div className="stat-card">
          <div className="stat-value">{completedJobs}</div>
          <div className="stat-label">Jobs Completed</div>
        </div>
        <div className="stat-card">
          <span className={`badge ${statusBadgeClass(client.pipelineStage)}`}>{statusLabel(client.pipelineStage)}</span>
          <div className="stat-label mt-2">Pipeline Stage</div>
        </div>
      </div>

      {/* Retainer clients only — everyone else has no cadence to measure. */}
      {client.clientCategory === 'retainer' && (
        <RetainerSchedule backlog={backlog} invoiceDay={client.invoiceDay} />
      )}

      {/* Tabs */}
      <div className="flex gap-0 page-tabs-scroll" style={{ borderBottom: '1px solid var(--bg-border)' }}>
        {TABS.map((t) => (
          <button key={t.key} onClick={() => setTab(t.key)} className={`tab ${tab === t.key ? 'active' : ''}`}>
            <span className="flex items-center gap-2">
              <t.icon className="w-4 h-4" /> {t.label}
            </span>
          </button>
        ))}
      </div>

      {/* Tab content */}
      {tab === 'details' && (
        <>
        <form action={action} className="card space-y-5">
          <input type="hidden" name="clientId" value={client.id} />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Client / Business Name">
              <input name="name" required defaultValue={client.name} className="field-input" />
      </Field>
            <Field label="Key Contact Person">
              <input name="contactPerson" defaultValue={client.contactPerson || ''} className="field-input" placeholder="Jane Smith" />
      </Field>
            <Field label="Email">
              <input name="email" type="email" defaultValue={client.email || ''} className="field-input" />
      </Field>
            <Field label="Phone">
              <input name="phone" defaultValue={client.phone || ''} className="field-input" />
      </Field>
            <PortalPeople clientId={client.id} clientName={client.name} people={client.portalPeople} />
            <Field label="Location">
              <input name="location" defaultValue={client.location || ''} className="field-input" />
      </Field>
            <Field label="Lead Source">
              <CustomSelect
                name="leadSource"
                defaultValue={client.leadSource || ''}
                placeholder="Select..."
                options={[{ value: '', label: 'Select...' }, ...LEAD_SOURCES.map((s) => ({ value: s, label: s }))]}
              />
      </Field>
            <Field label="First Contact">
              <DatePicker name="firstContact" defaultValue={client.firstContact?.split('T')[0] || ''} className="field-input" />
      </Field>
            <Field label="Pipeline Stage">
              <CustomSelect
                name="pipelineStage"
                defaultValue={client.pipelineStage}
                options={PIPELINE_STAGES.map((s) => ({ value: s, label: statusLabel(s) }))}
              />
      </Field>
            <Field label="Status">
              <CustomSelect
                name="status"
                defaultValue={client.status}
                options={['lead', 'active', 'past', 'archived'].map((s) => ({ value: s, label: statusLabel(s) }))}
              />
      </Field>
            <Field label="Client Type">
              <CustomSelect
                name="clientCategory"
                defaultValue={client.clientCategory || ''}
                options={CATEGORY_OPTIONS}
              />
      </Field>
            {/* Free text with suggestions, not a locked list — see INDUSTRIES
                in lib/client-fields.ts. */}
            <Field label="Industry">
              <CustomSelect
                name="industry"
                defaultValue={client.industry || ''}
                placeholder="Select..."
                // A value typed in before this was a dropdown stays selectable
                // rather than silently blanking on the next save.
                options={[
                  { value: '', label: 'Select...' },
                  ...(client.industry && !INDUSTRIES.includes(client.industry) ? [{ value: client.industry, label: client.industry }] : []),
                  ...INDUSTRIES.map((i) => ({ value: i, label: i })),
                ]}
              />
      </Field>
            <Field label="Brand">
              <CustomSelect
                name="brand"
                defaultValue={client.brand || 'tui_media'}
                options={BRANDS.map((b) => ({ value: b.value as string, label: b.label as string }))}
              />
      </Field>
            <Field label="Monthly Retainer">
              <input
                name="monthlyRetainer"
                type="number"
                min="0"
                step="0.01"
                defaultValue={client.monthlyRetainer ?? ''}
                className="field-input"
                placeholder="e.g. 480 — leave blank if not a retainer"
              />
      </Field>
            <Field label="Shoots per month" hint="Used to calculate your shoot schedule">
              <input
                name="shootsPerMonth"
                type="number"
                min="1"
                max="4"
                defaultValue={client.shootsPerMonth ?? ''}
                className="field-input"
                placeholder="1–4 — retainer clients only"
              />
            </Field>
            <Field label="Videos per month" hint="The retainer target. No set amount means nothing is ever counted as owed">
              <CustomSelect
                name="videosPerMonth"
                defaultValue={client.videosOpenEnded ? 'open' : client.videosPerMonth ? String(client.videosPerMonth) : ''}
                placeholder="Not set"
                options={[
                  { value: '', label: 'Not set' },
                  { value: 'open', label: 'No set amount' },
                  ...Array.from({ length: Math.max(12, client.videosPerMonth ?? 0) }, (_, i) => ({ value: String(i + 1), label: String(i + 1) })),
                ]}
              />
            </Field>
            <Field label="Paid or volunteer" hint="Volunteer work shows as Volunteer instead of a dollar value">
              <CustomSelect
                name="isVolunteer"
                defaultValue={client.isVolunteer ? 'volunteer' : 'paid'}
                options={[
                  { value: 'paid', label: 'Paid' },
                  { value: 'volunteer', label: 'Volunteer (unpaid)' },
                ]}
              />
            </Field>
            <Field label="Retainer paused from" hint="First month nothing is owed. Clear it to resume">
              <CustomSelect
                name="retainerPausedFrom"
                defaultValue={client.retainerPausedFrom ?? ''}
                options={pausedMonthOptions(client.retainerPausedFrom)}
              />
            </Field>
          </div>

          {/* The application.
              These are the answers the site's form asks for before a call gets
              booked, and they were only ever landing in an inbox. Whether the
              lead is worth a call is decided on what's in here — what a
              customer is worth against what they'll spend, whether the person
              you're talking to can actually sign, and whether they could handle
              the work if it lands. */}
          <div className="pt-5" style={{ borderTop: '1px solid var(--bg-border)' }}>
            <div className="flex items-center gap-2 mb-1">
              <ClipboardList className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Application</h3>
            </div>
            <p className="text-xs mb-4" style={{ color: 'var(--text-tertiary)' }}>
              Answers from the form on the site land here. It no longer asks about customer value, ad spend, sign-off or capacity, so fill those in after a call.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label={APPLICATION_QUESTIONS.sells}>
                <input name="sells" defaultValue={client.sells || ''} className="field-input" />
              </Field>
              <Field label={APPLICATION_QUESTIONS.interest}>
                <CustomSelect name="interest" defaultValue={client.interest || ''} placeholder="Not answered" options={withCurrent(INTEREST_OPTIONS, client.interest)} />
              </Field>
              <Field label={APPLICATION_QUESTIONS.timeline}>
                <CustomSelect name="timeline" defaultValue={client.timeline || ''} placeholder="Not answered" options={withCurrent(START_OPTIONS, client.timeline)} />
              </Field>
              <Field label="What's a customer worth to you?">
                <CustomSelect
                  name="customerValueBand"
                  defaultValue={client.customerValueBand || bandFor(CUSTOMER_VALUE_OPTIONS, client.customerValue)}
                  placeholder="Not answered"
                  options={withCurrent(CUSTOMER_VALUE_OPTIONS, client.customerValueBand)}
                />
              </Field>
              <Field label="Monthly ad spend" hint="Paid direct to the platform">
                <CustomSelect
                  name="adSpendBand"
                  defaultValue={client.adSpendBand || bandFor(AD_SPEND_OPTIONS, client.adSpendBudget)}
                  placeholder="Not answered"
                  options={withCurrent(AD_SPEND_OPTIONS, client.adSpendBand)}
                />
              </Field>
              <Field label="Who signs this off?">
                <CustomSelect name="decisionMaker" defaultValue={client.decisionMaker || ''} placeholder="Not answered" options={withCurrent(DECISION_OPTIONS, client.decisionMaker)} />
              </Field>
              <Field label="Could you handle more work right now?" className="sm:col-span-2">
                <CustomSelect name="capacity" defaultValue={client.capacity || ''} placeholder="Not answered" options={withCurrent(CAPACITY_OPTIONS, client.capacity)} />
              </Field>
            </div>
          </div>

          {/* Pipeline Progress */}
          <div>
            <label className="field-label mb-3">Pipeline Progress</label>
            <div className="flex gap-1">
              {PIPELINE_STAGES.map((s, i) => (
                <div key={s} className="flex-1">
                  <div className="h-2 rounded-full" style={{ background: i <= pipelineIndex ? 'var(--accent)' : 'var(--bg-elevated)' }} />
                  <p className="text-2xs mt-1 text-center" style={{ color: i <= pipelineIndex ? 'var(--accent)' : 'var(--text-tertiary)' }}>
                    {statusLabel(s)}
                  </p>
                </div>
              ))}
            </div>
          </div>

          <input type="hidden" name="tags" value={tags.join(', ')} />
          <input type="hidden" name="notes" value={client.notes || ''} />

          {state?.error && (
            <div className="alert alert-danger">{state.error}</div>
          )}
          <div className="flex gap-3">
            <button type="submit" disabled={pending} className="btn-primary">{pending ? 'Saving...' : 'Save Changes'}</button>
          </div>
        </form>
        </>
      )}

      {tab === 'jobs' && (
        <div className="card-flush">
          {client.jobs.length === 0 ? (
            <div className="empty-state">
              <Briefcase className="w-10 h-10 empty-icon" />
              <p className="empty-title">No jobs yet</p>
              <p className="empty-description">Create a job to link it to this client.</p>
            </div>
          ) : (
            <table className="w-full">
              <thead>
                <tr>
                  <th className="table-header text-left">Job</th>
                  <th className="table-header text-left hidden sm:table-cell">Type</th>
                  <th className="table-header text-left hidden md:table-cell">Shoot Date</th>
                  <th className="table-header text-right hidden sm:table-cell">Value</th>
                  <th className="table-header text-right">Status</th>
                </tr>
              </thead>
              <tbody>
                {client.jobs.map((j) => (
                  <tr key={j.id} className="table-row">
                    <td className="px-4 py-3">
                      <Link href={`/dashboard/jobs/${j.id}`} className="text-sm font-medium row-link" style={{ color: 'var(--accent)' }}>{stripJobPrefix(j.name)}</Link>
                    </td>
                    <td className="px-4 py-3 hidden sm:table-cell">
                      {j.jobType && <span className="badge badge-muted">{statusLabel(j.jobType)}</span>}
                    </td>
                    <td className="px-4 py-3 hidden md:table-cell text-sm" style={{ color: 'var(--text-secondary)' }}>{formatDate(j.shootDate)}</td>
                    <td className="px-4 py-3 hidden sm:table-cell text-sm text-right" style={{ color: 'var(--text-primary)' }}>{j.quoteValue ? formatNZD(j.quoteValue) : '—'}</td>
                    <td className="px-4 py-3 text-right"><span className={`badge ${statusBadgeClass(j.status)}`}>{statusLabel(j.status)}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === 'documents' && (
        <div className="card">
          <div className="flex items-center justify-between mb-4">
            <p className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Client Documents</p>
            <Link href={`/dashboard/documents?clientId=${client.id}`} className="btn-primary btn-sm">
              <FileText className="w-3.5 h-3.5" /> All documents
            </Link>
          </div>
          {client.documents.length === 0 ? (
            <div className="empty-state">
              <FileText className="w-10 h-10 empty-icon" />
              <p className="empty-title">No documents yet</p>
              <p className="empty-description">Ask Tui to draft a contract for this client and it will appear here.</p>
            </div>
          ) : (
            <div className="space-y-2">
              {client.documents.map((d) => (
                <div key={d.id} className="flex items-center justify-between py-3 px-3 rounded-lg" style={{ background: 'var(--bg-elevated)' }}>
                  <div className="flex items-center gap-3">
                    <FileText className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                    <div>
                      <Link href={`/dashboard/documents/${d.id}`} className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{d.name}</Link>
                      <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>{d.docType} · {formatDate(d.updatedAt)}</p>
                    </div>
                  </div>
                  <Link href={`/dashboard/documents/${d.id}`} className="btn-icon">
                    <ExternalLink className="w-4 h-4" />
                  </Link>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'photos' && <ClientPhotos clientId={client.id} />}

      {tab === 'history' && (
        <div className="card">
          {client.activities.length === 0 ? (
            <div className="empty-state">
              <MessageSquare className="w-10 h-10 empty-icon" />
              <p className="empty-title">No history yet</p>
              <p className="empty-description">Activity will appear here as you work with this client.</p>
            </div>
          ) : (
            <div className="space-y-4">
              {client.activities.map((a) => (
                <div key={a.id} className="flex gap-3 py-3 rounded-lg px-2" style={{ marginBottom: '2px' }}>
                  <div className="w-2 h-2 rounded-full mt-2 shrink-0" style={{ background: 'var(--accent)' }} />
                  <div>
                    <p className="text-sm" style={{ color: 'var(--text-primary)' }}>{a.details || statusLabel(a.action)}</p>
                    <p className="text-xs mt-1" style={{ color: 'var(--text-tertiary)' }}>
                      {a.job?.name ? `${a.job.name} · ` : ''}{timeAgo(a.createdAt)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'notes' && (
        <form action={action} className="card space-y-4">
          <input type="hidden" name="clientId" value={client.id} />
          <input type="hidden" name="name" value={client.name} />
          <input type="hidden" name="contactPerson" value={client.contactPerson || ''} />
          <input type="hidden" name="status" value={client.status} />
          <input type="hidden" name="pipelineStage" value={client.pipelineStage} />
          <div>
            <Field label="Tags">
              <input name="tags" defaultValue={tags.join(', ')} className="field-input" placeholder="Wedding, Corporate, Referral..." />
            </Field>
            {tags.length > 0 && (
              <div className="flex flex-wrap gap-1 mt-2">
                {tags.map((t) => <span key={t} className="badge badge-accent">{t}</span>)}
              </div>
            )}
          </div>
          <Field label="Private Notes">
            <textarea name="notes" rows={6} defaultValue={client.notes || ''} className="field-input" placeholder="Notes about this client..." />
      </Field>
          <button type="submit" disabled={pending} className="btn-primary">{pending ? 'Saving...' : 'Save Notes'}</button>
        </form>
      )}

      {/* Delete */}
      <div className="pt-6 mt-4 flex flex-wrap gap-3">
        {/* A website enquiry that was a test run or spam. Keeps every automated
            email (follow-ups, shoot nudges) away from it. */}
        <button onClick={toggleTest} disabled={markingTest} className="btn-secondary">
          <Ban className="w-4 h-4" /> {client.isTest ? 'Not a test, a real client' : 'Mark as test or junk'}
        </button>
        <button onClick={handleDelete} disabled={deleting} className="btn-danger">
          <Trash2 className="w-4 h-4" /> {deleting ? 'Deleting...' : 'Delete Client'}
        </button>
      </div>
      <ConfirmSheet spec={confirmSpec} onClose={() => setConfirm(null)} />
    </div>
  )
}

// Not paused, then twelve months back to twelve ahead (plus the saved month if
// it falls outside that window), labelled "December 2026".
function pausedMonthOptions(current: string | null) {
  const now = new Date()
  const keys: string[] = []
  for (let i = -12; i <= 12; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() + i, 1)
    keys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`)
  }
  if (current && !keys.includes(current)) { keys.push(current); keys.sort() }
  const label = (k: string) => new Date(Number(k.slice(0, 4)), Number(k.slice(5, 7)) - 1, 1)
    .toLocaleDateString('en-NZ', { month: 'long', year: 'numeric' })
  return [{ value: '', label: 'Not paused' }, ...keys.map((k) => ({ value: k, label: label(k) }))]
}
