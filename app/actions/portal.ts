'use server'

import { revalidatePath } from 'next/cache'
import { sendApprovalConfirmationEmail, sendRevisionRequestEmail, sendAdminDeliveryViewedEmail, sendAdminDeliveryApprovedEmail, sendAdminRevisionRequestedEmail, sendAdminFileDownloadedEmail } from '@/lib/email'
import { isAdminViewing } from '@/lib/admin-ip'
import { isClientVisible } from '@/lib/delivery-visibility'
import { createAdminClient } from '@/lib/supabase-admin'
import { emitAssistantEvent } from '@/lib/tui/events'
import { getClientSession } from '@/lib/client-auth'
import { portalPeopleNames } from '@/lib/portal-people-names'

// The client portal is a PUBLIC page authenticated only by the unguessable
// portal_token in the URL. RLS no longer grants the anon role any access, so
// every read/write here goes through the service-role client AFTER we have
// matched the token to a client and confirmed the target row belongs to them.
// Never trust a jobId/fileId from the request without this ownership check.


type Admin = NonNullable<ReturnType<typeof createAdminClient>>

async function resolveClient(admin: Admin, portalToken: string): Promise<{ id: string; name: string; email: string | null; contact_person: string | null } | null> {
  if (!portalToken) return null
  const { data } = await admin.from('clients').select('id, name, email, contact_person').eq('portal_token', portalToken).single()
  return data ?? null
}

// The name of the person using the portal, for "requested by", "approved
// by" and the emails that follow.
//
//  - Signed in: that account's person (an extra person by their own name, the
//    main login as the contact person).
//  - On the emailed link, which is the same link for everyone: the name they
//    picked in the portal (`claimed`), accepted only if it is one of this
//    client's people.
//  - Otherwise, a client with one person is that person; with several it is
//    null, and the caller says "Someone at <client>" rather than guess.
async function whoIsAsking(admin: Admin, client: { id: string; contact_person: string | null }, claimed?: string | null): Promise<string | null> {
  const session = await getClientSession()
  if (session?.clientId === client.id) return session.personName ?? client.contact_person
  const people = await portalPeopleNames(admin, client).catch(() => [] as string[])
  const pick = claimed?.trim().toLowerCase()
  if (pick) {
    const match = people.find((p) => p.toLowerCase() === pick)
    if (match) return match
  }
  return people.length <= 1 ? (people[0] ?? client.contact_person) : null
}

/** "Sam Smith (Bainbridge)" for Arlo's emails, or the client alone. */
function withClient(by: string | null, clientName: string) {
  return by && by !== clientName ? `${by} (${clientName})` : clientName
}

// Confirms the job exists AND belongs to the token's client. Returns the job
// (with client details) or null when the token doesn't own it.
async function authorizeJob(admin: Admin, jobId: string, clientId: string) {
  const { data: job } = await admin
    .from('jobs')
    .select('id, name, client_id, revisions_used, revision_limit, clients(name, email)')
    .eq('id', jobId)
    .single()
  if (!job || job.client_id !== clientId) return null
  return job
}

type ApprovalFile = { id: string; original_name: string; share_token: string; delivery_status: string; mime_type?: string | null; version_label?: string | null }

const VIDEO_FILE = /\.(mp4|mov|m4v|webm|mkv)$/i

/**
 * Mark a delivered file approved and tell everyone who needs to know.
 *
 * Shared by the Approve button and by a client downloading a video without
 * approving it, which Arlo treats as the same thing: you do not take the file
 * away if you are not happy with it. `how` only changes the wording Arlo sees.
 */
// Whether this job already sent one of these emails in the last couple of
// hours. A client working through a batch (downloading 58 clips one after
// another, each of which approves itself) used to send 58 "approved" emails
// to them and 58 to Arlo. Now the first one goes and the rest of the run is
// quiet: every approval is still recorded on the job and in the activity feed.
const EMAIL_QUIET_MS = 2 * 60 * 60 * 1000
async function emailedRecently(admin: Admin, jobId: string, types: string[]) {
  const { data } = await admin
    .from('email_logs')
    .select('id')
    .eq('job_id', jobId)
    .in('type', types)
    .eq('status', 'sent')
    .gte('created_at', new Date(Date.now() - EMAIL_QUIET_MS).toISOString())
    .limit(1)
  return (data ?? []).length > 0
}

