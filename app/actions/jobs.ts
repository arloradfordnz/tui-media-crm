'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { createServerSupabaseClient } from '@/lib/supabase'
import { sendRevisionResponseEmail } from '@/lib/email'
import type { DuplicateJobMatch } from '@/lib/job-naming'
import { removeShootEvent } from '@/lib/job-calendar'
import { after } from 'next/server'
// What a job save does lives in lib/crm/jobs.ts, which the MCP tools call too.
import { createJob as createJobRecord, updateJob as updateJobRecord, setJobStatus } from '@/lib/crm/jobs'

export async function createJob(
  prevState: { error?: string; duplicate?: DuplicateJobMatch } | undefined,
  formData: FormData
) {
  const name = formData.get('name') as string
  const clientId = formData.get('clientId') as string
  const tasksJson = formData.get('tasks') as string
  const deliverablesJson = formData.get('deliverables') as string
  // The answers to the type-specific step. Everything with a column of its own
  // goes to that column; the rest arrives already formatted as `notes`.
  //
  // Retainer terms and lead economics belong to the CLIENT, not to one month of
  // work — the wizard asks them here because this is when they come up, and
  // they are written back to the client record so the next month's job, the
  // content backlog and the assistant all read the same numbers.
  const clientMonthlyRetainer = formData.get('clientMonthlyRetainer') as string | null
  const clientVideosPerMonth = formData.get('clientVideosPerMonth') as string | null
  const clientShootsPerMonth = formData.get('clientShootsPerMonth') as string | null
  const clientCustomerValue = formData.get('clientCustomerValue') as string | null

  if (!name || !clientId) return { error: 'Job name and client are required.' }

  // Parse the JSON payloads up front so malformed input returns a form error
  // instead of throwing mid-flight after the job row has been created.
  let parsedTasks: { phase: string; title: string }[] | null = null
  let parsedDeliverables: { title: string; description?: string }[] | null = null
  try {
    if (tasksJson) parsedTasks = JSON.parse(tasksJson)
    if (deliverablesJson) parsedDeliverables = JSON.parse(deliverablesJson)
  } catch {
    return { error: 'Invalid tasks or deliverables data — please retry.' }
  }

  // Write the client-level answers back, skipping any the form left blank so a
  // half-filled wizard can't erase a figure that was already on the record.
  const clientPatch: { monthly_retainer?: number; videos_per_month?: number; shoots_per_month?: number; customer_value?: number } = {}
  if (clientMonthlyRetainer) clientPatch.monthly_retainer = parseFloat(clientMonthlyRetainer)
  if (clientVideosPerMonth) clientPatch.videos_per_month = parseInt(clientVideosPerMonth, 10)
  if (clientShootsPerMonth) clientPatch.shoots_per_month = parseInt(clientShootsPerMonth, 10)
  if (clientCustomerValue) clientPatch.customer_value = parseFloat(clientCustomerValue)

  const quoteValue = formData.get('quoteValue') as string
  const expectedAmount = formData.get('expectedAmount') as string

  const supabase = await createServerSupabaseClient()
  const res = await createJobRecord(supabase, {
    name,
    clientId,
    jobType: formData.get('jobType') as string,
    shootDate: formData.get('shootDate') as string,
    shootLocation: formData.get('shootLocation') as string,
    quoteValue: quoteValue ? parseFloat(quoteValue) : null,
    expectedAmount: expectedAmount ? parseFloat(expectedAmount) : null,
    expectedPaymentDate: formData.get('expectedPaymentDate') as string,
    notes: formData.get('notes') as string,
    // Only sent on a video ad project, so a retainer never writes nulls over
    // columns its form never showed.
    campaign: formData.has('adPlatform')
      ? {
          adPlatform: formData.get('adPlatform') as string,
          adAccountRef: formData.get('adAccountRef') as string,
          adSpendBudget: formData.get('adSpendBudget') ? parseFloat(formData.get('adSpendBudget') as string) : null,
          campaignLaunchedAt: formData.get('campaignLaunchedAt') as string,
        }
      : undefined,
    tasks: parsedTasks,
    deliverables: parsedDeliverables,
    clientPatch,
    confirmDuplicate: formData.get('confirmDuplicate') === 'true',
    locationPick: {
      id: (formData.get('shootLocationPlaceId') as string) || null,
      main: (formData.get('shootLocationMain') as string) || '',
      secondary: (formData.get('shootLocationSecondary') as string) || '',
    },
    locationSession: (formData.get('shootLocationSession') as string) || undefined,
  }, after)
  if (res.error !== undefined) return { error: res.error }
  if (res.duplicate) return { duplicate: res.duplicate }

  revalidatePath('/dashboard/jobs')
  revalidatePath('/dashboard/calendar')
  revalidatePath('/dashboard')
  redirect('/dashboard/jobs')
}

