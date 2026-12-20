'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { createServerSupabaseClient } from '@/lib/supabase'
import { sendRevisionResponseEmail } from '@/lib/email'
import { findDuplicateJobName, type DuplicateJobMatch } from '@/lib/job-naming'
import { syncShootEvent, removeShootEvent } from '@/lib/job-calendar'
import { after } from 'next/server'
import { createAdminClient } from '@/lib/supabase-admin'
import { addFirstLocation } from '@/lib/job-locations'

export async function createJob(
  prevState: { error?: string; duplicate?: DuplicateJobMatch } | undefined,
  formData: FormData
) {
  const name = formData.get('name') as string
  const clientId = formData.get('clientId') as string
  const jobType = formData.get('jobType') as string
  const shootDate = formData.get('shootDate') as string
  const shootLocation = formData.get('shootLocation') as string
  const quoteValue = formData.get('quoteValue') as string
  const expectedAmount = formData.get('expectedAmount') as string
  const expectedPaymentDate = formData.get('expectedPaymentDate') as string
  const tasksJson = formData.get('tasks') as string
  const deliverablesJson = formData.get('deliverables') as string
  const confirmDuplicate = formData.get('confirmDuplicate') === 'true'
  // The answers to the type-specific step. Everything with a column of its own
  // goes to that column; the rest arrives already formatted as `notes`.
  const notes = formData.get('notes') as string
  const adPlatform = formData.get('adPlatform') as string | null
  const adAccountRef = formData.get('adAccountRef') as string | null
  const adSpendBudget = formData.get('adSpendBudget') as string | null
  const campaignLaunchedAt = formData.get('campaignLaunchedAt') as string | null
  // Retainer terms and lead economics belong to the CLIENT, not to one month
  // of work — the wizard asks them here because this is when they come up, and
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

  const supabase = await createServerSupabaseClient()

  // Same job name for the same client, e.g. creating "July Content" when
  // "Team Bainbridge — July Content" already exists, is almost always a
  // mistake (or a duplicate of what's already tracked), not an intentional
  // second job. Two different clients sharing a month-based name is normal
  // and isn't flagged. Skipped once the form resubmits with confirmDuplicate.
  if (!confirmDuplicate) {
    const dup = await findDuplicateJobName(supabase, clientId, name)
    if (dup) return { duplicate: dup }
  }

  const { data: job, error } = await supabase.from('jobs').insert({
    name,
    client_id: clientId,
    job_type: jobType || null,
    shoot_date: shootDate ? new Date(shootDate).toISOString() : null,
    shoot_location: shootLocation || null,
    quote_value: quoteValue ? parseFloat(quoteValue) : null,
    expected_amount: expectedAmount ? parseFloat(expectedAmount) : null,
    expected_payment_date: expectedPaymentDate || null,
    notes: notes || null,
    // Only sent on a video ad project, so a retainer never writes nulls over
    // columns its form never showed. Leaving campaign_ends_at unset lets the
    // DB trigger derive it as a month after launch.
    ...(formData.has('adPlatform')
      ? {
          ad_platform: adPlatform || null,
          ad_account_ref: adAccountRef || null,
          ad_spend_budget: adSpendBudget ? parseFloat(adSpendBudget) : null,
          campaign_launched_at: campaignLaunchedAt ? new Date(campaignLaunchedAt).toISOString() : null,
        }
      : {}),
  }).select('id').single()

  if (error || !job) return { error: error?.message || 'Failed to create job.' }

  // The first shoot location, with its return km for the mileage log. A maps
  // lookup is a second or so, so it runs after the redirect rather than
  // holding up "the new job took a while to show up".
  if (shootLocation?.trim()) {
    const pick = {
      id: (formData.get('shootLocationPlaceId') as string) || null,
      main: (formData.get('shootLocationMain') as string) || '',
      secondary: (formData.get('shootLocationSecondary') as string) || '',
      text: shootLocation.trim(),
    }
    const session = (formData.get('shootLocationSession') as string) || undefined
    const jobId = job.id
    after(async () => {
      const db = createAdminClient()
      if (db) await addFirstLocation(db, jobId, pick, session, shootDate || null).catch((e) => console.error('[jobs] first location failed', e))
    })
  }

  if (parsedTasks) {
    if (parsedTasks.length > 0) {
      await supabase.from('job_tasks').insert(
        parsedTasks.map((t, i) => ({ job_id: job.id, phase: t.phase, title: t.title, sort_order: i }))
      )
    }
  } else if (jobType) {
    const { data: template } = await supabase
      .from('job_templates')
      .select('id, template_tasks(phase, title, sort_order), template_deliverables(title, description, sort_order)')
      .eq('job_type', jobType)
      .single()

    if (template) {
      const templateTasks = template.template_tasks as { phase: string; title: string; sort_order: number }[]
      const templateDeliverables = template.template_deliverables as { title: string; description: string | null; sort_order: number }[]
      await Promise.all([
        templateTasks?.length
          ? supabase.from('job_tasks').insert(
              templateTasks.map((t) => ({ job_id: job.id, phase: t.phase, title: t.title, sort_order: t.sort_order }))
            ).then(() => null)
          : Promise.resolve(null),
        // Skipped when the wizard already built the list — a retainer month's
        // deliverables are its own answers (n videos across the chosen
        // platforms), not the template's.
        templateDeliverables?.length && !parsedDeliverables?.length
          ? supabase.from('deliverables').insert(
              templateDeliverables.map((d) => ({ job_id: job.id, title: d.title, description: d.description }))
            ).then(() => null)
          : Promise.resolve(null),
      ])
    }
  }

  if (parsedDeliverables && parsedDeliverables.length > 0) {
    await supabase.from('deliverables').insert(
      parsedDeliverables.map((d) => ({ job_id: job.id, title: d.title, description: d.description || null }))
    )
  }

  // Write the client-level answers back, skipping any the form left blank so a
  // half-filled wizard can't erase a figure that was already on the record.
  const clientPatch: Record<string, number> = {}
  if (clientMonthlyRetainer) clientPatch.monthly_retainer = parseFloat(clientMonthlyRetainer)
  if (clientVideosPerMonth) clientPatch.videos_per_month = parseInt(clientVideosPerMonth, 10)
  if (clientShootsPerMonth) clientPatch.shoots_per_month = parseInt(clientShootsPerMonth, 10)
  if (clientCustomerValue) clientPatch.customer_value = parseFloat(clientCustomerValue)

  // None of these three depends on the others, and every one of them is a
  // round trip the browser is sitting on: `redirect()` from a server action
  // makes the caller wait for the destination to render, so the action's own
  // latency is felt directly as "the new job took a while to show up".
  await Promise.all([
    supabase.from('activities').insert({
      action: 'job_created',
      details: `Job "${name}" created`,
      job_id: job.id,
      client_id: clientId,
    }),
    Object.keys(clientPatch).length > 0
      ? supabase.from('clients').update(clientPatch).eq('id', clientId)
      : Promise.resolve(),
    syncShootEvent(supabase, job.id),
  ])

  revalidatePath('/dashboard/jobs')
  revalidatePath('/dashboard/calendar')
  revalidatePath('/dashboard')
  redirect('/dashboard/jobs')
}