async function finishApproval(
  admin: Admin,
  { job, file, jobId, how, alsoIds, label, by }: {
    client: NonNullable<Awaited<ReturnType<typeof resolveClient>>>
    /** Who approved, from whoIsAsking. Null when it can't be told. */
    by: string | null
    job: NonNullable<Awaited<ReturnType<typeof authorizeJob>>>
    file: ApprovalFile
    jobId: string
    how: 'client' | 'download'
    // A photo set approved in one go: these ids are approved with `file`, and
    // `label` ("12 photos") names them in the emails, so the set sends one
    // round of emails rather than one per photo.
    alsoIds?: string[]
    label?: string
  },
) {
  const deliveryFileId = file.id
  await admin.from('delivery_files').update({
    delivery_status: 'approved',
    approved_at: new Date().toISOString(),
  }).in('id', [deliveryFileId, ...(alsoIds ?? [])])

  const fileName = label || file.original_name || 'a delivery file'
  const clientRel = job.clients as unknown as { name: string; email: string | null }
  const who = by ?? `Someone at ${clientRel.name}`

  const [, , adminViewing, quiet] = await Promise.all([
    admin.from('jobs').update({ status: 'approved' }).eq('id', jobId),
    admin.from('activities').insert({ action: 'delivery_approved', details: how === 'download' ? `Delivery approved automatically: ${who} downloaded "${fileName}"` : `${who} approved "${fileName}"`, job_id: jobId, client_id: job.client_id }),
    isAdminViewing(),
    emailedRecently(admin, jobId, ['approval', 'admin_delivery_approved']),
  ])

  // One notification and one pair of emails per run of approvals (above).
  if (quiet) return
  await admin.from('notifications').insert({ title: 'Delivery Approved', message: how === 'download' ? `${who} downloaded a cut for "${job.name}", so it was approved automatically` : `${who} approved a cut for "${job.name}"`, type: 'approved', job_id: jobId, client_id: job.client_id })
  if (!adminViewing) {
    await Promise.all([
      // A Final Delivery is the finished file, already in their hands: the
      // usual "I'll get your final files sorted" would promise something
      // that has already happened.
      clientRel.email ? sendApprovalConfirmationEmail(clientRel.email, clientRel.name, job.name, job.client_id, jobId, null, file.version_label === 'final_delivery', by) : Promise.resolve(),
      sendAdminDeliveryApprovedEmail(withClient(by, clientRel.name), job.name, fileName, jobId, job.client_id, by),
    ])
  }

  // Good news, and the one client action that doesn't need chasing — worth
  // recording, not worth a text mid-lesson.
  emitAssistantEvent(admin, {
    kind: 'client_action',
    key: `client_action:approved:${deliveryFileId}`,
    subject: `${withClient(by, clientRel.name)} ${how === 'download' ? 'downloaded (and so approved)' : 'approved'} a cut on ${job.name}`,
    severity: 'low',
    detail: { job_id: jobId, file: fileName },
  })
}

export async function approveDelivery(deliveryFileId: string, jobId: string, portalToken: string, claimedName?: string | null) {
  const admin = createAdminClient()
  if (!admin) return { error: 'Server misconfigured.' }

  const client = await resolveClient(admin, portalToken)
  if (!client) return { error: 'Not authorised.' }
  const job = await authorizeJob(admin, jobId, client.id)
  if (!job) return { error: 'Not authorised.' }

  // Make sure the file actually belongs to this job before touching it.
  const [{ data: file }, by] = await Promise.all([
    admin
      .from('delivery_files')
      .select('id, original_name, share_token, delivery_status, mime_type, version_label, deliverables(job_id)')
      .eq('id', deliveryFileId)
      .single(),
    whoIsAsking(admin, client, claimedName),
  ])
  const fileJobId = (file?.deliverables as unknown as { job_id: string } | null)?.job_id
  if (!file || fileJobId !== jobId || !isClientVisible(file.delivery_status)) return { error: 'Not authorised.' }
  // Already approved (a second tap, or a second tab): nothing changes, so
  // nothing is sent. This used to email the client and Arlo again and set the
  // job back to approved even if it had moved on to delivered since.
  if (file.delivery_status === 'approved') return { success: true }

  await finishApproval(admin, { client, job, file: { ...file, id: deliveryFileId }, jobId, how: 'client', by })

  revalidatePath('/portal/')
  return { success: true }
}

