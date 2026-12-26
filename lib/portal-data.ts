import { isClientVisible } from '@/lib/delivery-visibility'
import { createAdminClient } from '@/lib/supabase-admin'
import { signedDownloadUrl, signedDownloadUrlAttachment } from '@/lib/r2'
import { isPhotoMime, isVideoMime, signedThumbUrl, thumbRouteUrl } from '@/lib/thumbs'
import { getContentBacklog, type ClientBacklog } from '@/lib/content-backlog'
import { portalPeopleNames } from '@/lib/portal-people-names'
import { getClientSession } from '@/lib/client-auth'

/**
 * Everything a client may see, for one client.
 *
 * Shared by both ways into the portal: the emailed token link
 * (/portal/client/[token]) and a signed-in account (/portal/me). Whoever
 * calls this has already established which client they are — by matching the
 * token, or by resolving client_users from a verified session — and this
 * function is scoped to that one client_id and nothing else.
 */

type RawDeliveryFile = { id: string; file_name: string; original_name: string; file_url: string | null; mime_type: string | null; version_label: string; delivery_status: string; download_enabled: boolean; personal_note: string | null; created_at: string; archived_at: string | null; thumb_ready?: boolean }
type RawRevision = { id: string; round: number; request: string; status: string; reply: string | null; created_at: string; delivery_file_id: string | null; requested_by: string | null }
type RawDeliverable = { id: string; title: string; description: string | null; completed: boolean; revision_limit: number | null; revisions_used: number | null; delivery_files: RawDeliveryFile[]; revisions: RawRevision[] | null }
type RawJob = { id: string; name: string; status: string; job_type: string | null; shoot_date: string | null; delivered_at: string | null; handover_at: string | null; deliverables: RawDeliverable[] }

export type PortalClient = { id: string; name: string; contact_person: string | null; portal_token: string | null; brand?: string | null }