export async function updateJob(prevState: { error?: string } | undefined, formData: FormData) {
  const jobId = formData.get('jobId') as string
  const name = formData.get('name') as string
  const shootDate = formData.get('shootDate') as string
  const shootLocation = formData.get('shootLocation') as string
  const quoteValue = formData.get('quoteValue') as string
  const expectedAmount = formData.get('expectedAmount') as string
  const expectedPaymentDate = formData.get('expectedPaymentDate') as string
  const estimatedHours = formData.get('estimatedHours') as string
  const notes = formData.get('notes') as string
  const status = formData.get('status') as string
  const adPlatform = formData.get('adPlatform') as string | null
  const adAccountRef = formData.get('adAccountRef') as string | null
  const adSpendBudget = formData.get('adSpendBudget') as string | null
  const campaignLaunchedAt = formData.get('campaignLaunchedAt') as string | null
  const campaignEndsAt = formData.get('campaignEndsAt') as string | null
  const handoverAt = formData.get('handoverAt') as string | null

  if (!name) return { error: 'Job name is required.' }

  const supabase = await createServerSupabaseClient()
  const { data: job } = await supabase.from('jobs').select('status, client_id, name').eq('id', jobId).single()
  if (!job) return { error: 'Job not found.' }

  const statusChanged = status && status !== job.status

  const { error: updateError } = await supabase.from('jobs').update({
    name,
    shoot_date: shootDate ? new Date(shootDate).toISOString() : null,
    // The job page edits locations in its own Shoot locations card (which
    // keeps shoot_location equal to the first one), so this form no longer
    // sends the field. Absent must mean "leave it", not "clear it".
    ...(formData.has('shootLocation') ? { shoot_location: shootLocation || null } : {}),
    quote_value: quoteValue ? parseFloat(quoteValue) : null,
    expected_amount: expectedAmount ? parseFloat(expectedAmount) : null,
    expected_payment_date: expectedPaymentDate || null,
    estimated_hours: estimatedHours ? parseFloat(estimatedHours) : 0,
    notes: notes || null,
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
          ad_platform: adPlatform || null,
          ad_account_ref: adAccountRef || null,
          ad_spend_budget: adSpendBudget ? parseFloat(adSpendBudget) : null,
          campaign_launched_at: campaignLaunchedAt ? new Date(campaignLaunchedAt).toISOString() : null,
          // Left blank, the DB trigger sets this to a month after launch.
          campaign_ends_at: campaignEndsAt ? new Date(campaignEndsAt).toISOString() : null,
          handover_at: handoverAt ? new Date(handoverAt).toISOString() : null,
        }
      : {}),
    // Stamp delivery once, on the transition — revenue is bucketed by this,
    // so it must not drift when the job is edited later.
    ...(statusChanged && status === 'delivered' ? { delivered_at: new Date().toISOString() } : {}),
  }).eq('id', jobId)
  // A failed save used to fall through to the redirect, so the form closed as
  // if it had worked and the edit was simply gone.
  if (updateError) return { error: `Couldn't save the job: ${updateError.message}` }

  if (statusChanged) {
    await logStatusChange(jobId, job.client_id, name, status)
  }

  // Runs on every save, not just when the date visibly changed: the job name
  // and location are on the event too, and reconciling unconditionally is
  // cheaper than deciding whether it was needed.
  await syncShootEvent(supabase, jobId)

  revalidatePath('/dashboard/jobs')
  revalidatePath(`/dashboard/jobs/${jobId}`)
  revalidatePath('/dashboard/calendar')
  redirect(`/dashboard/jobs/${jobId}`)
}