// Approve a deliverable's photos together. The portal shows them as one
// gallery with one Approve, so this approves every photo in the set that is
// still awaiting a decision, with one round of emails.
export async function approveDeliveries(deliveryFileIds: string[], jobId: string, portalToken: string, claimedName?: string | null) {
  if (!deliveryFileIds.length) return { error: 'Nothing to approve.' }
  const admin = createAdminClient()
  if (!admin) return { error: 'Server misconfigured.' }

  const client = await resolveClient(admin, portalToken)
  if (!client) return { error: 'Not authorised.' }
  const job = await authorizeJob(admin, jobId, client.id)
  if (!job) return { error: 'Not authorised.' }

  const [{ data: files }, by] = await Promise.all([
    admin
      .from('delivery_files')
      .select('id, original_name, share_token, delivery_status, mime_type, version_label, deliverables(job_id)')
      .in('id', deliveryFileIds),
    whoIsAsking(admin, client, claimedName),
  ])
  const mine = (files ?? []).filter((f) => (f.deliverables as unknown as { job_id: string } | null)?.job_id === jobId)
  if (mine.length !== deliveryFileIds.length) return { error: 'Not authorised.' }
  const waiting = mine.filter((f) => f.delivery_status === 'sent' || f.delivery_status === 'viewed')
  if (!waiting.length) return { success: true }

  const [first, ...rest] = waiting
  await finishApproval(admin, {
    client, job, jobId, how: 'client', by,
    file: first,
    alsoIds: rest.map((f) => f.id),
    label: waiting.length === 1 ? first.original_name : `${waiting.length} photos`,
  })

  revalidatePath('/portal/')
  return { success: true }
}