export async function loadPortalData(client: PortalClient) {
  const supabase = createAdminClient()
  if (!supabase) return null

  // NZ calendar day, for splitting this month's shoots into done and upcoming.
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Pacific/Auckland' })
  const monthStart = `${today.slice(0, 7)}-01`

  // Jobs (with deliverables) and documents don't depend on each other.
  const [{ data: jobs }, { data: documents }, { data: proposals }, backlog, { data: shoots }, { data: photoRows }, people, session] = await Promise.all([
    supabase
      .from('jobs')
      .select(`
        id, name, status, job_type, shoot_date, delivered_at, handover_at,
        deliverables(
          id, title, description, completed, revision_limit, revisions_used,
          delivery_files(id, file_name, original_name, file_url, mime_type, version_label, delivery_status, download_enabled, personal_note, created_at, archived_at, thumb_ready),
          revisions(*)
        )
      `)
      .eq('client_id', client.id)
      .neq('status', 'cancelled')
      .order('created_at', { ascending: false }),
    supabase
      .from('documents')
      .select('id, name, doc_type, content, updated_at')
      .eq('client_id', client.id)
      // Not until it has been sent (emailed or published from the document page).
      .not('sent_at', 'is', null)
      .order('updated_at', { ascending: false }),
    // Sent proposals only: a draft is still Arlo's to change. The inner join
    // scopes them to this client's jobs.
    supabase
      .from('proposals')
      .select('id, token, status, total_value, pricing_mode, price_suffix, sent_at, responded_at, services, jobs!inner(name, client_id, shoot_date, shoot_location)')
      .eq('jobs.client_id', client.id)
      .neq('status', 'draft')
      .order('sent_at', { ascending: false }),
    // The same backlog Arlo sees on Retainers, scoped to this one client.
    // Null for anyone not on a monthly retainer.
    getContentBacklog(supabase, new Date(), { clientId: client.id }).catch(() => null),
    // This month's shoots and anything booked after, so the portal can say
    // what is done and when the next one is.
    supabase
      .from('events')
      .select('date, start_time, job_id')
      .eq('client_id', client.id)
      .eq('event_type', 'shoot')
      // Not one that was called off.
      .or('shoot_outcome.is.null,shoot_outcome.eq.happened')
      .gte('date', monthStart)
      .order('date', { ascending: true })
      .limit(20),
    // Photos Arlo has put on the portal (client_photos), newest first.
    supabase
      .from('client_photos')
      .select('id, file_name, original_name, created_at, thumb_ready')
      .eq('client_id', client.id)
      .eq('status', 'ready')
      .order('created_at', { ascending: false }),
    // Everyone in this client's portal, so the emailed link (one link for
    // all of them) can ask which of them is looking.
    portalPeopleNames(supabase, client).catch(() => [] as string[]),
    // Signed in as one of them: no need to ask.
    getClientSession().catch(() => null),
  ])

  // The project each shoot is for, from the jobs already loaded above.
  const jobNames = new Map((jobs ?? []).map((j) => [j.id as string, j.name as string]))
  const shootDays = (shoots ?? []).map((e) => ({
    date: String(e.date).slice(0, 10),
    startTime: (e.start_time as string | null) ?? null,
    jobName: e.job_id ? jobNames.get(e.job_id as string) ?? null : null,
  }))
  const nextShoot = shootDays.find((e) => e.date >= today) ?? null
  const retainer: ClientBacklog | null = backlog?.clients[0] ?? null
  const progress = retainer || nextShoot ? {
    nextShoot,
    retainer: retainer ? {
      videosPerMonth: retainer.typicalVideosPerMonth,
      shootsPerMonth: retainer.shootsPerMonth,
      openEnded: retainer.openEnded,
      paused: !!retainer.pausedFrom,
      currentMonth: retainer.currentMonth ? {
        label: retainer.currentMonth.label.split(' ')[0],
        expected: retainer.currentMonth.expected,
        delivered: Math.min(retainer.currentMonth.uploaded, retainer.currentMonth.expected),
        shootsDone: shootDays.filter((e) => e.date < today).length,
        // Arlo marking the month's job delivered is the only "finished" signal
        // when there's no number of videos to reach.
        markedDone: retainer.currentMonth.jobDone,
      } : null,
      // Earlier months still owing videos, oldest first.
      catchUp: retainer.months
        .filter((m) => !m.isCurrentMonth && m.missing > 0)
        .map((m) => ({ label: m.label, missing: m.missing, delivered: m.uploaded, expected: m.expected })),
      videosOwed: retainer.videosOwed,
    } : null,
  } : null

  // Fresh presigned R2 URLs for every delivered file. file_name holds the R2
  // object key; file_url may hold an externally-hosted URL (e.g. Vimeo) in
  // legacy rows.
  const resolveFileUrl = async (key: string | null, legacyUrl: string | null): Promise<string | null> => {
    if (legacyUrl && /^https?:\/\//.test(legacyUrl)) return legacyUrl
    if (!key) return null
    try { return await signedDownloadUrl(key) } catch { return null }
  }
  // Force-download URL — used by the Download button so mobile browsers save
  // the file rather than opening it inline (the HTML `download` attribute is
  // ignored on cross-origin links).
  const resolveDownloadUrl = async (key: string | null, legacyUrl: string | null, originalName: string): Promise<string | null> => {
    if (legacyUrl && /^https?:\/\//.test(legacyUrl)) return legacyUrl
    if (!key) return null
    try { return await signedDownloadUrlAttachment(key, originalName) } catch { return null }
  }

  // A finished job stays on the portal for 60 days, the same window R2
  // retention gives approved files, then drops off by itself. That used to
  // take an "archived" status set by hand. Finished jobs with no date (from
  // before delivered_at was stamped) were all archived, so they stay hidden.
  // No exception for files still marked unapproved: most old work never got a
  // formal approval, and that would put months of it back on the portal.
  const portalCutoff = Date.now() - 60 * 86400000
  const onPortal = (j: RawJob) => {
    if (j.status !== 'delivered' && j.status !== 'handed_over') return true
    const finished = j.status === 'handed_over' ? (j.handover_at ?? j.delivered_at) : j.delivered_at
    return !!finished && Date.parse(finished) >= portalCutoff
  }

  const jobsResolved = await Promise.all(
    ((jobs as unknown as RawJob[]) ?? []).filter(onPortal).map(async (j) => ({
      id: j.id,
      name: j.name,
      status: j.status,
      jobType: j.job_type,
      shootDate: j.shoot_date,
      deliverables: await Promise.all((j.deliverables ?? []).map(async (d) => ({
        id: d.id,
        title: d.title,
        description: d.description,
        completed: d.completed,
        revisionLimit: d.revision_limit ?? 2,
        revisionsUsed: d.revisions_used ?? 0,
        revisions: (d.revisions ?? []).map((r) => ({
          id: r.id,
          round: r.round,
          request: r.request,
          status: r.status,
          reply: r.reply ?? null,
          createdAt: r.created_at,
          fileId: r.delivery_file_id ?? null,
          fileName: (d.delivery_files ?? []).find((f) => f.id === r.delivery_file_id)?.original_name ?? null,
          requestedBy: r.requested_by ?? null,
        })),
        deliveryFiles: await Promise.all((d.delivery_files ?? [])
          .filter((f) => isClientVisible(f.delivery_status))
          .map(async (f) => ({
            id: f.id,
            originalName: f.original_name,
            // An archived file's object is gone from R2, so signing a URL for
            // it would only produce a player that fails and a download button
            // that 404s. Both stay null and the card explains itself instead.
            fileUrl: f.archived_at ? null : await resolveFileUrl(f.file_name, f.file_url),
            downloadUrl: f.archived_at ? null : await resolveDownloadUrl(f.file_name, f.file_url, f.original_name),
            // Photos get a small preview for the gallery grid (lib/thumbs.ts):
            // straight from R2 once it exists, else through the route that
            // makes it.
            ...(!f.archived_at && f.file_name && !f.file_url && isPhotoMime(f.mime_type, f.original_name) ? {
              thumbUrl: f.thumb_ready ? await signedThumbUrl(f.file_name).catch(() => null) : null,
              thumbFallback: thumbRouteUrl('d', f.id),
            } : {}),
            // A video's poster frame, grabbed in the browser when it was
            // uploaded (lib/video-poster.ts). No fallback route: making one
            // on the server would mean pulling the whole video down.
            ...(!f.archived_at && f.file_name && !f.file_url && f.thumb_ready && isVideoMime(f.mime_type, f.original_name) ? {
              thumbUrl: await signedThumbUrl(f.file_name).catch(() => null),
            } : {}),
            mimeType: f.mime_type,
            versionLabel: f.version_label,
            deliveryStatus: f.delivery_status,
            downloadEnabled: f.download_enabled,
            personalNote: f.personal_note,
            createdAt: f.created_at,
            archivedAt: f.archived_at,
          }))),
      }))),
    }))
  )

  const photos = await Promise.all((photoRows ?? []).map(async (p) => ({
    id: p.id as string,
    originalName: p.original_name as string,
    createdAt: p.created_at as string,
    url: await resolveFileUrl(p.file_name, null),
    downloadUrl: await resolveDownloadUrl(p.file_name, null, p.original_name),
    thumbUrl: p.thumb_ready ? await signedThumbUrl(p.file_name).catch(() => null) : null,
    thumbFallback: thumbRouteUrl('p', p.id),
  })))

  return {
    client: { name: client.name, contactPerson: client.contact_person ?? null, brand: client.brand ?? null },
    // The portal's server actions still authorise by token. A signed-in client
    // gets their own token passed as a prop rather than carried in the URL.
    portalToken: client.portal_token ?? '',
    // Who is using the portal, when the server knows (a signed-in account of
    // this client's), and the names to pick from when it doesn't.
    viewer: session?.clientId === client.id ? (session.personName ?? client.contact_person ?? null) : null,
    people,
    jobs: jobsResolved,
    photos,
    progress,
    proposals: (proposals ?? []).map((p) => {
      const job = p.jobs as unknown as { name: string; shoot_date: string | null; shoot_location: string | null }
      let lines = 0
      try { lines = (JSON.parse(p.services || '[]') as unknown[]).length } catch { /* malformed */ }
      return {
        id: p.id,
        token: p.token,
        status: p.status as string,
        total: Number(p.total_value) || 0,
        priceLabel: p.pricing_mode === 'options' ? `From $${Number(p.total_value).toLocaleString('en-NZ')}${p.price_suffix ? ` ${p.price_suffix}` : ''}` : null,
        sentAt: p.sent_at as string | null,
        respondedAt: p.responded_at as string | null,
        jobName: job.name,
        shootDate: job.shoot_date,
        lines,
      }
    }),
    documents: (documents ?? []).map((d) => ({
      id: d.id,
      name: d.name,
      docType: d.doc_type,
      content: d.content,
      updatedAt: d.updated_at,
    })),
  }
}