async function logStatusChange(jobId: string, clientId: string | null, jobName: string, newStatus: string) {
  const supabase = await createServerSupabaseClient()
  await Promise.all([
    supabase.from('activities').insert({ action: 'status_changed', details: `Status changed to ${newStatus}`, job_id: jobId, client_id: clientId }),
    supabase.from('notifications').insert({ title: 'Job Status Updated', message: `"${jobName}" is now ${newStatus}`, type: 'status_change', job_id: jobId, client_id: clientId }),
  ])
}

export async function updateJobStatus(jobId: string, newStatus: string) {
  const supabase = await createServerSupabaseClient()
  const { data: job } = await supabase.from('jobs').select('client_id, name, status').eq('id', jobId).single()
  if (!job) throw new Error('Job not found.')

  // Thrown, not returned: the quick status menu changes the badge before this
  // runs and reverts it when the call fails, which it could not do while a
  // refused update (a status the database rejects) still reported success.
  const { error } = await supabase.from('jobs').update({
    status: newStatus,
    ...(newStatus === 'delivered' && job.status !== 'delivered' ? { delivered_at: new Date().toISOString() } : {}),
  }).eq('id', jobId)
  if (error) throw new Error(`Couldn't change the status: ${error.message}`)
  await logStatusChange(jobId, job.client_id, job.name, newStatus)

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