export async function requestDeliverableRevision(prevState: { error?: string; success?: boolean } | undefined, formData: FormData) {
  const deliverableId = formData.get('deliverableId') as string
  const portalToken = formData.get('portalToken') as string
  const request = (formData.get('request') as string)?.trim()
  const fileId = (formData.get('fileId') as string | null) || null
  const claimedName = (formData.get('who') as string | null) || null

  if (!deliverableId) return { error: 'Missing deliverable.' }
  if (!fileId) return { error: 'Choose which video or photo this is about.' }
  if (!request) return { error: 'Please describe the changes you need.' }

  const admin = createAdminClient()
  if (!admin) return { error: 'Server misconfigured.' }
  const client = await resolveClient(admin, portalToken)
  if (!client) return { error: 'Not authorised.' }

  const { data: deliverable } = await admin
    .from('deliverables')
    .select('id, title, job_id, revision_limit, revisions_used')
    .eq('id', deliverableId)
    .single()

  if (!deliverable) return { error: 'Deliverable not found.' }

  const job = await authorizeJob(admin, deliverable.job_id, client.id)
  if (!job) return { error: 'Not authorised.' }

  // The file comes from the browser, so it must belong to this deliverable.
  const [{ data: file }, requestedBy] = await Promise.all([
    admin.from('delivery_files').select('id, original_name, delivery_status').eq('id', fileId).eq('deliverable_id', deliverableId).maybeSingle(),
    whoIsAsking(admin, client, claimedName),
  ])
  if (!file || !isClientVisible(file.delivery_status)) return { error: 'That file is no longer here. Refresh the page and try again.' }

  const limit = deliverable.revision_limit ?? 2
  const used = deliverable.revisions_used ?? 0
  if (used >= limit) return { error: `Revision limit reached (${limit} round${limit !== 1 ? 's' : ''}).` }

  const round = used + 1
  const clientRel = job.clients as unknown as { name: string; email: string | null }
  const who = requestedBy ?? `Someone at ${clientRel?.name || 'the client'}`

  const { data: newRevision } = await admin
    .from('revisions').insert({ job_id: job.id, deliverable_id: deliverableId, delivery_file_id: file.id, requested_by: requestedBy, round, request }).select('id').single()

  await Promise.all([
    admin.from('deliverables').update({ revisions_used: round }).eq('id', deliverableId),
    admin.from('jobs').update({ status: 'editing' }).eq('id', job.id),
    admin.from('activities').insert({
      action: 'revision_requested',
      details: `${who} requested revision round ${round} on "${file.original_name}" (${deliverable.title})`,
      job_id: job.id,
      client_id: job.client_id,
    }),
    admin.from('notifications').insert({
      title: 'Revision Requested',
      message: `${who} requested changes on "${file.original_name}" for "${job.name}" (round ${round})`,
      type: 'revision_request',
      job_id: job.id,
      client_id: job.client_id,
    }),
  ])

  const adminViewing = await isAdminViewing()
  if (!adminViewing) {
    await Promise.all([
      clientRel?.email ? sendRevisionRequestEmail(clientRel.email, clientRel.name, job.name, round, job.client_id, job.id, null, { by: requestedBy, request, fileName: file.original_name }) : Promise.resolve(),
      sendAdminRevisionRequestedEmail(withClient(requestedBy, clientRel?.name || 'Your client'), `${job.name} — ${file.original_name}`, round, request, job.id, job.client_id, newRevision?.id, requestedBy),
    ])
  }

  emitAssistantEvent(admin, {
    kind: 'client_action',
    key: `client_action:revision:${deliverableId}:${round}`,
    subject: `${withClient(requestedBy, clientRel?.name || 'A client')} requested changes on "${file.original_name}" (${deliverable.title}) for ${job.name} (round ${round}): ${request.slice(0, 140)}`,
    severity: 'high',
    urgent: true,
    detail: { job_id: job.id, deliverable_id: deliverableId, delivery_file_id: file.id, round },
  })

  revalidatePath('/portal/')
  return { success: true }
}

// Every file of a job the client has just seen, in one call: one status
// update, one notification and one email, where a file-at-a-time loop sent
// Arlo an email per photo.
export async function markViewedMany(deliveryFileIds: string[], jobId: string, portalToken: string, claimedName?: string | null) {
  if (!deliveryFileIds.length) return
  const admin = createAdminClient()
  if (!admin) return

  const client = await resolveClient(admin, portalToken)
  if (!client) return
  const job = await authorizeJob(admin, jobId, client.id)
  if (!job) return

  const { data: files } = await admin
    .from('delivery_files')
    .select('id, delivery_status, original_name, deliverables(job_id)')
    .in('id', deliveryFileIds)
  const fresh = (files ?? []).filter((f) =>
    (f.deliverables as unknown as { job_id: string } | null)?.job_id === jobId && f.delivery_status === 'sent')
  if (!fresh.length) return

  // Don't mark as viewed or notify when the studio owner is the one viewing.
  if (await isAdminViewing()) return

  const clientRel = job.clients as unknown as { name: string } | null
  const by = await whoIsAsking(admin, client, claimedName)
  const what = fresh.length === 1 ? (fresh[0].original_name || 'a delivery file') : `${fresh.length} files`
  await Promise.all([
    admin.from('delivery_files').update({ delivery_status: 'viewed', viewed_at: new Date().toISOString() }).in('id', fresh.map((f) => f.id)),
    admin.from('notifications').insert({ title: 'Portal Viewed', message: `${by ?? 'Client'} viewed delivery for "${job.name}"`, type: 'portal_viewed', job_id: jobId, client_id: job.client_id }),
    sendAdminDeliveryViewedEmail(withClient(by, clientRel?.name || 'Your client'), job.name, what, jobId, job.client_id),
  ])
}

