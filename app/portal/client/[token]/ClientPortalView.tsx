'use client'

import { createContext, useActionState, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { useRouter } from 'next/navigation'
import { approveDelivery, approveDeliveries, markViewedMany, markDownloaded, requestDeliverableRevision, recordDocumentView } from '@/app/actions/portal'
import { signDocumentByClient, submitDocumentFeedback } from '@/app/actions/documents'
import DocumentSheet, { longDate } from '@/components/DocumentSheet'
import { statusLabel, statusBadgeClass, formatDate, formatNZD, firstName } from '@/lib/format'
import Image from 'next/image'
import { Briefcase, FileText, ScrollText, ArrowUpRight, Film, Image as ImageIcon, File, Music, Download, ChevronDown, ChevronRight, ChevronLeft, X, Check, MessageSquare, PenLine, Archive, Plus, FileVideo, Play } from 'lucide-react'
import ConfirmSheet, { type ConfirmSpec } from '@/components/ConfirmSheet'
import CustomSelect from '@/components/CustomSelect'
import ContentProgress, { ArNextShoot, type PortalProgress } from './ContentProgress'
import { brandIdentity, type BrandIdentity } from '@/lib/brand'
import { ArCopyright, ArHeader } from '../../ArloRadfordChrome'

/* The client's brand (lib/brand.ts), for the cards deep in the tree. */
const BrandCtx = createContext<BrandIdentity>(brandIdentity(null))

// Who is using the portal. Everyone in a client's portal gets the same
// emailed link, so on that link the page asks which of them it is (once per
// browser, kept in localStorage) and every approval, download and revision is
// sent with that name. Signed in, the server already knows and nothing is
// asked. The server only accepts a name from the client's own people.
type Who = { who: string | null; ask: boolean; people: string[]; setWho: (name: string | null) => void }
const WhoCtx = createContext<Who>({ who: null, ask: false, people: [], setWho: () => {} })

const WHO_EVENT = 'portal-who-change'
const whoKey = (token: string) => `portal-who:${token}`
function readWho(token: string, people: string[]): string | null {
  try {
    const v = window.localStorage.getItem(whoKey(token))
    return v && people.includes(v) ? v : null
  } catch { return null }
}
function subscribeWho(cb: () => void) {
  window.addEventListener('storage', cb)
  window.addEventListener(WHO_EVENT, cb)
  return () => { window.removeEventListener('storage', cb); window.removeEventListener(WHO_EVENT, cb) }
}
function useWho(data: { portalToken: string; viewer?: string | null; people?: string[] }): Who {
  const people = data.people ?? []
  const ask = !data.viewer && people.length > 1
  const remembered = useSyncExternalStore(subscribeWho, () => (ask ? readWho(data.portalToken, people) : null), () => null)
  const who = data.viewer ?? (people.length === 1 ? people[0] : remembered)
  const setWho = (name: string | null) => {
    try {
      if (name) window.localStorage.setItem(whoKey(data.portalToken), name)
      else window.localStorage.removeItem(whoKey(data.portalToken))
    } catch { /* private mode: asked again next time */ }
    window.dispatchEvent(new Event(WHO_EVENT))
  }
  return { who, ask, people, setWho }
}

/** "Who's this?" on the shared link, or who it is once picked. */
function WhoPicker({ ar }: { ar: boolean }) {
  const { who, ask, people, setWho } = useContext(WhoCtx)
  const brand = useContext(BrandCtx)
  if (!ask) return null
  if (who) {
    return (
      <p className={`portal-who${ar ? ' is-ar' : ''}`}>
        Viewing as <strong>{who}</strong>
        <button type="button" className="portal-who-change" onClick={() => setWho(null)}>Not you?</button>
      </p>
    )
  }
  return (
    <div className={`portal-who${ar ? ' is-ar' : ''}`}>
      <p className="portal-who-q">Who&apos;s this? So {brand.shortName} knows who approved or asked for changes.</p>
      <div className="portal-who-people">
        {people.map((p) => (
          <button key={p} type="button" className="btn-secondary btn-sm" onClick={() => setWho(p)}>{p}</button>
        ))}
      </div>
    </div>
  )
}

type DeliveryFile = {
  id: string
  originalName: string
  fileUrl: string | null
  downloadUrl: string | null
  mimeType: string | null
  versionLabel: string
  deliveryStatus: string
  downloadEnabled: boolean
  // Photos only: the gallery's small preview, and the route that makes it.
  thumbUrl?: string | null
  thumbFallback?: string
  personalNote: string | null
  createdAt: string
  archivedAt: string | null
}

type Revision = {
  id: string
  round: number
  request: string
  status: string
  reply: string | null
  createdAt: string
  /** The video or photo the request is about. Null on older requests. */
  fileId: string | null
  fileName: string | null
  requestedBy: string | null
}

type Deliverable = {
  id: string
  title: string
  description: string | null
  completed: boolean
  revisionLimit: number
  revisionsUsed: number
  revisions: Revision[]
  deliveryFiles: DeliveryFile[]
}

type Job = {
  id: string
  name: string
  status: string
  jobType: string | null
  shootDate: string | null
  deliverables: Deliverable[]
}

type Document = {
  id: string
  name: string
  docType: string
  content: string | null
  updatedAt: string
}

type PortalProposal = {
  id: string
  token: string
  status: string
  total: number
  priceLabel: string | null
  sentAt: string | null
  respondedAt: string | null
  jobName: string
  shootDate: string | null
  lines: number
}

type PortalData = {
  client: { name: string; contactPerson: string | null; brand?: string | null }
  portalToken: string
  viewer?: string | null
  people?: string[]
  jobs: Job[]
  progress: PortalProgress | null
  proposals: PortalProposal[]
  documents: Document[]
  photos?: PortalPhoto[]
}

type PortalPhoto = { id: string; originalName: string; createdAt: string; url: string | null; downloadUrl: string | null; thumbUrl?: string | null; thumbFallback?: string; kind?: 'image' | 'video' | 'other'; mimeType?: string | null }

// The client's view of where a job is up to.
//
// The portal was rendering the internal pipeline status verbatim, so clients
// saw "Pre-production" and "Shoot Day" — scheduling states that describe how
// Tui Media organises its own week, not anything the client can act on. Worse,
// several of them came through statusBadgeClass in amber, which reads as a
// warning about their project when nothing is wrong.
//
// This collapses the pipeline into the four things a client actually cares
// about: is it booked, is it being made, does it need me, is it done. The one
// state that is genuinely about them — review — says so in words that ask.
const CLIENT_STATUS: Record<string, { label: string; badge: string }> = {
  enquiry:       { label: 'Getting started', badge: 'badge-muted' },
  discovery:     { label: 'Getting started', badge: 'badge-muted' },
  proposal:      { label: 'Getting started', badge: 'badge-muted' },
  negotiation:   { label: 'Getting started', badge: 'badge-muted' },
  contract:      { label: 'Getting started', badge: 'badge-muted' },
  booked:        { label: 'Booked', badge: 'badge-accent' },
  preproduction: { label: 'In production', badge: 'badge-accent' },
  shootday:      { label: 'In production', badge: 'badge-accent' },
  editing:       { label: 'In production', badge: 'badge-accent' },
  review:        { label: 'Ready for your review', badge: 'badge-warning' },
  approved:      { label: 'Approved', badge: 'badge-success' },
  live:          { label: 'Live', badge: 'badge-success' },
  delivered:     { label: 'Delivered', badge: 'badge-success' },
  handed_over:   { label: 'Delivered', badge: 'badge-success' },
  archived:      { label: 'Complete', badge: 'badge-muted' },
}

function clientStatus(status: string): { label: string; badge: string } {
  // An unmapped status must never fall through to the raw internal string —
  // that is exactly how "shootday" would reach a client.
  return CLIENT_STATUS[status] ?? { label: 'In progress', badge: 'badge-muted' }
}

function fileKind(mime: string | null, name: string): 'video' | 'image' | 'audio' | 'pdf' | 'vimeo' | 'other' {
  const lower = (name || '').toLowerCase()
  const m = (mime || '').toLowerCase()
  if (m.startsWith('video/')) return 'video'
  if (m.startsWith('image/')) return 'image'
  if (m.startsWith('audio/')) return 'audio'
  if (m === 'application/pdf' || lower.endsWith('.pdf')) return 'pdf'
  if (lower.endsWith('.mp4') || lower.endsWith('.mov') || lower.endsWith('.webm') || lower.endsWith('.m4v')) return 'video'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg') || lower.endsWith('.png') || lower.endsWith('.webp') || lower.endsWith('.gif') || lower.endsWith('.avif')) return 'image'
  if (lower.endsWith('.mp3') || lower.endsWith('.wav') || lower.endsWith('.m4a') || lower.endsWith('.aac')) return 'audio'
  return 'other'
}

/**
 * `headerActions` (the signed-in portal's Change password and Sign out) sit in
 * the Arlo Radford header. A Tui Media page renders them above the view
 * itself, as it always has.
 */
export default function ClientPortalView({ data, headerActions }: { data: PortalData; headerActions?: React.ReactNode }) {
  const [confirmSpec, setConfirm] = useState<ConfirmSpec | null>(null)
  const router = useRouter()
  const [expandedJob, setExpandedJob] = useState<string | null>(data.jobs[0]?.id || null)
  const id = brandIdentity(data.client.brand)
  // Arlo Radford clients get arloradford.nz's look in dark (../../arlo-radford.css):
  // the centred wordmark, a centred serif intro, sections under Gambetta
  // headings with the italic word, hairline rows in place of cards, and a
  // copyright line for a footer. Tui Media renders exactly as before.
  const ar = id.brand === 'arlo_radford'
  const whoState = useWho(data)
  const { who } = whoState
  // On the shared link before anyone has said who they are, greet the
  // business rather than guess it's the main contact.
  const name = (whoState.ask && !who ? '' : firstName(who ?? data.client.contactPerson)) || data.client.name

  // A section: Tui Media's icon-bubble head, or the site's centred heading.
  // A plain function, not a component: a component defined in render would
  // remount every card below it (and lose an open document) on each refresh.
  const section = ({ icon, title, arTitle, sub, children }: { icon: React.ReactNode; title: string; arTitle: React.ReactNode; sub?: string; children: React.ReactNode }) => ar ? (
    <section className="ar-section">
      <div className="ar-wrap">
        <div className="ar-section-head">
          <h2 className="ar-h2">{arTitle}</h2>
          {sub && <p className="ar-section-sub">{sub}</p>}
        </div>
        {children}
      </div>
    </section>
  ) : (
    <div>
      <div className="flex items-center gap-3 mb-4">
        <div className="stat-icon-bubble bubble-sm">
          {icon}
        </div>
        <div>
          <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>{title}</h2>
          {sub && <p className="text-xs mt-0.5" style={{ color: 'var(--text-tertiary)' }}>{sub}</p>}
        </div>
      </div>
      {children}
    </div>
  )

  // Mark any 'sent' files as viewed once the client opens the portal.
  useEffect(() => {
    // One call per job, so twelve new photos are one "viewed" email to Arlo.
    for (const job of data.jobs) {
      const fresh = job.deliverables.flatMap((d) => d.deliveryFiles).filter((f) => f.deliveryStatus === 'sent').map((f) => f.id)
      // Read straight from storage: on the first pass after hydration the
      // remembered name has not reached state yet.
      const viewer = data.viewer ?? ((data.people?.length ?? 0) > 1 ? readWho(data.portalToken, data.people ?? []) : null)
      if (fresh.length) markViewedMany(fresh, job.id, data.portalToken, viewer).catch(() => {})
    }
  }, [data])

  // Approving is the client saying "this is finished" — it belongs in a sheet
  // that looks like Tui Media, not a browser dialog stamped with the domain.
  function handleApprove(fileId: string, jobId: string) {
    setConfirm({
      title: 'Approve this delivery?',
      body: 'This lets us know you are happy with it and the work is signed off. If you would like changes instead, use Request a revision.',
      confirmLabel: 'Approve',
      onConfirm: async () => {
        await approveDelivery(fileId, jobId, data.portalToken, who)
        // Re-fetch the server component data in place — no full page flash.
        router.refresh()
      },
    })
  }

  // A deliverable's photos are signed off together, as the one set they are.
  function handleApproveSet(fileIds: string[], jobId: string) {
    setConfirm({
      title: fileIds.length === 1 ? 'Approve this photo?' : `Approve these ${fileIds.length} photos?`,
      body: 'This lets us know you are happy with them and the work is signed off. If you would like changes instead, use Request a revision.',
      confirmLabel: 'Approve',
      onConfirm: async () => {
        await approveDeliveries(fileIds, jobId, data.portalToken, who)
        router.refresh()
      },
    })
  }

  const proposalsBlock = data.proposals.length > 0 && section({
    icon: <ScrollText className="w-4 h-4" />,
    title: 'Proposals',
    arTitle: <>Your <em>{data.proposals.length === 1 ? 'proposal' : 'proposals'}</em></>,
    sub: data.proposals.some((p) => p.status === 'sent') ? 'Waiting on your answer' : `${data.proposals.length} proposal${data.proposals.length === 1 ? '' : 's'}`,
    children: (
      <>
        <div className={ar ? 'ar-rows' : 'space-y-2'}>
          {data.proposals.map((p) => {
            const waiting = p.status === 'sent'
            return (
              <a key={p.id} href={`/proposal/${p.token}`} className={`portal-proposal${waiting ? ' is-waiting' : ''}`}>
                <div className="min-w-0 flex-1">
                  <p className="portal-proposal-name">{p.jobName}</p>
                  <p className="portal-proposal-meta">
                    {waiting ? `Sent ${formatDate(p.sentAt)}` : `${statusLabel(p.status)} ${formatDate(p.respondedAt)}`}
                    {p.shootDate ? ` · Shoot ${formatDate(p.shootDate)}` : ''}
                  </p>
                </div>
                <div className="portal-proposal-right">
                  <span className="portal-proposal-total">{p.priceLabel ?? formatNZD(p.total)}</span>
                  {waiting
                    ? <span className="btn-primary btn-sm">Review <ArrowUpRight className="w-3.5 h-3.5" /></span>
                    : <span className={`badge ${statusBadgeClass(p.status)}`}>{statusLabel(p.status)}</span>}
                </div>
              </a>
            )
          })}
        </div>
        {id.invoiceNote && (
          ar
            ? <p className="ar-note">{id.invoiceNote}</p>
            : <p className="text-xs mt-3" style={{ color: 'var(--text-tertiary)' }}>{id.invoiceNote}</p>
        )}
      </>
    ),
  })

  const projectsBlock = section({
    icon: <Briefcase className="w-4 h-4" />,
    title: 'Your Projects',
    arTitle: <>Your <em>{data.jobs.length === 1 ? 'project' : 'projects'}</em></>,
    sub: `${data.jobs.length} project${data.jobs.length === 1 ? '' : 's'}`,
    children: data.jobs.length === 0 ? (
      ar ? (
        <div className="ar-rows">
          <p className="ar-body" style={{ padding: '28px 0', textAlign: 'center' }}>Nothing here yet. Your project will show up here once it begins.</p>
        </div>
      ) : (
        <div className="card text-center py-12">
          <Briefcase className="w-10 h-10 mx-auto mb-3" style={{ color: 'var(--text-tertiary)' }} />
          <p className="text-sm font-medium" style={{ color: 'var(--text-secondary)' }}>No active projects</p>
          <p className="text-xs mt-1" style={{ color: 'var(--text-tertiary)' }}>Your projects will appear here once they begin.</p>
        </div>
      )
    ) : (
      <div className={ar ? 'ar-rows' : 'space-y-3'}>
        {data.jobs.map((job) => {
          const isExpanded = expandedJob === job.id
          const allFiles = job.deliverables.flatMap((d) => d.deliveryFiles)
          return (
            <div key={job.id} className="card">
              <button
                onClick={() => setExpandedJob(isExpanded ? null : job.id)}
                className="flex items-center gap-3 w-full text-left"
                aria-expanded={isExpanded}
              >
                {!ar && (isExpanded ? (
                  <ChevronDown className="w-4 h-4 shrink-0" style={{ color: 'var(--text-tertiary)' }} />
                ) : (
                  <ChevronRight className="w-4 h-4 shrink-0" style={{ color: 'var(--text-tertiary)' }} />
                ))}
                <div className="flex-1 min-w-0">
                  <h3 className="portal-job-name text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>{job.name}</h3>
                  <div className={`flex items-center gap-2 ${ar ? 'gap-x-4 mt-2' : 'mt-1'} flex-wrap`}>
                    <span className={`badge ${clientStatus(job.status).badge}`}>{clientStatus(job.status).label}</span>
                    {job.jobType && <span className="badge badge-muted">{statusLabel(job.jobType)}</span>}
                    {job.shootDate && <span className={ar ? 'text-sm' : 'text-xs'} style={{ color: 'var(--text-tertiary)' }}>{formatDate(job.shootDate)}</span>}
                  </div>
                </div>
                {allFiles.length > 0 && (
                  <span className={`${ar ? 'text-sm' : 'text-xs'} shrink-0 whitespace-nowrap`} style={{ color: 'var(--text-tertiary)' }}>{allFiles.length} file{allFiles.length !== 1 ? 's' : ''}</span>
                )}
                {ar && <Plus className={`portal-job-toggle${isExpanded ? ' is-open' : ''}`} strokeWidth={1.25} aria-hidden="true" />}
              </button>

              {isExpanded && (
                <div className="portal-job-body mt-4 space-y-4" style={{ borderTop: '1px solid var(--bg-border)', paddingTop: '16px' }}>
                  {job.deliverables.length === 0 ? (
                    <p className="text-sm py-4 text-center" style={{ color: 'var(--text-tertiary)' }}>No deliverables uploaded yet.</p>
                  ) : (
                    job.deliverables.map((d) => {
                      // Raw files (uploaded as "Raw Files") sit in their own
                      // compact grid: nothing to approve or revise, and a
                      // shoot's worth of clips as full cards was a page you
                      // scrolled for a minute.
                      const cuts = d.deliveryFiles.filter((f) => !isRawFile(f))
                      const raw = d.deliveryFiles.filter(isRawFile)
                      return (
                      <div key={d.id} className={ar ? 'space-y-4 pt-2' : 'space-y-3'}>
                        <div className="flex items-center gap-2 flex-wrap">
                          {!ar && <Film className="w-4 h-4" style={{ color: 'var(--accent)' }} />}
                          <span className="portal-deliverable-title text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{d.title}</span>
                          {d.completed && <span className="badge badge-success">Complete</span>}
                          <span className={`${ar ? 'text-sm' : 'text-xs'} ml-auto`} style={{ color: 'var(--text-tertiary)' }}>
                            {Math.max(d.revisionLimit - d.revisionsUsed, 0)} of {d.revisionLimit} revision{d.revisionLimit !== 1 ? 's' : ''} remaining
                          </span>
                        </div>
                        {d.description && <p className={ar ? 'text-sm' : 'text-xs'} style={{ color: 'var(--text-secondary)' }}>{d.description}</p>}

                        {/* Photos show as one gallery with one Approve; videos and
                            everything else keep a card each. An archived photo
                            has nothing to show, so it keeps its card and notice. */}
                        {(() => {
                          const photos = cuts.filter(isGalleryPhoto)
                          const rest = cuts.filter((f) => !isGalleryPhoto(f))
                          return (
                            <>
                              {photos.length > 0 && <PhotoSetCard photos={photos} jobId={job.id} onApproveSet={handleApproveSet} />}
                              <FileCards files={rest} jobId={job.id} portalToken={data.portalToken} onApprove={handleApprove} />
                              {raw.length > 0 && <RawFilesCard files={raw} />}
                            </>
                          )
                        })()}

                        {d.deliveryFiles.length === 0 && (
                          <p className={`${ar ? 'text-sm' : 'text-xs'} py-2`} style={{ color: 'var(--text-tertiary)' }}>Files will appear here once uploaded.</p>
                        )}

                        {cuts.length > 0 && (
                          <RevisionPanel deliverable={{ ...d, deliveryFiles: cuts }} portalToken={data.portalToken} />
                        )}
                      </div>
                      )
                    })
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    ),
  })

  const documentsBlock = data.documents.length > 0 && section({
    icon: <FileText className="w-4 h-4" />,
    title: 'Your Documents',
    arTitle: <>The <em>paperwork</em></>,
    sub: `${data.documents.length} document${data.documents.length === 1 ? '' : 's'}`,
    children: (
      <div className={ar ? 'ar-rows' : 'space-y-2'}>
        {data.documents.map((doc) => (
          <DocumentCard key={doc.id} doc={doc} portalToken={data.portalToken} />
        ))}
      </div>
    ),
  })

  const photos = (data.photos ?? []).filter((p) => p.url)
  const photosBlock = photos.length > 0 && section({
    icon: <ImageIcon className="w-4 h-4" />,
    title: 'Your Photos',
    arTitle: <>The <em>photos</em></>,
    sub: `${photos.length} photo${photos.length === 1 ? '' : 's'}`,
    children: <PhotoGallery photos={photos} />,
  })

  if (ar) {
    return (
      <BrandCtx.Provider value={id}>
      <WhoCtx.Provider value={whoState}>
        <div className="ar-theme ar-dark">
          <ArHeader dark>{headerActions}</ArHeader>
          <main className="ar-main animate-fade-in">
            <div className="ar-intro">
              <p className="ar-eyebrow">Client portal</p>
              <h1 className="ar-h1">Kia ora, <em>{name}</em></h1>
              <p className="ar-lede">Everything for your project in one place: the films and photos as they come in, the paperwork, and where we&apos;re up to.</p>
              <WhoPicker ar />
            </div>

            {/* Proposals first: an open one is the only thing waiting on the client. */}
            {proposalsBlock}
            {data.progress?.nextShoot && (
              <section className="ar-section"><div className="ar-wrap"><ArNextShoot shoot={data.progress.nextShoot} /></div></section>
            )}
            {/* Monthly content only for a client on a retainer; a one-off
                shoot is fully said by the block above. */}
            {data.progress?.retainer && (
              <section className="ar-section"><div className="ar-wrap"><ContentProgress progress={data.progress} ar /></div></section>
            )}
            {projectsBlock}
            {photosBlock}
            {documentsBlock}
          </main>
          <ArCopyright />
          <ConfirmSheet spec={confirmSpec} onClose={() => setConfirm(null)} />
        </div>
      </WhoCtx.Provider>
      </BrandCtx.Provider>
    )
  }

  return (
    <BrandCtx.Provider value={id}>
    <WhoCtx.Provider value={whoState}>
    <div className="min-h-screen" style={{ background: 'var(--bg-base)' }}>
      <header className="py-5 px-6 flex items-center justify-center">
        <Image className="logo-light" src="/Primary_Black.svg" alt="Tui Media" width={130} height={27} />
        <Image className="logo-dark" src="/Primary_White.svg" alt="Tui Media" width={130} height={27} />
      </header>

      <div className="max-w-3xl mx-auto px-6 py-6 space-y-6 animate-fade-in">
        {/* Hero greeting */}
        <div className="py-2">
          <p className="text-xs mb-2" style={{ color: 'var(--text-tertiary)' }}>Client Portal</p>
          <h1 className="text-3xl md:text-4xl font-semibold" style={{ letterSpacing: '-0.03em', lineHeight: 1.1, color: 'var(--text-primary)' }}>
            Kia ora, {name}
          </h1>
          <p className="text-sm md:text-base mt-2 max-w-md" style={{ color: 'var(--text-secondary)' }}>
            View your projects, deliverables, and documents below.
          </p>
          <WhoPicker ar={false} />
        </div>

        {/* Proposals come first: an open one is the only thing on this page
            waiting on the client. */}
        {proposalsBlock}

        {data.progress && <ContentProgress progress={data.progress} />}

        {projectsBlock}

        {photosBlock}

        {documentsBlock}

        <div className="text-center pt-8 pb-4">
          <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>&copy; {new Date().getFullYear()} {id.displayName}</p>
        </div>

      <ConfirmSheet spec={confirmSpec} onClose={() => setConfirm(null)} />
      </div>
    </div>
    </WhoCtx.Provider>
    </BrandCtx.Provider>
  )
}

// A grid of the client's photos. Tapping one opens it full screen, with
// arrows (and the keyboard) to move through the set and a Download button
// that saves the original. Above the grid, Download all, and Select to pick
// the ones to save.
function PhotoGallery({ photos, compact = false }: { photos: PortalPhoto[]; compact?: boolean }) {
  // The raw files grid takes videos and anything else too, so it says "file".
  const noun = compact ? 'file' : 'photo'
  const [open, setOpen] = useState<number | null>(null)
  const [selecting, setSelecting] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [saving, setSaving] = useState<{ done: number; total: number } | null>(null)
  const current = open === null ? null : photos[open]

  useEffect(() => {
    if (open === null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(null)
      if (e.key === 'ArrowRight') setOpen((i) => (i === null ? i : (i + 1) % photos.length))
      if (e.key === 'ArrowLeft') setOpen((i) => (i === null ? i : (i - 1 + photos.length) % photos.length))
    }
    window.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev }
  }, [open, photos.length])

  function download(p: PortalPhoto) {
    // downloadUrl is presigned with Content-Disposition: attachment, so this
    // saves the original rather than opening it in the tab.
    const url = p.downloadUrl || p.url
    if (!url) return
    const a = document.createElement('a')
    a.href = url
    a.rel = 'noreferrer'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
  }

  // One file at a time with a short gap: browsers drop downloads fired in the
  // same tick, and Chrome asks once to allow several from the site. No zip:
  // a shoot is gigabytes, too much to build in a phone's memory or to push
  // through a serverless function.
  async function downloadMany(list: PortalPhoto[]) {
    if (saving || list.length === 0) return
    setSaving({ done: 0, total: list.length })
    for (let i = 0; i < list.length; i++) {
      download(list[i])
      setSaving({ done: i + 1, total: list.length })
      if (i < list.length - 1) await new Promise((r) => setTimeout(r, 700))
    }
    setTimeout(() => setSaving(null), 1500)
  }

  function toggle(id: string) {
    setPicked((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  }

  function stopSelecting() {
    setSelecting(false)
    setPicked(new Set())
  }

  const pickedPhotos = photos.filter((p) => picked.has(p.id))

  return (
    <>
      <div className="flex items-center gap-2 mb-2 flex-wrap">
        {saving ? (
          <span className="text-xs tabular-nums" style={{ color: 'var(--text-secondary)' }}>
            {saving.done < saving.total ? `Downloading ${saving.done} of ${saving.total}…` : `Downloaded ${saving.total} ${noun}${saving.total === 1 ? '' : 's'}`}
          </span>
        ) : selecting ? (
          // The count lives on the Download button; a "3 selected" label as
          // well pushed the row onto two lines on a phone.
          <button type="button" className="btn-ghost btn-xs" onClick={() => setPicked(picked.size === photos.length ? new Set() : new Set(photos.map((p) => p.id)))}>
            {picked.size === photos.length ? 'None' : 'All'}
          </button>
        ) : null}
        <div className="flex items-center gap-2 ml-auto">
          {selecting ? (
            <>
              <button type="button" className="btn-primary btn-xs" disabled={picked.size === 0 || !!saving} onClick={() => downloadMany(pickedPhotos)}>
                <Download className="w-3.5 h-3.5" /> Download{picked.size > 0 ? ` ${picked.size}` : ''}
              </button>
              <button type="button" className="btn-secondary btn-xs" onClick={stopSelecting}>Done</button>
            </>
          ) : (
            <>
              {photos.length > 1 && (
                <button type="button" className="btn-secondary btn-xs" onClick={() => setSelecting(true)}>
                  <Check className="w-3.5 h-3.5" /> Select
                </button>
              )}
              <button type="button" className="btn-secondary btn-xs" disabled={!!saving} onClick={() => downloadMany(photos)}>
                <Download className="w-3.5 h-3.5" /> {photos.length > 1 ? `Download all (${photos.length})` : 'Download'}
              </button>
            </>
          )}
        </div>
      </div>

      <div className={compact ? 'grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-1.5' : 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2'}>
        {photos.map((p, i) => {
          const on = picked.has(p.id)
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => (selecting ? toggle(p.id) : setOpen(i))}
              className={`relative overflow-hidden ${compact ? 'rounded-md' : 'rounded-lg'}`}
              style={{ aspectRatio: '1', background: 'var(--media-bg, #060D1A)', padding: 0, border: 0, cursor: selecting ? 'pointer' : 'zoom-in' }}
              aria-label={selecting ? `${on ? 'Deselect' : 'Select'} ${p.originalName}` : `Open ${p.originalName}`}
              aria-pressed={selecting ? on : undefined}
            >
              {p.kind === 'video' ? <VideoTile item={p} /> : p.kind === 'other' ? <OtherTile item={p} /> : <GalleryTile photo={p} />}
              {compact && (
                // Raw files are told apart by name, so it sits on the tile.
                <span
                  aria-hidden
                  className="truncate"
                  style={{ position: 'absolute', left: 0, right: 0, bottom: 0, padding: '14px 6px 4px', fontSize: 10, lineHeight: 1.2, color: '#fff', textAlign: 'left', background: 'linear-gradient(transparent, rgba(0,0,0,0.65))', pointerEvents: 'none' }}
                >
                  {p.originalName}
                </span>
              )}
              {selecting && (
                <>
                  <span
                    aria-hidden
                    style={{ position: 'absolute', inset: 0, borderRadius: 'inherit', boxShadow: on ? 'inset 0 0 0 3px var(--accent, #3B82F6)' : 'none', background: on ? 'rgba(0,0,0,0.18)' : 'rgba(0,0,0,0.05)' }}
                  />
                  <span
                    aria-hidden
                    className="flex items-center justify-center"
                    style={{ position: 'absolute', top: 8, right: 8, width: 24, height: 24, borderRadius: 999, background: on ? 'var(--accent, #3B82F6)' : 'rgba(0,0,0,0.35)', border: on ? 'none' : '2px solid rgba(255,255,255,0.9)', color: '#fff' }}
                  >
                    {on && <Check className="w-3.5 h-3.5" strokeWidth={3} />}
                  </span>
                </>
              )}
            </button>
          )
        })}
      </div>

      {/* Portaled to <body>: the portal's .card has contain: layout, which
          makes it the box a position: fixed child is placed in. Rendered
          inside it, the viewer sat at the card's top, mostly off screen,
          so tapping a photo looked like it did nothing. */}
      {current && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setOpen(null)}
          style={{ position: 'fixed', inset: 0, zIndex: 100, background: 'rgba(0,0,0,0.92)', display: 'flex', flexDirection: 'column' }}
        >
          <div className="flex items-center gap-2 px-4 py-3" onClick={(e) => e.stopPropagation()} style={{ color: '#fff' }}>
            <span className="text-sm tabular-nums" style={{ opacity: 0.7 }}>{open! + 1} / {photos.length}</span>
            {compact && <span className="text-sm truncate min-w-0" style={{ opacity: 0.85 }}>{current.originalName}</span>}
            <button type="button" onClick={() => download(current)} className="ml-auto flex items-center gap-1.5 text-sm rounded-md px-3 py-1.5" style={{ background: 'rgba(255,255,255,0.14)', color: '#fff' }}>
              <Download className="w-4 h-4" /> Download
            </button>
            <button type="button" onClick={() => setOpen(null)} aria-label="Close" className="rounded-md p-1.5" style={{ background: 'rgba(255,255,255,0.14)', color: '#fff' }}>
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex-1 relative flex items-center justify-center px-2 pb-4" style={{ minHeight: 0 }}>
            {/* The full-size file can take a while; the preview sits behind it
                until it lands, so the screen is never empty. */}
            {current.kind === 'video' ? (
              <video
                key={current.id}
                src={current.url!}
                poster={current.thumbUrl ?? undefined}
                controls
                autoPlay
                playsInline
                onClick={(e) => e.stopPropagation()}
                style={{ maxWidth: '100%', maxHeight: '100%', background: '#000' }}
              />
            ) : current.kind === 'other' ? (
              <div onClick={(e) => e.stopPropagation()} className="flex flex-col items-center gap-3 text-center px-6" style={{ color: '#fff' }}>
                <File className="w-10 h-10" style={{ opacity: 0.7 }} />
                <p className="text-sm" style={{ wordBreak: 'break-all' }}>{current.originalName}</p>
                <p className="text-xs" style={{ opacity: 0.6 }}>No preview for this kind of file. Download it to open it.</p>
              </div>
            ) : (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img key={current.id} src={current.url!} alt={current.originalName} onClick={(e) => e.stopPropagation()} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', backgroundImage: current.thumbUrl ? `url("${current.thumbUrl}")` : undefined, backgroundSize: 'contain', backgroundPosition: 'center', backgroundRepeat: 'no-repeat' }} />
              </>
            )}
            {photos.length > 1 && (
              <>
                <button type="button" aria-label={`Previous ${noun}`} onClick={(e) => { e.stopPropagation(); setOpen((open! - 1 + photos.length) % photos.length) }} className="absolute left-2 rounded-full p-2" style={{ background: 'rgba(0,0,0,0.5)', color: '#fff' }}>
                  <ChevronLeft className="w-5 h-5" />
                </button>
                <button type="button" aria-label={`Next ${noun}`} onClick={(e) => { e.stopPropagation(); setOpen((open! + 1) % photos.length) }} className="absolute right-2 rounded-full p-2" style={{ background: 'rgba(0,0,0,0.5)', color: '#fff' }}>
                  <ChevronRight className="w-5 h-5" />
                </button>
              </>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}

// One grid tile. It shows the ~640px preview (lib/thumbs.ts), never the
// delivered file: a tile per full-size camera JPEG is gigabytes for a shoot,
// and a big set sat as empty squares while it downloaded. If the preview
// isn't in R2 yet, the fallback route makes it; if that fails too, the
// original. Absolutely positioned, because Safari can give a percentage
// height inside an aspect-ratio button no height at all.
function GalleryTile({ photo }: { photo: PortalPhoto }) {
  const chain = [photo.thumbUrl, photo.thumbFallback, photo.url].filter((u): u is string => !!u)
  const [step, setStep] = useState(0)
  const ref = useRef<HTMLImageElement>(null)
  const next = () => setStep((i) => (i + 1 < chain.length ? i + 1 : i))
  // The portal is server-rendered, so a tile can fail before React is there
  // to hear its error event, and stay a broken image for good. Check once on
  // mount for an image that has already finished without any pixels.
  useEffect(() => {
    const img = ref.current
    if (img && img.complete && img.naturalWidth === 0 && img.getAttribute('src')) next()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step])
  const src = chain[step]
  if (!src) return null
  // Plain <img>: the client's own file on R2, not for the optimiser.
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={ref}
      src={src}
      // The button around it is labelled; alt text here only ever showed up
      // as a filename printed over a tile that hadn't loaded.
      alt=""
      loading="lazy"
      decoding="async"
      onError={next}
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
    />
  )
}

// A video in the raw files grid. Its poster frame when there is one (made at
// upload, lib/video-poster.ts). Older uploads have none, so the tile loads the
// video's opening frame, but only once it is near the screen: sixty clips all
// fetching at once was most of why a big portal crawled.
function VideoTile({ item }: { item: PortalPhoto }) {
  const ref = useRef<HTMLSpanElement>(null)
  const near = useNearViewport(ref)
  const [posterFailed, setPosterFailed] = useState(false)
  const fill: React.CSSProperties = { position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', display: 'block' }
  return (
    <span ref={ref} style={{ position: 'absolute', inset: 0 }}>
      {item.thumbUrl && !posterFailed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={item.thumbUrl} alt="" loading="lazy" decoding="async" onError={() => setPosterFailed(true)} style={fill} />
      ) : near && item.url ? (
        <video src={`${item.url}#t=0.5`} muted playsInline preload="metadata" style={{ ...fill, pointerEvents: 'none' }} />
      ) : null}
      <span aria-hidden className="flex items-center justify-center" style={{ position: 'absolute', top: 6, left: 6, width: 22, height: 22, borderRadius: 999, background: 'rgba(0,0,0,0.5)', color: '#fff' }}>
        <Play className="w-3 h-3" fill="currentColor" />
      </span>
    </span>
  )
}

// Anything that isn't a photo or a video (a camera RAW, a WAV, a project
// file): its type, big, so the grid still reads at a glance.
function OtherTile({ item }: { item: PortalPhoto }) {
  const ext = (item.originalName.split('.').pop() || '').toUpperCase().slice(0, 5)
  return (
    <span className="flex flex-col items-center justify-center gap-1" style={{ position: 'absolute', inset: 0, color: 'rgba(255,255,255,0.75)', paddingBottom: 12 }}>
      <File className="w-5 h-5" />
      {ext && <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.04em' }}>{ext}</span>}
    </span>
  )
}

// True once the element is within a screen or so of the viewport. Media
// below the fold waits until the client scrolls toward it.
function useNearViewport(ref: React.RefObject<Element | null>) {
  const [near, setNear] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || near) return
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setNear(true); io.disconnect() }
    }, { rootMargin: '600px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [ref, near])
  return near
}

function isRawFile(f: DeliveryFile) {
  return f.versionLabel === 'raw_files'
}

// A deliverable's raw files: a tight grid of small tiles that opens into the
// same full-screen viewer as the photos (videos play there), with Select and
// Download all. No Approve: raw footage is handed over, not signed off.
function RawFilesCard({ files }: { files: DeliveryFile[] }) {
  const brand = useContext(BrandCtx)
  const live = files.filter((f) => !f.archivedAt && f.fileUrl)
  const archived = files.length - live.length
  const notes = [...new Set(files.map((f) => f.personalNote).filter((n): n is string => !!n))]
  const newest = files.reduce((a, b) => (a.createdAt > b.createdAt ? a : b))
  const items: PortalPhoto[] = live.map((f) => {
    const k = fileKind(f.mimeType, f.originalName)
    return {
      id: f.id,
      originalName: f.originalName,
      createdAt: f.createdAt,
      url: f.fileUrl,
      downloadUrl: f.downloadUrl,
      thumbUrl: f.thumbUrl,
      thumbFallback: f.thumbFallback,
      mimeType: f.mimeType,
      kind: k === 'image' ? 'image' : k === 'video' ? 'video' : 'other',
    }
  })
  return (
    <div className="box-inset-lg">
      <div className="flex items-center gap-2 mb-3 flex-wrap">
        <FileVideo className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
        <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{files.length} raw file{files.length === 1 ? '' : 's'}</span>
        <span className={`badge ${statusBadgeClass('raw_files')}`}>{statusLabel('raw_files')}</span>
        <span className="text-xs ml-auto" style={{ color: 'var(--text-tertiary)' }}>{formatDate(newest.createdAt)}</span>
      </div>

      {items.length > 0 && (
        <div className="mb-3">
          <PhotoGallery photos={items} compact />
        </div>
      )}

      {archived > 0 && (
        <div className="rounded-lg p-3 mb-3 flex items-center gap-3" style={{ background: 'var(--bg-surface)' }}>
          <Archive className="w-5 h-5 shrink-0" style={{ color: 'var(--text-tertiary)' }} />
          <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
            {archived === files.length ? 'These files have' : `${archived} of these files have`} been archived. Get in touch and we&apos;ll send them again.
          </p>
        </div>
      )}

      {notes.map((n) => (
        <div key={n} className="p-3 rounded-lg mb-3" style={{ background: 'var(--bg-surface)' }}>
          <p className="label mb-1">Note from {brand.shortName}</p>
          <p className="text-sm" style={{ color: 'var(--text-primary)' }}>{n}</p>
        </div>
      ))}

      <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>Straight from the camera, before any edit or grade. Tap one to preview it.</p>
    </div>
  )
}

// The cards for a deliverable's videos and other files. Past a handful, the
// rest wait behind Show all, so a deliverable with sixty clips doesn't make
// the client scroll past sixty players to reach the next one.
const CARDS_SHOWN = 4
function FileCards({ files, jobId, portalToken, onApprove }: { files: DeliveryFile[]; jobId: string; portalToken: string; onApprove: (fileId: string, jobId: string) => void }) {
  const [all, setAll] = useState(false)
  if (files.length === 0) return null
  // Anything still waiting on the client goes first, then newest first.
  const sorted = files.length > CARDS_SHOWN
    ? [...files].sort((a, b) => {
        const wa = a.deliveryStatus === 'sent' || a.deliveryStatus === 'viewed' ? 0 : 1
        const wb = b.deliveryStatus === 'sent' || b.deliveryStatus === 'viewed' ? 0 : 1
        return wa - wb || b.createdAt.localeCompare(a.createdAt)
      })
    : files
  const shown = all ? sorted : sorted.slice(0, CARDS_SHOWN)
  return (
    <>
      {shown.map((f) => (
        <FileCard key={f.id} file={f} jobId={jobId} portalToken={portalToken} onApprove={onApprove} />
      ))}
      {files.length > CARDS_SHOWN && (
        <button type="button" onClick={() => setAll((v) => !v)} className="btn-secondary btn-sm w-full justify-center">
          {all ? 'Show fewer' : `Show all ${files.length} files`}
        </button>
      )}
    </>
  )
}

function isGalleryPhoto(f: DeliveryFile) {
  return !f.archivedAt && !!f.fileUrl && !f.fileUrl.includes('vimeo') && fileKind(f.mimeType, f.originalName) === 'image'
}

// A deliverable's photos as one set: a gallery that opens full screen (with
// a Download on each), and one Approve for the lot. They used to arrive as a
// full-width card per photo, each with its own Approve, like the videos.
function PhotoSetCard({ photos, jobId, onApproveSet }: { photos: DeliveryFile[]; jobId: string; onApproveSet: (fileIds: string[], jobId: string) => void }) {
  const brand = useContext(BrandCtx)
  const waiting = photos.filter((p) => p.deliveryStatus === 'sent' || p.deliveryStatus === 'viewed')
  const allApproved = photos.every((p) => p.deliveryStatus === 'approved')
  const versions = [...new Set(photos.map((p) => p.versionLabel))]
  const notes = [...new Set(photos.map((p) => p.personalNote).filter((n): n is string => !!n))]
  const newest = photos.reduce((a, b) => (a.createdAt > b.createdAt ? a : b))
  return (
    <div className="box-inset-lg">
      <div className="flex items-center gap-2 mb-3 flex-wrap">
        <KindIcon kind="image" />
        <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{photos.length} photo{photos.length === 1 ? '' : 's'}</span>
        {versions.map((v) => <span key={v} className={`badge ${statusBadgeClass(v)}`}>{statusLabel(v)}</span>)}
        {allApproved && <span className={`badge ${statusBadgeClass('approved')}`}>{statusLabel('approved')}</span>}
        <span className="text-xs ml-auto" style={{ color: 'var(--text-tertiary)' }}>{formatDate(newest.createdAt)}</span>
      </div>

      <div className="mb-3">
        <PhotoGallery photos={photos.map((p) => ({ id: p.id, originalName: p.originalName, createdAt: p.createdAt, url: p.fileUrl, downloadUrl: p.downloadUrl, thumbUrl: p.thumbUrl, thumbFallback: p.thumbFallback }))} />
      </div>

      {notes.map((n) => (
        <div key={n} className="p-3 rounded-lg mb-3" style={{ background: 'var(--bg-surface)' }}>
          <p className="label mb-1">Note from {brand.shortName}</p>
          <p className="text-sm" style={{ color: 'var(--text-primary)' }}>{n}</p>
        </div>
      ))}

      <div className="flex gap-2 flex-wrap items-center">
        <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>Tap a photo to see it full size.</p>
        {waiting.length > 0 && (
          <button onClick={() => onApproveSet(waiting.map((p) => p.id), jobId)} className="btn-primary btn-sm ml-auto">
            <Check className="w-3.5 h-3.5" /> {waiting.length === photos.length && photos.length > 1 ? 'Approve all' : 'Approve'}
          </button>
        )}
      </div>
    </div>
  )
}

function FileCard({ file, jobId, portalToken, onApprove }: { file: DeliveryFile; jobId: string; portalToken: string; onApprove: (fileId: string, jobId: string) => void }) {
  const kind = file.fileUrl && file.fileUrl.includes('vimeo') ? 'vimeo' : fileKind(file.mimeType, file.originalName)
  const router = useRouter()
  const brand = useContext(BrandCtx)
  const canApprove = file.deliveryStatus === 'sent' || file.deliveryStatus === 'viewed'
  const { who } = useContext(WhoCtx)

  function handleDownload() {
    // downloadUrl is a presigned R2 URL with Content-Disposition: attachment, so
    // the browser saves the file natively. Navigating to it streams straight to
    // disk — no fetch()/blob(), which used to buffer multi-GB videos in memory
    // and stall phones.
    const url = file.downloadUrl || file.fileUrl
    if (!url) return
    const a = document.createElement('a')
    a.href = url
    a.rel = 'noreferrer'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    markDownloaded(file.id, jobId, portalToken, who).then((r) => { if (r && r.approved) router.refresh() }).catch(() => {})
  }

  return (
    <div className="box-inset-lg">
      <div className="flex items-center gap-2 mb-3 flex-wrap">
        <KindIcon kind={kind} />
        <span className="text-sm font-medium truncate" style={{ color: 'var(--text-primary)', maxWidth: 240 }}>{file.originalName}</span>
        <span className={`badge ${statusBadgeClass(file.versionLabel)}`}>{statusLabel(file.versionLabel)}</span>
        <span className={`badge ${statusBadgeClass(file.deliveryStatus)}`}>{statusLabel(file.deliveryStatus)}</span>
        <span className="text-xs ml-auto" style={{ color: 'var(--text-tertiary)' }}>{formatDate(file.createdAt)}</span>
      </div>

      {/* Archived — the R2 object was swept by /api/storage/retention, so
          there is nothing to play or download. Say so plainly rather than
          rendering a player that spins on a dead URL. */}
      {file.archivedAt && (
        <div className="rounded-lg p-4 mb-3 flex items-center gap-3" style={{ background: 'var(--bg-surface)' }}>
          <Archive className="w-6 h-6 shrink-0" style={{ color: 'var(--text-tertiary)' }} />
          <div className="flex-1">
            <p className="text-sm" style={{ color: 'var(--text-primary)' }}>This file has been archived</p>
            <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>Delivered files stay available for two months. Get in touch and we&apos;ll send it again.</p>
          </div>
        </div>
      )}

      {/* Preview */}
      {file.fileUrl && kind === 'vimeo' && (
        <div className="media-band">
          <div className="relative w-full" style={{ paddingBottom: '56.25%' }}>
            <iframe
              src={file.fileUrl.replace('vimeo.com/', 'player.vimeo.com/video/')}
              className="absolute inset-0 w-full h-full"
              allow="autoplay; fullscreen; picture-in-picture"
              allowFullScreen
            />
          </div>
        </div>
      )}
      {file.fileUrl && kind === 'video' && (
        <div className="media-band">
          {/* playsInline is the whole ballgame on iOS: without it Safari yanks
              the client out of the page into its own fullscreen player the
              moment they hit play, and they land back on a scroll position
              that is not where they left. preload="metadata" pulls the first
              frame so the player shows the video rather than a black rectangle
              — the closest thing to a poster frame without storing one. */}
          <AdaptiveVideo src={file.fileUrl} type={file.mimeType} poster={file.thumbUrl ?? null} />
        </div>
      )}
      {file.fileUrl && kind === 'image' && (
        <a href={file.fileUrl} target="_blank" rel="noreferrer" className="media-band">
          {/* Deliberately a plain <img>, not next/image. This is the client's
              delivered file on R2: routing it through the image optimiser
              would re-encode the very thing they came to look at, and spend a
              transform from the plan's quota, for a photo that is already
              sized and already on a CDN. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={file.fileUrl} alt={file.originalName} className="w-full" style={{ maxHeight: '70vh', objectFit: 'contain', background: 'var(--media-bg, #060D1A)', display: 'block' }} />
        </a>
      )}
      {file.fileUrl && kind === 'pdf' && (
        <div className="media-band">
          <iframe src={file.fileUrl} className="w-full" style={{ height: '70vh', background: 'var(--media-bg, #060D1A)', border: 0, display: 'block' }} />
        </div>
      )}
      {file.fileUrl && kind === 'audio' && (
        <audio controls className="w-full mb-3">
          <source src={file.fileUrl} type={file.mimeType || undefined} />
        </audio>
      )}
      {file.fileUrl && kind === 'other' && (
        <div className="rounded-lg p-4 mb-3 flex items-center gap-3" style={{ background: 'var(--bg-surface)' }}>
          <File className="w-6 h-6" style={{ color: 'var(--text-tertiary)' }} />
          <div className="flex-1">
            <p className="text-sm" style={{ color: 'var(--text-primary)' }}>{file.originalName}</p>
            <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>Preview not available — use the download button to open this file.</p>
          </div>
        </div>
      )}

      {file.personalNote && (
        <div className="p-3 rounded-lg mb-3" style={{ background: 'var(--bg-surface)' }}>
          <p className="label mb-1">Note from {brand.shortName}</p>
          <p className="text-sm" style={{ color: 'var(--text-primary)' }}>{file.personalNote}</p>
        </div>
      )}

      <div className="flex gap-2 flex-wrap">
        {(file.downloadUrl || file.fileUrl) && (
          <button onClick={handleDownload} className="btn-secondary btn-sm">
            <Download className="w-3.5 h-3.5" /> Download
          </button>
        )}
        {canApprove && kind === 'video' && (file.downloadUrl || file.fileUrl) && (
          <p className="text-xs w-full" style={{ color: 'var(--text-tertiary)' }}>
            Downloading this video counts as approving it. Want changes first? Request a revision instead.
          </p>
        )}
        {canApprove && (
          <button onClick={() => onApprove(file.id, jobId)} className="btn-primary btn-sm">
            <Check className="w-3.5 h-3.5" /> Approve
          </button>
        )}
      </div>
    </div>
  )
}

// The player takes the video's own shape: 16:9, 9:16 for Reels and TikTok,
// 4:5, 1:1, whatever was exported. It used to be a full-width box capped at
// 70vh, so a vertical video sat as a thin strip between two wide black bars.
// The real ratio is only known once the metadata loads, so it starts at 16:9
// and settles on the file's own; preload="metadata" makes that near instant.
//
// The player only goes in once it is near the screen. Every <video> on the
// page used to start fetching as the portal opened, so a job with dozens of
// videos had the browser pulling dozens of files before the client had
// scrolled at all. With a poster frame (made at upload), the player shows it
// and fetches nothing until play; its shape comes from the poster.
function AdaptiveVideo({ src, type, poster }: { src: string; type: string | null; poster?: string | null }) {
  const [ratio, setRatio] = useState(16 / 9)
  const ref = useRef<HTMLDivElement>(null)
  const near = useNearViewport(ref)
  useEffect(() => {
    if (!poster) return
    const img = new window.Image()
    img.onload = () => { if (img.naturalWidth && img.naturalHeight) setRatio(img.naturalWidth / img.naturalHeight) }
    img.src = poster
  }, [poster])
  return (
    <div ref={ref} className="media-frame" style={{ '--ratio': ratio } as React.CSSProperties}>
      {/* playsInline is the whole ballgame on iOS: without it Safari yanks
          the client out of the page into its own fullscreen player the
          moment they hit play, and they land back on a scroll position
          that is not where they left. preload="metadata" pulls the first
          frame so the player shows the video rather than a black rectangle
          when there is no stored poster. */}
      {near && (
      <video
        controls
        playsInline
        preload={poster ? 'none' : 'metadata'}
        poster={poster ?? undefined}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget
          if (v.videoWidth && v.videoHeight) setRatio(v.videoWidth / v.videoHeight)
        }}
      >
        {/* #t=0.1 makes Safari fetch and paint the opening frame as the
            poster; with metadata alone it leaves the player black. */}
        <source src={poster || src.includes('#') ? src : `${src}#t=0.1`} type={type || undefined} />
      </video>
      )}
    </div>
  )
}

function RevisionPanel({ deliverable, portalToken }: { deliverable: Deliverable; portalToken: string }) {
  const brand = useContext(BrandCtx)
  const [open, setOpen] = useState(false)
  const [state, action, pending] = useActionState(requestDeliverableRevision, undefined)
  const { who, ask, people, setWho } = useContext(WhoCtx)
  const used = deliverable.revisionsUsed
  const limit = deliverable.revisionLimit
  const remaining = Math.max(limit - used, 0)
  const allApproved = deliverable.deliveryFiles.length > 0 && deliverable.deliveryFiles.every((f) => f.deliveryStatus === 'approved')
  // Newest first, and not files already approved: feedback on an approved cut
  // is a new job, not a revision. Falls back to every file if all are.
  const live = deliverable.deliveryFiles.filter((f) => !f.archivedAt)
  const unapproved = live.filter((f) => f.deliveryStatus !== 'approved')
  const reviewable = [...(unapproved.length ? unapproved : live)].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const [fileId, setFileId] = useState(reviewable[0]?.id ?? '')

  // Collapse the form once the action succeeds. Compared against the previous
  // result during render rather than in an effect, which painted the still-open
  // form for a frame and tripped react-hooks/set-state-in-effect.
  const [lastState, setLastState] = useState(state)
  if (state !== lastState) {
    setLastState(state)
    if (state?.success) setOpen(false)
  }

  return (
    <div className="portal-revisions rounded-lg p-4" style={{ background: 'var(--bg-elevated)' }}>
      {deliverable.revisions.length > 0 && (
        <div className="space-y-2 mb-3">
          <p className="label">Revision history</p>
          {deliverable.revisions.map((r) => (
            <div key={r.id} className="rounded-md p-3" style={{ background: 'var(--bg-surface)' }}>
              <div className="flex items-center gap-2 mb-1">
                <span className="badge badge-muted">Round {r.round}</span>
                <span className={`badge ${statusBadgeClass(r.status)}`}>{statusLabel(r.status)}</span>
                <span className="text-xs ml-auto" style={{ color: 'var(--text-tertiary)' }}>{formatDate(r.createdAt)}</span>
              </div>
              {(r.fileName || r.requestedBy) && (
                <p className="revision-about">
                  {r.fileName && <><FileVideo className="w-3.5 h-3.5 shrink-0" /><span className="truncate">{r.fileName}</span></>}
                  {r.requestedBy && <span className="revision-by">{r.fileName ? '· ' : ''}from {r.requestedBy}</span>}
                </p>
              )}
              <p className="text-sm whitespace-pre-wrap" style={{ color: 'var(--text-primary)' }}>{r.request}</p>
              {r.reply && (
                <div className="mt-2 p-2.5 rounded-md" style={{ background: 'var(--bg-elevated)' }}>
                  <p className="label mb-1">Reply from {brand.shortName}</p>
                  <p className="text-sm whitespace-pre-wrap" style={{ color: 'var(--text-primary)' }}>{r.reply}</p>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {allApproved ? (
        <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>This deliverable has been approved — no further revisions needed.</p>
      ) : remaining === 0 ? (
        <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>You&apos;ve used all {limit} included revision{limit !== 1 ? 's' : ''} for this deliverable. Get in touch if you need more.</p>
      ) : !open ? (
        <button onClick={() => setOpen(true)} className="btn-secondary btn-sm">
          <MessageSquare className="w-3.5 h-3.5" /> Request changes
        </button>
      ) : (
        <form action={action} className="space-y-3">
          <input type="hidden" name="deliverableId" value={deliverable.id} />
          <input type="hidden" name="portalToken" value={portalToken} />
          <input type="hidden" name="fileId" value={fileId} />
          <input type="hidden" name="who" value={who ?? ''} />
          {/* The link is shared by everyone at the client, so say who this
              is from. Picking here also sets it for the rest of the page. */}
          {ask && (
            <div>
              <label className="label mb-2 block">Who&apos;s asking?</label>
              <CustomSelect
                value={who ?? ''}
                onChange={(v) => setWho(v || null)}
                placeholder="Choose your name"
                options={people.map((p) => ({ value: p, label: p }))}
              />
            </div>
          )}
          {/* Which file the feedback is about. With one file there is
              nothing to choose; with a first cut and a revised cut both up,
              "lower the music" means nothing until it says which. */}
          {reviewable.length === 1 && (
            <p className="revision-about"><FileVideo className="w-3.5 h-3.5 shrink-0" /><span className="truncate">{reviewable[0].originalName}</span></p>
          )}
          {reviewable.length > 1 && (
            <div>
              <label className="label mb-2 block">Which one is this about?</label>
              <CustomSelect
                value={fileId}
                onChange={setFileId}
                options={reviewable.map((f) => ({ value: f.id, label: `${f.originalName}${f.versionLabel ? ` (${statusLabel(f.versionLabel)})` : ''}` }))}
              />
            </div>
          )}
          <div>
            <label className="label mb-2 block">Round {used + 1} feedback</label>
            <textarea
              name="request"
              rows={4}
              required
              className="field-input w-full"
              placeholder="Describe the changes you'd like (e.g. trim the intro, swap shot at 0:42, lower the music...)"
            />
          </div>
          {state?.error && <p className="text-sm" style={{ color: 'var(--danger)' }}>{state.error}</p>}
          <div className="flex gap-2">
            <button type="submit" disabled={pending || (ask && !who)} className="btn-primary btn-sm">
              {pending ? 'Sending...' : 'Send feedback'}
            </button>
            <button type="button" onClick={() => setOpen(false)} className="btn-secondary btn-sm">Cancel</button>
          </div>
        </form>
      )}
    </div>
  )
}

function DocumentCard({ doc, portalToken }: { doc: Document; portalToken: string }) {
  const router = useRouter()
  const brand = useContext(BrandCtx)
  const [expanded, setExpanded] = useState(false)
  // Opening a document is what Arlo sees as "Opened" on the document page.
  // Recorded once per visit; the server ignores his own views.
  const viewRecorded = useRef(false)
  useEffect(() => {
    if (!expanded || viewRecorded.current) return
    viewRecorded.current = true
    void recordDocumentView(doc.id, portalToken)
  }, [expanded, doc.id, portalToken])
  const [generating, setGenerating] = useState(false)
  const [signatureInput, setSignatureInput] = useState('')
  const [signState, signAction, signPending] = useActionState(signDocumentByClient, undefined)
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const [feedbackInput, setFeedbackInput] = useState('')
  const [fbState, fbAction, fbPending] = useActionState(submitDocumentFeedback, undefined)

  // Reset the form during render when a new successful result arrives (React's
  // "adjust state when a value changes" pattern), and refresh in an effect.
  const [handledFb, setHandledFb] = useState(fbState)
  if (fbState !== handledFb) {
    setHandledFb(fbState)
    if (fbState?.success) {
      setFeedbackInput('')
      setFeedbackOpen(false)
    }
  }
  useEffect(() => {
    if (fbState?.success) router.refresh()
  }, [fbState, router])

  const parsed = (() => {
    if (!doc.content) return null
    try {
      const obj = JSON.parse(doc.content)
      // Accept docs that have a form even if `template` was lost — older saves
      // and bug-affected rows may be missing it. We default the template so
      // signed state still renders correctly.
      if (obj && typeof obj === 'object' && 'form' in obj) {
        const f = (obj.form ?? {}) as Record<string, unknown>
        const get = (k: string) => (typeof f[k] === 'string' ? (f[k] as string) : '')
        const rawFeedback = Array.isArray((obj as { feedback?: unknown }).feedback)
          ? ((obj as { feedback: unknown[] }).feedback as Array<Record<string, unknown>>)
          : []
        const feedback = rawFeedback.map((r) => ({
          message: String(r.message ?? ''),
          createdAt: String(r.createdAt ?? ''),
          author: String(r.author ?? ''),
        }))
        return {
          template: String(obj.template ?? 'Contract'),
          feedback,
          form: {
            clientName: get('clientName'),
            contactPerson: get('contactPerson'),
            clientEmail: get('clientEmail'),
            clientPhone: get('clientPhone'),
            businessName: get('businessName'),
            date: get('date'),
            jobDescription: get('jobDescription'),
            shootDate: get('shootDate'),
            location: get('location'),
            body: get('body'),
            clientSignature: get('clientSignature'),
            clientSignedAtISO: get('clientSignedAtISO'),
            clientSignedIp: get('clientSignedIp'),
            clientSignedAt: get('clientSignedAt'),
            documentNumber: get('documentNumber'),
          },
        }
      }
      return null
    } catch { return null }
  })()

  const isSigned = !!parsed?.form.clientSignature
  const canSign = !!parsed && doc.docType === 'contract' && !isSigned

  const [handledSign, setHandledSign] = useState(signState)
  if (signState !== handledSign) {
    setHandledSign(signState)
    if (signState?.success) setSignatureInput('')
  }
  useEffect(() => {
    // Refresh to show the signed state and pick up updated content
    if (signState?.success) router.refresh()
  }, [signState, router])

  // Free-text documents (a brief, notes) have no structured form, so they are
  // shown and printed as a plain document with their text as the body.
  const sheetTemplate = parsed?.template ?? 'Document'
  const sheetForm = parsed?.form ?? { body: doc.content ?? '' }

  async function handleDownload() {
    setGenerating(true)
    try {
      const { pdf } = await import('@react-pdf/renderer')
      const { default: TuiDocument } = await import('@/app/dashboard/documents/TuiPdfDocument')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const blob = await pdf(TuiDocument({ template: sheetTemplate, form: { clientName: '', clientEmail: '', clientPhone: '', businessName: brand.displayName, date: '', jobDescription: '', shootDate: '', location: '', ...sheetForm }, brand: brand.brand }) as any).toBlob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${doc.name.replace(/\s+/g, '_')}.pdf`
      a.click()
      URL.revokeObjectURL(url)
    } catch (err) {
      console.error('PDF generation error:', err)
    }
    setGenerating(false)
  }

  const docLabel = parsed?.template ?? statusLabel(doc.docType)
  const status = doc.docType === 'contract' && parsed
    ? (isSigned ? { label: 'Signed', tone: 'is-done' } : { label: 'Needs your signature', tone: 'is-pending' })
    : null
  const signedWhen = parsed?.form.clientSignedAtISO
    ? new Date(parsed.form.clientSignedAtISO).toLocaleString('en-NZ', {
        day: 'numeric', month: 'long', year: 'numeric',
        hour: 'numeric', minute: '2-digit',
        timeZone: 'Pacific/Auckland', timeZoneName: 'short',
      })
    : parsed?.form.clientSignedAt ?? ''

  return (
    <div className={`portal-doc${expanded ? ' is-open' : ''}`}>
      <button onClick={() => setExpanded((v) => !v)} className="portal-doc-head" aria-expanded={expanded}>
        <span className="portal-doc-icon"><FileText className="w-4 h-4" /></span>
        <span className="portal-doc-title">
          <span className="portal-doc-name">{doc.name}</span>
          <span className="portal-doc-meta">{docLabel} · Updated {longDate(doc.updatedAt)}</span>
        </span>
        {status && <span className={`portal-doc-status ${status.tone}`}>{status.label}</span>}
        <ChevronDown className="portal-doc-chevron" />
      </button>

      {expanded && (
        <div className="portal-doc-open">
          <div className="portal-doc-toolbar">
            <span>{canSign ? 'Read it through, then sign at the bottom.' : isSigned ? 'Signed and binding. A copy is below.' : 'Your copy'}</span>
            <button onClick={handleDownload} disabled={generating} className="btn-ghost btn-sm">
              <Download className="w-3.5 h-3.5" /> {generating ? 'Preparing…' : 'PDF'}
            </button>
          </div>

          <article className="portal-paper">
            <DocumentSheet template={sheetTemplate} form={sheetForm} title={parsed ? (parsed.form.jobDescription || doc.name) : doc.name} brand={brand.brand} />
          </article>

          {isSigned && parsed && (
            <div className="portal-signed">
              <span className="portal-signed-tick"><Check className="w-4 h-4" /></span>
              <div className="min-w-0">
                <p className="portal-signed-title">Signed by {parsed.form.clientSignature}</p>
                {/* The audit trail is the thing that makes this defensible,
                    so it is shown rather than merely stored: who, exactly
                    when (to the minute, with timezone), and from where. */}
                <p className="portal-signed-meta">
                  {[signedWhen, parsed.form.clientSignedIp && `IP ${parsed.form.clientSignedIp}`].filter(Boolean).join(' · ')}
                </p>
              </div>
            </div>
          )}

          {canSign && parsed && (
            <form action={signAction} className="portal-sign">
              <input type="hidden" name="docId" value={doc.id} />
              <input type="hidden" name="portalToken" value={portalToken} />
              <div>
                <h3 className="portal-sign-title">Sign this {parsed.template.toLowerCase() || 'document'}</h3>
                <p className="portal-sign-copy">Type your full name below. By signing, you confirm you have read and agree to the terms above.</p>
                {brand.invoiceNote && <p className="portal-sign-copy">{brand.invoiceNote}</p>}
              </div>
              {/* A typed name on a signing rule, not a handwriting face: a
                  script font imitating ink invites "did they actually write
                  that", and the honest answer is no. A typed name that looks
                  typed, above a printed audit trail, is what holds up. */}
              <label className="portal-sign-field">
                <input
                  name="signature"
                  value={signatureInput}
                  onChange={(e) => setSignatureInput(e.target.value)}
                  placeholder="Your full name"
                  className="portal-sign-input"
                  autoComplete="name"
                />
                <span className="portal-sign-rule">Signature · {longDate(new Date().toISOString())}</span>
              </label>
              {signState?.error && <p className="text-xs" style={{ color: 'var(--danger)' }}>{signState.error}</p>}
              <div className="portal-sign-actions">
                <button type="submit" disabled={signPending || !signatureInput.trim()} className="btn-primary">
                  <PenLine className="w-4 h-4" /> {signPending ? 'Signing…' : 'Sign contract'}
                </button>
                {!feedbackOpen && (
                  <button type="button" onClick={() => setFeedbackOpen(true)} className="btn-secondary">
                    <MessageSquare className="w-4 h-4" /> Ask a question
                  </button>
                )}
              </div>
            </form>
          )}

          {(parsed?.feedback.length ?? 0) > 0 && (
            <div className="portal-feedback">
              <p className="portal-feedback-label">Your notes to {brand.shortName}</p>
              {parsed!.feedback.map((fb, i) => (
                <div key={i} className="portal-feedback-item">
                  <div className="portal-feedback-head">
                    <span>{fb.author}</span>
                    <span>{formatDate(fb.createdAt)}</span>
                  </div>
                  <p>{fb.message}</p>
                </div>
              ))}
            </div>
          )}

          {feedbackOpen ? (
            <form action={fbAction} className="portal-feedback-form">
              <input type="hidden" name="docId" value={doc.id} />
              <input type="hidden" name="portalToken" value={portalToken} />
              <label className="portal-feedback-label" htmlFor={`fb-${doc.id}`}>Ask a question or suggest a change</label>
              <textarea
                id={`fb-${doc.id}`}
                name="message"
                rows={3}
                required
                autoFocus
                value={feedbackInput}
                onChange={(e) => setFeedbackInput(e.target.value)}
                className="field-input w-full"
                placeholder={canSign ? "Anything you'd like to check or change before signing…" : "Anything you'd like to flag about this document…"}
              />
              {fbState?.error && <p className="text-xs" style={{ color: 'var(--danger)' }}>{fbState.error}</p>}
              <div className="flex gap-2">
                <button type="submit" disabled={fbPending || !feedbackInput.trim()} className="btn-primary btn-sm">
                  {fbPending ? 'Sending…' : 'Send'}
                </button>
                <button type="button" onClick={() => { setFeedbackOpen(false); setFeedbackInput('') }} className="btn-ghost btn-sm">Cancel</button>
              </div>
            </form>
          ) : !canSign && (
            <button onClick={() => setFeedbackOpen(true)} className="btn-ghost btn-sm self-start">
              <MessageSquare className="w-3.5 h-3.5" /> Ask a question
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function KindIcon({ kind }: { kind: 'video' | 'image' | 'audio' | 'pdf' | 'vimeo' | 'other' }) {
  const color = 'var(--accent)'
  if (kind === 'image') return <ImageIcon className="w-4 h-4 shrink-0" style={{ color }} />
  if (kind === 'audio') return <Music className="w-4 h-4 shrink-0" style={{ color }} />
  if (kind === 'pdf') return <FileText className="w-4 h-4 shrink-0" style={{ color }} />
  if (kind === 'other') return <File className="w-4 h-4 shrink-0" style={{ color }} />
  return <Film className="w-4 h-4 shrink-0" style={{ color }} />
}
