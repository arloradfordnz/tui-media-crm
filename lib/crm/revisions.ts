import type { SupabaseClient } from '@supabase/supabase-js'
import { sendRevisionResponseEmail } from '@/lib/email'

// Revision requests: the one implementation behind the job page
// (app/actions/jobs.ts) and Tui's tools.

type Db = SupabaseClient

/** Log a revision against one file, counting it toward that video's rounds. */
export async function addRevision(db: Db, jobId: string, fileId: string, request: string): Promise<{ error?: string; round?: number; file?: string }> {
  if (!fileId) return { error: 'Choose which video or photo the changes are for.' }
  if (!request?.trim()) return { error: 'Please describe the changes requested.' }

  // Every revision is about one file. Its deliverable comes from the file, and
  // the join to deliverables confirms the file is on this job.
  const [{ data: job }, { data: file }] = await Promise.all([
    db.from('jobs').select('revisions_used, client_id, name').eq('id', jobId).single(),
    db.from('delivery_files').select('id, original_name, deliverables!inner(id, title, revisions_used, job_id)').eq('id', fileId).eq('deliverables.job_id', jobId).maybeSingle(),
  ])
  if (!job) return { error: 'Job not found.' }
  if (!file) return { error: 'That file is not on this job.' }
  const deliverable = file.deliverables as unknown as { id: string; title: string; revisions_used: number | null }

  // Tied to a video, the round counts that video's rounds, the same as a
  // request from the portal. Either way the job's own tally still goes up.
  const jobUsed = job.revisions_used + 1
  const round = (deliverable.revisions_used ?? 0) + 1
  const label = `"${file.original_name}" round ${round}`

  const { error } = await db.from('revisions').insert({ job_id: jobId, deliverable_id: deliverable.id, delivery_file_id: file.id, round, request })
  if (error) return { error: error.message }
  await Promise.all([
    db.from('jobs').update({ revisions_used: jobUsed }).eq('id', jobId),
    db.from('deliverables').update({ revisions_used: round }).eq('id', deliverable.id),
    db.from('activities').insert({ action: 'revision_requested', details: `${label} requested`, job_id: jobId, client_id: job.client_id }),
    db.from('notifications').insert({ title: 'Revision Requested', message: `${label} for "${job.name}"`, type: 'revision_request', job_id: jobId, client_id: job.client_id }),
  ])
  return { round, file: file.original_name as string }
}

export type RevisionResponse = 'accepted' | 'declined' | 'reply'

// Accept, decline, or reply to a client revision request. Accept/decline set the
// revision status; a plain reply keeps it pending. The client is emailed either way.
export async function answerRevision(
  db: Db,
  revisionId: string,
  response: RevisionResponse,
  reply?: string | null,
  /** When given, the revision must be on this job. */
  onJobId?: string,
): Promise<{ error: string; emailed?: undefined } | { error?: undefined; emailed: string | null }> {
  const trimmedReply = (reply ?? '').trim()
  if (response === 'reply' && !trimmedReply) return { error: 'Please write a reply first.' }

  const { data: revision } = await db.from('revisions').select('id, round, status, job_id, requested_by').eq('id', revisionId).single()
  if (!revision || (onJobId && revision.job_id !== onJobId)) return { error: 'Revision not found.' }
  const jobId = revision.job_id as string

  const { data: job } = await db.from('jobs').select('id, name, client_id, clients(name, email)').eq('id', jobId).single()
  if (!job) return { error: 'Job not found.' }

  const update: Record<string, unknown> = { responded_at: new Date().toISOString() }
  if (response !== 'reply') update.status = response
  if (trimmedReply) update.reply = trimmedReply

  const { error: updateError } = await db.from('revisions').update(update).eq('id', revisionId)
  if (updateError) return { error: updateError.message }

  const verb = response === 'reply' ? 'replied to' : response
  await db.from('activities').insert({
    action: response === 'reply' ? 'revision_replied' : `revision_${response}`,
    details: `Revision round ${revision.round}${revision.requested_by ? ` from ${revision.requested_by}` : ''} ${verb}`,
    job_id: jobId,
    client_id: job.client_id,
  })

  const client = job.clients as unknown as { name: string; email: string | null } | null
  if (client?.email) {
    await sendRevisionResponseEmail(
      client.email, client.name, job.name, revision.round, response, trimmedReply || null,
      job.client_id ?? undefined, jobId, null, (revision.requested_by as string | null) ?? null,
    )
  }
  return { emailed: client?.email ?? null }
}