// Returns { approved: true } when this download also approved the video, so the
// portal can refresh the card.
export async function markDownloaded(deliveryFileId: string, jobId: string, portalToken: string, claimedName?: string | null): Promise<{ approved?: boolean } | void> {
  const admin = createAdminClient()
  if (!admin) return

  const client = await resolveClient(admin, portalToken)
  if (!client) return
  const job = await authorizeJob(admin, jobId, client.id)
  if (!job) return

  const { data: file } = await admin
    .from('delivery_files')
    .select('id, original_name, share_token, delivery_status, mime_type, archived_at, version_label, deliverables(job_id)')
    .eq('id', deliveryFileId)
    .single()
  const fileJobId = (file?.deliverables as unknown as { job_id: string } | null)?.job_id
  if (!file || fileJobId !== jobId || !isClientVisible(file.delivery_status)) return

  const adminViewing = await isAdminViewing()
  // Don't notify when the studio owner is the one downloading.
  if (adminViewing) return

  // Taking a video away with you counts as signing it off: someone unhappy
  // with a cut asks for changes instead. Only a video that is still awaiting a
  // decision, so a photo, a PDF or an already-approved cut changes nothing.
  const isVideo = !!file.mime_type?.startsWith('video/') || VIDEO_FILE.test(file.original_name || '')
  const awaitingDecision = file.delivery_status === 'sent' || file.delivery_status === 'viewed'
  // Raw footage is never signed off, so taking it signs nothing.
  const autoApprove = isVideo && awaitingDecision && !file.archived_at && file.version_label !== 'raw_files'
  const by = await whoIsAsking(admin, client, claimedName)
  if (autoApprove) {
    await finishApproval(admin, { client, job, file: { id: deliveryFileId, original_name: file.original_name, share_token: file.share_token, delivery_status: file.delivery_status, mime_type: file.mime_type, version_label: file.version_label }, jobId, how: 'download', by })
    revalidatePath('/portal/')
  }

  const fileName = file.original_name || 'a delivery file'
  const clientRel = job.clients as unknown as { name: string } | null
  // An auto-approval has already notified (once per run, above). Otherwise
  // one notification and email per run of downloads, not one per file.
  const quiet = autoApprove || await emailedRecently(admin, jobId, ['admin_file_downloaded'])
  await Promise.all([
    admin.from('activities').insert({ action: 'delivery_downloaded', details: `${by ?? 'Client'} downloaded "${fileName}"`, job_id: jobId, client_id: job.client_id }),
    quiet ? Promise.resolve() : admin.from('notifications').insert({ title: 'File Downloaded', message: `${by ?? 'Client'} downloaded "${fileName}" for "${job.name}"`, type: 'delivery_downloaded', job_id: jobId, client_id: job.client_id }),
    quiet ? Promise.resolve() : sendAdminFileDownloadedEmail(withClient(by, clientRel?.name || 'Your client'), job.name, fileName, jobId, job.client_id),
  ])
  return autoApprove ? { approved: true } : undefined
}

// A client opening a document in their portal (the card is expanded). Records
// the first and latest view so the document page and the Documents list can
// show it, and tells Arlo the first time. His own visits do not count.
export async function recordDocumentView(docId: string, portalToken: string) {
  const admin = createAdminClient()
  if (!admin) return
  const client = await resolveClient(admin, portalToken)
  if (!client) return
  if (await isAdminViewing()) return

  const { data: doc } = await admin.from('documents').select('id, name, client_id, viewed_at, view_count, sent_at').eq('id', docId).single()
  if (!doc || !doc.sent_at || doc.client_id !== client.id) return

  const now = new Date().toISOString()
  await admin.from('documents').update({
    viewed_at: doc.viewed_at ?? now,
    last_viewed_at: now,
    view_count: (doc.view_count ?? 0) + 1,
  }).eq('id', doc.id)

  if (!doc.viewed_at) {
    await Promise.all([
      admin.from('activities').insert({ action: 'document_viewed', details: `${client.name} opened "${doc.name}"`, client_id: client.id }),
      admin.from('notifications').insert({ title: 'Document opened', message: `${client.name} opened "${doc.name}"`, type: 'document_viewed', client_id: client.id }),
    ])
  }
}
