import { isClientVisible } from '@/lib/delivery-visibility'
import { isVideoMime } from '@/lib/media-kind'
import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-admin'
import { sendDeliveryReminderEmail, sendProposalFollowUpEmail, sendContractFollowUpEmail, sendShootPlanningReminderEmail } from '@/lib/email'
import { secretMatches, hasCronBearer } from '@/lib/secure-compare'
import { APP_URL } from '@/lib/app-config'

// Daily follow-ups (vercel.json, 22:00 UTC, mid-morning in New Zealand) for
// anything a client has been sent and not answered:
//
//   proposals  sent, not accepted or declined
//   contracts  emailed, not signed
//   videos     delivered to the portal, not approved (videos only, not photos)
//   shoots     retainer clients with no shoot planned this month (see below)
//
// The first follow-up goes two days after it was sent, then at most every three
// days, and none once three weeks have passed: by then it needs Arlo, not
// another automatic email. Each email says whether the client has opened it.
//
// The video reminders used to be dead: the query asked for files still marked
// "sent" that had also been viewed, but viewing a file marks it "viewed", and
// it read a portal_token off jobs, which only clients have.
//
// December 2026, two ways this mailed people it shouldn't have:
//
//   - Video nudges went out while the next cut was Arlo's to make. Old cuts
//     never get approved_at or archived_at, so a first cut replaced by an
//     approved revised cut sat "waiting" forever, and an open revision request
//     was never looked at. Bays Joinery got "you viewed it 14 days ago" about
//     a superseded cut while round 2 of another video was still with Arlo.
//     Now only the latest upload on each deliverable counts, and a job with a
//     revision on Arlo's side is left alone entirely.
//   - Shoot nudges went to website enquiries. The enquiry form saves "Monthly
//     content" as client_category 'retainer', so test runs and spam counted
//     as retainer clients from the next day. Now only active clients get them,
//     and nothing automated goes to a lead with no job, a client marked test
//     or junk (clients.is_test), or one of our own addresses.
//
//   - Photos counted as a video waiting. Bays Joinery had approved all three of
//     their videos and still got "you had a look at your video", because five
//     headshot raws were on the same job. Photos are now left out, a job Arlo
//     has closed is left alone, and the email names the videos it means.
//
// ?dry=1 runs every query and returns sent/skipped as they would be, without
// sending anything or stamping last_reminded_at / last_shoot_reminded_at.

const FIRST_AFTER_DAYS = 2
const COOLDOWN_DAYS = 3
const GIVE_UP_AFTER_DAYS = 21
// Shoot planning: from the 5th of the NZ month, a retainer client with fewer
// shoots booked than shoots_per_month (default 1) and none coming up within
// three weeks gets a nudge, then again every 7 days, until the 26th.
const SHOOT_FIRST_DAY = 5
const SHOOT_LAST_DAY = 26
const SHOOT_COOLDOWN_DAYS = 7
const SHOOT_LOOKAHEAD_DAYS = 21
// Files on one deliverable uploaded together (a set of photos, say) are one
// delivery: same version label, within this long of the newest upload.
// Arlo has called these finished, so an unapproved file on one is not waiting
// on anybody. Not 'approved': one approved video sets that for the whole job.
const CLOSED_JOBS = new Set(['delivered', 'handed_over', 'cancelled'])
const BATCH_WINDOW_MS = 2 * 3600000
// Enquiries sent to test the form from these are never real clients.
const OWN_ADDRESSES = ['hello@tuimedia.nz', 'accounts@tuimedia.nz', 'hello@arloradford.nz', 'arloradford.nz@gmail.com']

function getServiceClient() {
  const client = createAdminClient()
  if (!client) throw new Error('Supabase service role credentials missing')
  return client
}

function isAuthorised(req: NextRequest) {
  if (secretMatches(req.nextUrl.searchParams.get('token'), process.env.BRIEFING_TOKEN)) return true
  return hasCronBearer(req)
}

