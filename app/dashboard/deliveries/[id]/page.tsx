import Link from 'next/link'
import { notFound } from 'next/navigation'
import { createServerSupabaseClient } from '@/lib/supabase'
import { signedDownloadUrl } from '@/lib/r2'
import { isVideoMime, signedThumbUrl } from '@/lib/thumbs'
import { isClientVisible } from '@/lib/delivery-visibility'
import { formatDate, statusLabel } from '@/lib/format'

// One delivered video, played inside the CRM: where Claude's review link lands
// after a draft upload. Behind the dashboard's admin check, and read with
// Arlo's own session, so the link is no use to anyone else.

export const metadata = { title: 'Review video' }

type Job = { id: string; name: string; clients: { name: string } | null }

export default async function DeliveryReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createServerSupabaseClient()
  const { data: file } = await supabase
    .from('delivery_files')
    .select('id, file_name, file_url, original_name, mime_type, size, version_label, personal_note, delivery_status, created_at, archived_at, thumb_ready, deliverables(title, jobs(id, name, clients(name)))')
    .eq('id', id)
    .maybeSingle()
  if (!file || !isVideoMime(file.mime_type, file.original_name)) notFound()

  const deliverable = file.deliverables as unknown as { title: string; jobs: Job | null } | null
  const job = deliverable?.jobs
  const stored = !file.archived_at && !file.file_url && !!file.file_name
  const [src, poster] = await Promise.all([
    stored ? signedDownloadUrl(file.file_name, 6 * 60 * 60) : null,
    stored && file.thumb_ready ? signedThumbUrl(file.file_name) : null,
  ])
  const draft = !isClientVisible(file.delivery_status)

  return (
    <div className="space-y-6">
      <div className="page-header">
        <div className="page-header-left" style={{ minWidth: 0 }}>
          <h1 className="page-title" style={{ overflowWrap: 'anywhere' }}>{file.original_name}</h1>
          <p className="page-subtitle">{[job?.clients?.name, job?.name, deliverable?.title].filter(Boolean).join(' · ')}</p>
        </div>
      </div>

      <div className="card space-y-4">
        {src ? (
          <video src={src} poster={poster ?? undefined} controls playsInline preload="metadata" style={{ display: 'block', width: '100%', maxHeight: '70vh', background: '#000', borderRadius: 10 }} />
        ) : (
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>This video is no longer stored in the CRM.</p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <span className="badge badge-accent">{statusLabel(file.version_label)}</span>
          <span className={`badge ${draft ? 'badge-warning' : 'badge-success'}`}>{statusLabel(file.delivery_status)}</span>
          <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            {formatDate(file.created_at)}{file.size ? ` · ${(file.size / 1e6).toFixed(file.size < 1e8 ? 1 : 0)} MB` : ''}
          </span>
        </div>
        {file.personal_note && <p className="text-sm" style={{ color: 'var(--text-primary)' }}>{file.personal_note}</p>}
        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
          {draft
            ? 'The client can’t see this yet. To send it, set it to Sent under Deliverables on the job, which emails them.'
            : 'This is in the client’s portal.'}
        </p>
        <div className="flex flex-wrap gap-3">
          {job && <Link href={`/dashboard/jobs/${job.id}`} className="btn-primary btn-sm">Open job</Link>}
          {stored && <a href={`/api/deliverables/download?id=${file.id}`} className="btn-secondary btn-sm">Download</a>}
        </div>
      </div>
    </div>
  )
}