export async function updateJob(prevState: { error?: string } | undefined, formData: FormData) {
  const jobId = formData.get('jobId') as string
  const name = formData.get('name') as string
  const shootDate = formData.get('shootDate') as string
  const quoteValue = formData.get('quoteValue') as string
  const expectedAmount = formData.get('expectedAmount') as string
  const estimatedHours = formData.get('estimatedHours') as string
  const status = formData.get('status') as string
  const adSpendBudget = formData.get('adSpendBudget') as string | null

  if (!name) return { error: 'Job name is required.' }

  const supabase = await createServerSupabaseClient()
  const res = await updateJobRecord(supabase, jobId, {
    name,
    shootDate: shootDate || null,
    // The job page edits locations in its own Shoot locations card (which
    // keeps shoot_location equal to the first one), so this form no longer
    // sends the field. Absent must mean "leave it", not "clear it".
    ...(formData.has('shootLocation') ? { shootLocation: (formData.get('shootLocation') as string) || null } : {}),
    quoteValue: quoteValue ? parseFloat(quoteValue) : null,
    expectedAmount: expectedAmount ? parseFloat(expectedAmount) : null,
    expectedPaymentDate: (formData.get('expectedPaymentDate') as string) || null,
    estimatedHours: estimatedHours ? parseFloat(estimatedHours) : 0,
    notes: (formData.get('notes') as string) || null,
    ...(status ? { status } : {}),
    // The campaign block only renders on video ad projects, so on every other
    // job these keys are absent from the FormData entirely. Keying off
    // `has()` rather than the parsed value is what keeps a save on a wedding
    // from writing six nulls over columns it was never shown — and, more to
    // the point, keeps a *cleared* date on a video ad project (present but
    // empty, which must write null) distinguishable from a field that was
    // never on the form at all.
    ...(formData.has('adPlatform')
      ? {
          campaign: {
            adPlatform: formData.get('adPlatform') as string,
            adAccountRef: formData.get('adAccountRef') as string,
            adSpendBudget: adSpendBudget ? parseFloat(adSpendBudget) : null,
            campaignLaunchedAt: formData.get('campaignLaunchedAt') as string,
            campaignEndsAt: formData.get('campaignEndsAt') as string,
            handoverAt: formData.get('handoverAt') as string,
          },
        }
      : {}),
  })
  if (res.error) return { error: res.error }

  revalidatePath('/dashboard/jobs')
  revalidatePath(`/dashboard/jobs/${jobId}`)
  revalidatePath('/dashboard/calendar')
  redirect(`/dashboard/jobs/${jobId}`)
}

export async function updateJobStatus(jobId: string, newStatus: string) {
  const supabase = await createServerSupabaseClient()
  await setJobStatus(supabase, jobId, newStatus)

  revalidatePath('/dashboard/jobs')
  revalidatePath(`/dashboard/jobs/${jobId}`)
  revalidatePath('/dashboard')
}

export async function deleteJob(jobId: string) {
  const supabase = await createServerSupabaseClient()
  // Before the job row goes: events.job_id is ON DELETE SET NULL, so deleting
  // the job would otherwise leave its shoot on the calendar detached from
  // anything, with no way to tell what it was for.
  await removeShootEvent(supabase, jobId)
  await supabase.from('jobs').delete().eq('id', jobId)
  revalidatePath('/dashboard/jobs')
  revalidatePath('/dashboard/calendar')
  revalidatePath('/dashboard')
  redirect('/dashboard/jobs')
}

export async function toggleTask(taskId: string, completed: boolean) {
  const supabase = await createServerSupabaseClient()
  const { data: task } = await supabase.from('job_tasks').select('job_id').eq('id', taskId).single()
  if (!task) return
  await supabase.from('job_tasks').update({ completed }).eq('id', taskId)
  revalidatePath(`/dashboard/jobs/${task.job_id}`)
  revalidatePath('/dashboard')
}