type Client = { id: string; name: string; email: string | null; contact_person: string | null; portal_token: string | null; status: string | null; is_test: boolean | null }
const CLIENT_COLS = 'id, name, email, contact_person, portal_token, status, is_test'

// Why nothing automated may go to this client, or null if it may. Leads only
// hear from Arlo by hand until there is a job.
function blockedReason(c: Client, hasJob: boolean): string | null {
  if (c.is_test) return 'marked test or junk'
  if (c.email && OWN_ADDRESSES.includes(c.email.trim().toLowerCase())) return 'our own address (test)'
  if (c.status === 'lead' && !hasJob) return 'lead with no job'
  return null
}

export async function GET(req: NextRequest) {
  if (!isAuthorised(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const supabase = getServiceClient()
  const dry = req.nextUrl.searchParams.get('dry') === '1'
  const now = Date.now()
  const daysAgo = (d: number) => new Date(now - d * 86400000).toISOString()
  const firstCutoff = daysAgo(FIRST_AFTER_DAYS)
  const cooldownCutoff = daysAgo(COOLDOWN_DAYS)
  const giveUpCutoff = daysAgo(GIVE_UP_AFTER_DAYS)
  const stamp = new Date(now).toISOString()
  const due = (lastReminded: string | null) => !lastReminded || lastReminded < cooldownCutoff
  const greet = (c: Client) => c.contact_person?.split(' ')[0] || c.name

  const sent: { kind: string; what: string; to: string; viewedDaysAgo?: number }[] = []
  const skipped: { kind: string; what: string; reason: string }[] = []
  const errors: string[] = []

  const [proposals, contracts, videos] = await Promise.all([
    supabase
      .from('proposals')
      .select(`id, token, job_id, sent_at, viewed_at, last_reminded_at, jobs(name, clients(${CLIENT_COLS}))`)
      .eq('status', 'sent')
      .lt('sent_at', firstCutoff)
      .gt('sent_at', giveUpCutoff),
    supabase
      .from('documents')
      .select(`id, name, content, sent_at, viewed_at, last_reminded_at, clients(${CLIENT_COLS}, jobs(id))`)
      .eq('doc_type', 'contract')
      .lt('sent_at', firstCutoff)
      .gt('sent_at', giveUpCutoff),
    supabase
      .from('delivery_files')
      .select(`id, deliverable_id, original_name, mime_type, created_at, viewed_at, last_reminded_at, deliverables(title, job_id, jobs(name, status, clients(${CLIENT_COLS})))`)
      .in('delivery_status', ['sent', 'viewed'])
      // Raw files are handed over, not signed off, so nothing to chase.
      .neq('version_label', 'raw_files')
      .is('approved_at', null)
      .is('archived_at', null)
      .lt('created_at', firstCutoff)
      .gt('created_at', giveUpCutoff),
  ])
  for (const r of [proposals, contracts, videos]) if (r.error) errors.push(r.error.message)

  // ── Proposals ──────────────────────────────────────────────
  for (const p of (proposals.data ?? []) as unknown as { id: string; token: string; job_id: string; viewed_at: string | null; last_reminded_at: string | null; jobs: { name: string; clients: Client | null } | null }[]) {
    const job = p.jobs
    const client = job?.clients
    const what = job?.name ?? p.id
    if (!client?.email) { skipped.push({ kind: 'proposal', what, reason: 'no client email' }); continue }
    const blocked = blockedReason(client, true)
    if (blocked) { skipped.push({ kind: 'proposal', what, reason: blocked }); continue }
    if (!due(p.last_reminded_at)) { skipped.push({ kind: 'proposal', what, reason: 'followed up recently' }); continue }
    if (!dry) {
      if (!(await sendProposalFollowUpEmail(client.email, greet(client), job!.name, `${APP_URL}/proposal/${p.token}`, !!p.viewed_at, client.id, p.job_id))) { errors.push(`proposal "${what}": email failed`); continue }
      await supabase.from('proposals').update({ last_reminded_at: stamp }).eq('id', p.id)
    }
    sent.push({ kind: 'proposal', what, to: client.email })
  }

  // Only stamp "reminded" once the email actually went: a failed send used to
  // be stamped too, so a Resend outage quietly pushed every follow-up back.

  // ── Contracts ──────────────────────────────────────────────
  for (const d of (contracts.data ?? []) as unknown as { id: string; name: string; content: string; viewed_at: string | null; last_reminded_at: string | null; clients: (Client & { jobs: { id: string }[] | null }) | null }[]) {
    let signed = false
    try { signed = Boolean(JSON.parse(d.content)?.form?.clientSignature) } catch { /* free text */ }
    if (signed) continue
    const client = d.clients
    if (!client?.email || !client.portal_token) { skipped.push({ kind: 'contract', what: d.name, reason: 'no client email or portal link' }); continue }
    const blocked = blockedReason(client, (client.jobs?.length ?? 0) > 0)
    if (blocked) { skipped.push({ kind: 'contract', what: d.name, reason: blocked }); continue }
    if (!due(d.last_reminded_at)) { skipped.push({ kind: 'contract', what: d.name, reason: 'followed up recently' }); continue }
    if (!dry) {
      if (!(await sendContractFollowUpEmail(client.email, greet(client), d.name, `${APP_URL}/portal/client/${client.portal_token}`, !!d.viewed_at, client.id))) { errors.push(`contract "${d.name}": email failed`); continue }
      await supabase.from('documents').update({ last_reminded_at: stamp }).eq('id', d.id)
    }
    sent.push({ kind: 'contract', what: d.name, to: client.email })
  }

  // ── Videos ─────────────────────────────────────────────────
  // One email per job, however many files are waiting on it.
  type VideoFile = { id: string; deliverable_id: string; original_name: string | null; mime_type: string | null; viewed_at: string | null; last_reminded_at: string | null; deliverables: { title: string; job_id: string; jobs: { name: string; status: string | null; clients: Client | null } | null } | null }
  const videoFiles = ((videos.data ?? []) as unknown as VideoFile[]).filter((f) => isVideoMime(f.mime_type, f.original_name))
  const videoJobIds = [...new Set(videoFiles.map((f) => f.deliverables?.job_id).filter((id): id is string => !!id))]

  // Everything else on those jobs, in one more round trip: every live upload
  // on each deliverable (approved and raw included, since a newer approved cut
  // is exactly what supersedes an old one), and the revisions still open.
  // 'pending' is the client asking and 'accepted' is Arlo doing it; a reply
  // alone leaves it 'pending' (lib/attention.ts), 'declined' hands it back.
  const [deliverablesRes, revisionsRes] = videoJobIds.length
    ? await Promise.all([
        supabase
          .from('deliverables')
          .select('id, job_id, delivery_files(id, original_name, mime_type, version_label, created_at, delivery_status)')
          .in('job_id', videoJobIds)
          .is('delivery_files.archived_at', null),
        supabase
          .from('revisions')
          .select('job_id, deliverable_id, round, created_at, deliverables(title)')
          .in('job_id', videoJobIds)
          .in('status', ['pending', 'accepted']),
      ])
    : [null, null]
  for (const r of [deliverablesRes, revisionsRes]) if (r?.error) errors.push(r.error.message)
  // If either lookup failed there is no telling whose move it is, so no video
  // nudges this run rather than a wrong one. Tomorrow's run picks them up.
  const videoLookupFailed = Boolean(deliverablesRes?.error || revisionsRes?.error)

  // Per deliverable: when its newest upload went up, and which files make up
  // that upload. Anything older on the same deliverable is superseded.
  const newestAt = new Map<string, string>()
  const latestIds = new Set<string>()
  for (const d of (deliverablesRes?.data ?? []) as unknown as { id: string; delivery_files: { id: string; original_name: string | null; mime_type: string | null; version_label: string | null; created_at: string; delivery_status: string | null }[] | null }[]) {
    // A draft the client can't see doesn't supersede the cut they can, and nor
    // does a photo put on the same deliverable.
    const files = (d.delivery_files ?? []).filter((f) => isClientVisible(f.delivery_status) && isVideoMime(f.mime_type, f.original_name))
    if (!files.length) continue
    const newest = files.reduce((a, b) => (b.created_at > a.created_at ? b : a))
    newestAt.set(d.id, newest.created_at)
    const from = new Date(newest.created_at).getTime() - BATCH_WINDOW_MS
    for (const f of files) {
      if (f.version_label === newest.version_label && new Date(f.created_at).getTime() >= from) latestIds.add(f.id)
    }
  }

  // A revision asked for after the latest upload means the next cut is Arlo's
  // to make, so the client hears nothing about the job until it arrives. One
  // with no deliverable can't be placed, so it holds the whole job too.
  const revisionHold = new Map<string, string>()
  for (const r of (revisionsRes?.data ?? []) as unknown as { job_id: string; deliverable_id: string | null; round: number | null; created_at: string; deliverables: { title: string } | null }[]) {
    if (revisionHold.has(r.job_id)) continue
    const latest = r.deliverable_id ? newestAt.get(r.deliverable_id) : undefined
    if (r.deliverable_id && latest && r.created_at < latest) continue
    revisionHold.set(r.job_id, `revision with Arlo (${r.deliverables?.title ?? 'no deliverable'}${r.round ? `, round ${r.round}` : ''})`)
  }

  const videosByJob = new Map<string, { ids: string[]; titles: string[]; status: string | null; jobName: string; client: Client | null; viewedAt: string | null; reminded: string | null }>()
  const superseded = new Set<string>()
  for (const f of videoLookupFailed ? [] : videoFiles) {
    const jobId = f.deliverables?.job_id
    if (!jobId) continue
    const jobName = f.deliverables?.jobs?.name ?? ''
    if (revisionHold.has(jobId)) continue
    if (!latestIds.has(f.id)) {
      const key = `${jobName}: ${f.deliverables?.title ?? f.deliverable_id}`
      if (!superseded.has(key)) { superseded.add(key); skipped.push({ kind: 'video', what: key, reason: 'superseded cut' }) }
      continue
    }
    const entry = videosByJob.get(jobId) ?? { ids: [], titles: [], status: f.deliverables?.jobs?.status ?? null, jobName, client: f.deliverables?.jobs?.clients ?? null, viewedAt: null, reminded: null }
    entry.ids.push(f.id)
    const title = f.deliverables?.title
    if (title && !entry.titles.includes(title)) entry.titles.push(title)
    if (f.viewed_at && (!entry.viewedAt || f.viewed_at < entry.viewedAt)) entry.viewedAt = f.viewed_at
    if (f.last_reminded_at && (!entry.reminded || f.last_reminded_at > entry.reminded)) entry.reminded = f.last_reminded_at
    videosByJob.set(jobId, entry)
  }
  for (const jobId of videoJobIds) {
    const hold = revisionHold.get(jobId)
    if (hold) skipped.push({ kind: 'video', what: videoFiles.find((f) => f.deliverables?.job_id === jobId)?.deliverables?.jobs?.name ?? jobId, reason: hold })
  }
  for (const [jobId, v] of videosByJob) {
    const client = v.client
    if (CLOSED_JOBS.has(v.status ?? '')) { skipped.push({ kind: 'video', what: v.jobName, reason: `job is ${v.status}` }); continue }
    if (!client?.email || !client.portal_token) { skipped.push({ kind: 'video', what: v.jobName, reason: 'no client email or portal link' }); continue }
    const blocked = blockedReason(client, true)
    if (blocked) { skipped.push({ kind: 'video', what: v.jobName, reason: blocked }); continue }
    if (!due(v.reminded)) { skipped.push({ kind: 'video', what: v.jobName, reason: 'followed up recently' }); continue }
    const daysSinceViewed = v.viewedAt ? Math.max(1, Math.floor((now - new Date(v.viewedAt).getTime()) / 86400000)) : null
    if (!dry) {
      if (!(await sendDeliveryReminderEmail(client.email, greet(client), v.jobName, v.titles, `${APP_URL}/portal/client/${client.portal_token}`, daysSinceViewed, client.id, jobId))) { errors.push(`video "${v.jobName}": email failed`); continue }
      await supabase.from('delivery_files').update({ last_reminded_at: stamp }).in('id', v.ids)
    }
    sent.push({ kind: 'video', what: `${v.jobName}: ${v.titles.join(', ')}`, to: client.email, ...(daysSinceViewed ? { viewedDaysAgo: daysSinceViewed } : {}) })
  }

  // ── Retainer shoot planning ────────────────────────────────
  const nzToday = new Date(now).toLocaleDateString('en-CA', { timeZone: 'Pacific/Auckland' })
  const nzDay = Number(nzToday.slice(8, 10))
  if (nzDay >= SHOOT_FIRST_DAY && nzDay <= SHOOT_LAST_DAY) {
    const monthKey = nzToday.slice(0, 7)
    const monthName = new Date(`${monthKey}-15T12:00:00Z`).toLocaleDateString('en-NZ', { month: 'long', timeZone: 'Pacific/Auckland' })
    const { data: retainers, error: retainerErr } = await supabase
      .from('clients')
      .select(`${CLIENT_COLS}, shoots_per_month, retainer_paused_from, last_shoot_reminded_at, events(date, shoot_outcome)`)
      .eq('client_category', 'retainer')
      // Real retainers are 'active'. A website enquiry for monthly content is
      // saved as a 'retainer' lead, and a 'past' client has finished.
      .eq('status', 'active')
      .eq('events.event_type', 'shoot')
    if (retainerErr) errors.push(retainerErr.message)

    const lookahead = new Date(now + SHOOT_LOOKAHEAD_DAYS * 86400000).toISOString()
    for (const c of (retainers ?? []) as unknown as (Client & { shoots_per_month: number | null; retainer_paused_from: string | null; last_shoot_reminded_at: string | null; events: { date: string; shoot_outcome: string | null }[] | null })[]) {
      const what = c.name
      if (c.retainer_paused_from && c.retainer_paused_from.slice(0, 7) <= monthKey) { skipped.push({ kind: 'shoot', what, reason: 'retainer paused' }); continue }
      if (!c.email) { skipped.push({ kind: 'shoot', what, reason: 'no client email' }); continue }
      const blocked = blockedReason(c, true)
      if (blocked) { skipped.push({ kind: 'shoot', what, reason: blocked }); continue }
      const dates = (c.events ?? []).filter((e) => e.shoot_outcome !== 'missed').map((e) => e.date)
      const thisMonth = dates.filter((d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Pacific/Auckland' }).slice(0, 7) === monthKey).length
      if (thisMonth >= (c.shoots_per_month || 1)) { skipped.push({ kind: 'shoot', what, reason: 'shoot already booked this month' }); continue }
      if (dates.some((d) => d > stamp && d < lookahead)) { skipped.push({ kind: 'shoot', what, reason: 'shoot coming up' }); continue }
      if (c.last_shoot_reminded_at && c.last_shoot_reminded_at >= daysAgo(SHOOT_COOLDOWN_DAYS)) { skipped.push({ kind: 'shoot', what, reason: 'followed up recently' }); continue }
      if (!dry) {
        if (!(await sendShootPlanningReminderEmail(c.email, greet(c), monthName, c.id))) { errors.push(`shoot "${what}": email failed`); continue }
        await supabase.from('clients').update({ last_shoot_reminded_at: stamp }).eq('id', c.id)
      }
      sent.push({ kind: 'shoot', what: `${what}: ${monthName} shoot`, to: c.email })
    }
  }

  if (sent.length && !dry) {
    await supabase.from('activities').insert(sent.map((s) => ({ action: 'follow_up_sent', details: `Follow-up sent to ${s.to} about the ${s.kind} "${s.what}"` })))
  }

  return NextResponse.json({ ok: errors.length === 0, dry, sent, skipped, errors }, { status: errors.length ? 500 : 200 })
}