export async function addRevision(prevState: { error?: string } | undefined, formData: FormData) {
  const jobId = formData.get('jobId') as string
  const request = formData.get('request') as string
  const fileId = (formData.get('fileId') as string | null) || null

  if (!fileId) return { error: 'Choose which video or photo the changes are for.' }
  if (!request) return { error: 'Please describe the changes requested.' }

  const supabase = await createServerSupabaseClient()
  // Every revision is about one file. Its deliverable comes from the file, and
  // the join to deliverables confirms the file is on this job.
  const [{ data: job }, { data: file }] = await Promise.all([
    supabase.from('jobs').select('revisions_used, client_id, name').eq('id', jobId).single(),
    supabase.from('delivery_files').select('id, original_name, deliverables!inner(id, title, revisions_used, job_id)').eq('id', fileId).eq('deliverables.job_id', jobId).maybeSingle(),
  ])
  if (!job) return { error: 'Job not found.' }
  if (!file) return { error: 'That file is not on this job.' }
  const deliverable = file.deliverables as unknown as { id: string; title: string; revisions_used: number | null }

  // Tied to a video, the round counts that video's rounds, the same as a
  // request from the portal. Either way the job's own tally still goes up.
  const jobUsed = job.revisions_used + 1
  const round = (deliverable.revisions_used ?? 0) + 1
  const label = `"${file.original_name}" round ${round}`

  await Promise.all([
    supabase.from('revisions').insert({ job_id: jobId, deliverable_id: deliverable.id, delivery_file_id: file.id, round, request }),
    supabase.from('jobs').update({ revisions_used: jobUsed }).eq('id', jobId),
    supabase.from('deliverables').update({ revisions_used: round }).eq('id', deliverable.id),
    supabase.from('activities').insert({ action: 'revision_requested', details: `${label} requested`, job_id: jobId, client_id: job.client_id }),
    supabase.from('notifications').insert({ title: 'Revision Requested', message: `${label} for "${job.name}"`, type: 'revision_request', job_id: jobId, client_id: job.client_id }),
  ])

  revalidatePath(`/dashboard/jobs/${jobId}`)
  return {}
}

// Accept, decline, or reply to a client revision request. Accept/decline set the
// revision status; a plain reply keeps it pending. The client is emailed either way.
export async function respondToRevision(
  revisionId: string,
  jobId: string,
  response: 'accepted' | 'declined' | 'reply',
  reply?: string,
) {
  const trimmedReply = (reply ?? '').trim()
  if (response === 'reply' && !trimmedReply) return { error: 'Please write a reply first.' }

  const supabase = await createServerSupabaseClient()
  const { data: revision } = await supabase
    .from('revisions')
    .select('id, round, status, job_id, requested_by')
    .eq('id', revisionId)
    .single()
  if (!revision || revision.job_id !== jobId) return { error: 'Revision not found.' }

  const { data: job } = await supabase
    .from('jobs')
    .select('id, name, client_id, clients(name, email)')
    .eq('id', jobId)
    .single()
  if (!job) return { error: 'Job not found.' }

  const update: Record<string, unknown> = { responded_at: new Date().toISOString() }
  if (response !== 'reply') update.status = response
  if (trimmedReply) update.reply = trimmedReply

  const { error: updateError } = await supabase.from('revisions').update(update).eq('id', revisionId)
  if (updateError) return { error: updateError.message }

  const verb = response === 'reply' ? 'replied to' : response
  await supabase.from('activities').insert({
    action: response === 'reply' ? 'revision_replied' : `revision_${response}`,
    details: `Revision round ${revision.round}${revision.requested_by ? ` from ${revision.requested_by}` : ''} ${verb}`,
    job_id: jobId,
    client_id: job.client_id,
  })

  const clientRel = job.clients as unknown as { name: string; email: string | null } | null
  if (clientRel?.email) {
    await sendRevisionResponseEmail(
      clientRel.email,
      clientRel.name,
      job.name,
      revision.round,
      response,
      trimmedReply || null,
      job.client_id ?? undefined,
      jobId,
      null,
      (revision.requested_by as string | null) ?? null,
    )
  }

  revalidatePath(`/dashboard/jobs/${jobId}`)
  return { success: true, emailed: !!clientRel?.email }
}
