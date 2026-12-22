import type { SupabaseClient } from '@supabase/supabase-js'
import { findDuplicateJobName, type DuplicateJobMatch } from '@/lib/job-naming'
import { syncShootEvent } from '@/lib/job-calendar'
import { addFirstLocation } from '@/lib/job-locations'
import { createAdminClient } from '@/lib/supabase-admin'

// Jobs: the one implementation behind the job form and status menu
// (app/actions/jobs.ts) and the MCP tools (lib/mcp/tools.ts). Everything a job
// save has always done lives here, so a job made or changed from Claude gets
// its template tasks and deliverables, its activity log, its notification, its
// shoot event on the calendar and its first location exactly as one made in
// the dashboard does.
//
// Deleting a job is deliberately not here: the dashboard keeps that in
// app/actions/jobs.ts and no MCP tool reaches it.

type Db = SupabaseClient

export const JOB_STATUSES = ['enquiry', 'booked', 'preproduction', 'shootday', 'editing', 'review', 'approved', 'live', 'delivered', 'handed_over', 'cancelled'] as const

/** Runs after the response is on its way (Next's after()), for the slow, optional part of a save. */
export type Later = (fn: () => Promise<unknown>) => void

export type CampaignFields = {
  adPlatform?: string | null
  adAccountRef?: string | null
  adSpendBudget?: number | null
  campaignLaunchedAt?: string | null
  campaignEndsAt?: string | null
  handoverAt?: string | null
}

export type CreateJobInput = {
  name: string
  clientId: string
  jobType?: string | null
  shootDate?: string | null
  shootLocation?: string | null
  quoteValue?: number | null
  expectedAmount?: number | null
  expectedPaymentDate?: string | null
  notes?: string | null
  /** Only sent on a video ad project, so a retainer never writes nulls over columns its form never showed. */
  campaign?: CampaignFields
  /** The wizard's own task list; without one the job type's template tasks are used. */
  tasks?: { phase: string; title: string }[] | null
  /** The wizard's own deliverables; without any the template's are used. */
  deliverables?: { title: string; description?: string }[] | null
  /**
   * Retainer terms and lead economics belong to the CLIENT, not to one month of
   * work. They are written back to the client record, skipping any left blank
   * so a half-filled form can't erase a figure that was already there.
   */
  clientPatch?: { monthly_retainer?: number; videos_per_month?: number; shoots_per_month?: number; customer_value?: number }
  /** Skip the "this client already has a job with that name" check. */
  confirmDuplicate?: boolean
  /** The picked place for the first shoot location (the form's autocomplete). Without it the typed text is looked up. */
  locationPick?: { id?: string | null; main?: string; secondary?: string; text?: string }
  locationSession?: string
}

export type CreateJobResult =
  | { error: string; duplicate?: undefined; job?: undefined }
  | { duplicate: DuplicateJobMatch; error?: undefined; job?: undefined }
  | { job: { id: string; name: string }; error?: undefined; duplicate?: undefined }

const iso = (d: string | null | undefined) => (d ? new Date(d).toISOString() : null)

export async function createJob(db: Db, input: CreateJobInput, later: Later): Promise<CreateJobResult> {
  const { name, clientId } = input
  if (!name || !clientId) return { error: 'Job name and client are required.' }
  if (input.shootDate && Number.isNaN(new Date(input.shootDate).getTime())) return { error: `"${input.shootDate}" is not a date. Use YYYY-MM-DD.` }

  // Same job name for the same client, e.g. creating "July Content" when
  // "Team Bainbridge — July Content" already exists, is almost always a
  // mistake (or a duplicate of what's already tracked), not an intentional
  // second job. Two different clients sharing a month-based name is normal
  // and isn't flagged.
  if (!input.confirmDuplicate) {
    const dup = await findDuplicateJobName(db, clientId, name)
    if (dup) return { duplicate: dup }
  }

  const { data: job, error } = await db.from('jobs').insert({
    name,
    client_id: clientId,
    job_type: input.jobType || null,
    shoot_date: iso(input.shootDate),
    shoot_location: input.shootLocation || null,
    quote_value: input.quoteValue ?? null,
    expected_amount: input.expectedAmount ?? null,
    expected_payment_date: input.expectedPaymentDate || null,
    notes: input.notes || null,
    // Leaving campaign_ends_at unset lets the DB trigger derive it as a month after launch.
    ...(input.campaign
      ? {
          ad_platform: input.campaign.adPlatform || null,
          ad_account_ref: input.campaign.adAccountRef || null,
          ad_spend_budget: input.campaign.adSpendBudget ?? null,
          campaign_launched_at: iso(input.campaign.campaignLaunchedAt),
        }
      : {}),
  }).select('id, name').single()

  if (error || !job) return { error: error?.message || 'Failed to create job.' }

  // The first shoot location, with its return km for the mileage log. A maps
  // lookup is a second or so, so it runs after the response rather than
  // holding up "the new job took a while to show up".
  if (input.shootLocation?.trim()) {
    const pick = {
      id: input.locationPick?.id || null,
      main: input.locationPick?.main || '',
      secondary: input.locationPick?.secondary || '',
      text: input.locationPick?.text?.trim() || input.shootLocation.trim(),
    }
    const jobId = job.id as string
    later(async () => {
      const admin = createAdminClient()
      if (admin) await addFirstLocation(admin, jobId, pick, input.locationSession, input.shootDate || null).catch((e) => console.error('[jobs] first location failed', e))
    })
  }

  if (input.tasks) {
    if (input.tasks.length > 0) {
      await db.from('job_tasks').insert(
        input.tasks.map((t, i) => ({ job_id: job.id, phase: t.phase, title: t.title, sort_order: i })),
      )
    }
  } else if (input.jobType) {
    const { data: template } = await db
      .from('job_templates')
      .select('id, template_tasks(phase, title, sort_order), template_deliverables(title, description, sort_order)')
      .eq('job_type', input.jobType)
      .single()

    if (template) {
      const templateTasks = template.template_tasks as { phase: string; title: string; sort_order: number }[]
      const templateDeliverables = template.template_deliverables as { title: string; description: string | null; sort_order: number }[]
      await Promise.all([
        templateTasks?.length
          ? db.from('job_tasks').insert(
              templateTasks.map((t) => ({ job_id: job.id, phase: t.phase, title: t.title, sort_order: t.sort_order })),
            ).then(() => null)
          : Promise.resolve(null),
        // Skipped when the wizard already built the list — a retainer month's
        // deliverables are its own answers, not the template's.
        templateDeliverables?.length && !input.deliverables?.length
          ? db.from('deliverables').insert(
              templateDeliverables.map((d) => ({ job_id: job.id, title: d.title, description: d.description })),
            ).then(() => null)
          : Promise.resolve(null),
      ])
    }
  }

  if (input.deliverables && input.deliverables.length > 0) {
    await db.from('deliverables').insert(
      input.deliverables.map((d) => ({ job_id: job.id, title: d.title, description: d.description || null })),
    )
  }

  const clientPatch = input.clientPatch ?? {}
  await Promise.all([
    db.from('activities').insert({
      action: 'job_created',
      details: `Job "${name}" created`,
      job_id: job.id,
      client_id: clientId,
    }),
    Object.keys(clientPatch).length > 0
      ? db.from('clients').update(clientPatch).eq('id', clientId)
      : Promise.resolve(),
    syncShootEvent(db, job.id as string),
  ])

  return { job: { id: job.id as string, name: job.name as string } }
}

export type JobPatch = {
  name?: string
  shootDate?: string | null
  /** Left out, the location is left alone (the job page edits locations in its own card). */
  shootLocation?: string | null
  quoteValue?: number | null
  expectedAmount?: number | null
  expectedPaymentDate?: string | null
  estimatedHours?: number | null
  notes?: string | null
  status?: string
  /** Only on video ad projects. Present but null clears the date; absent leaves it. */
  campaign?: CampaignFields
}

async function logStatusChange(db: Db, jobId: string, clientId: string | null, jobName: string, newStatus: string) {
  await Promise.all([
    db.from('activities').insert({ action: 'status_changed', details: `Status changed to ${newStatus}`, job_id: jobId, client_id: clientId }),
    db.from('notifications').insert({ title: 'Job Status Updated', message: `"${jobName}" is now ${newStatus}`, type: 'status_change', job_id: jobId, client_id: clientId }),
  ])
}

/**
 * Change a job. A key left out is left alone; null clears. Moves the shoot
 * event with the shoot date, stamps delivery once on the transition (revenue
 * is bucketed by it) and logs a status change.
 */
export async function updateJob(db: Db, jobId: string, patch: JobPatch): Promise<{ error?: string; job?: { id: string; name: string; status: string | null } }> {
  if (patch.name !== undefined && !patch.name.trim()) return { error: 'Job name is required.' }
  if (patch.shootDate && Number.isNaN(new Date(patch.shootDate).getTime())) return { error: `"${patch.shootDate}" is not a date. Use YYYY-MM-DD.` }

  const { data: job } = await db.from('jobs').select('status, client_id, name').eq('id', jobId).single()
  if (!job) return { error: 'Job not found.' }

  const statusChanged = !!patch.status && patch.status !== job.status
  const c = patch.campaign

  const updates: Record<string, unknown> = {
    ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
    ...(patch.shootDate !== undefined ? { shoot_date: iso(patch.shootDate) } : {}),
    ...(patch.shootLocation !== undefined ? { shoot_location: patch.shootLocation || null } : {}),
    ...(patch.quoteValue !== undefined ? { quote_value: patch.quoteValue } : {}),
    ...(patch.expectedAmount !== undefined ? { expected_amount: patch.expectedAmount } : {}),
    ...(patch.expectedPaymentDate !== undefined ? { expected_payment_date: patch.expectedPaymentDate || null } : {}),
    ...(patch.estimatedHours !== undefined ? { estimated_hours: patch.estimatedHours ?? 0 } : {}),
    ...(patch.notes !== undefined ? { notes: patch.notes || null } : {}),
    ...(patch.status ? { status: patch.status } : {}),
    // A cleared date on a video ad project (present but null, which must write
    // null) is not the same as a field that was never sent (absent, which must
    // leave the column alone), so each key is checked on its own.
    ...(c?.adPlatform !== undefined ? { ad_platform: c.adPlatform || null } : {}),
    ...(c?.adAccountRef !== undefined ? { ad_account_ref: c.adAccountRef || null } : {}),
    ...(c?.adSpendBudget !== undefined ? { ad_spend_budget: c.adSpendBudget } : {}),
    ...(c?.campaignLaunchedAt !== undefined ? { campaign_launched_at: iso(c.campaignLaunchedAt) } : {}),
    // Left blank, the DB trigger sets this to a month after launch.
    ...(c?.campaignEndsAt !== undefined ? { campaign_ends_at: iso(c.campaignEndsAt) } : {}),
    ...(c?.handoverAt !== undefined ? { handover_at: iso(c.handoverAt) } : {}),
    // Stamp delivery once, on the transition — revenue is bucketed by this, so
    // it must not drift when the job is edited later.
    ...(statusChanged && patch.status === 'delivered' ? { delivered_at: new Date().toISOString() } : {}),
  }
  if (Object.keys(updates).length === 0) return { error: 'Nothing to change.' }

  const { error: updateError } = await db.from('jobs').update(updates).eq('id', jobId)
  // A failed save used to fall through to the redirect, so the form closed as
  // if it had worked and the edit was simply gone.
  if (updateError) return { error: `Couldn't save the job: ${updateError.message}` }

  const name = patch.name?.trim() || (job.name as string)
  if (statusChanged) await logStatusChange(db, jobId, job.client_id as string | null, name, patch.status!)

  // Runs on every save, not just when the date visibly changed: the job name
  // and location are on the event too, and reconciling unconditionally is
  // cheaper than deciding whether it was needed.
  await syncShootEvent(db, jobId)

  return { job: { id: jobId, name, status: patch.status ?? (job.status as string | null) } }
}

/** The quick status menu: the same as changing the status on the job form, minus the form. */
export async function setJobStatus(db: Db, jobId: string, newStatus: string): Promise<void> {
  const { data: job } = await db.from('jobs').select('client_id, name, status').eq('id', jobId).single()
  if (!job) throw new Error('Job not found.')

  // Thrown, not returned: the quick status menu changes the badge before this
  // runs and reverts it when the call fails, which it could not do while a
  // refused update (a status the database rejects) still reported success.
  const { error } = await db.from('jobs').update({
    status: newStatus,
    ...(newStatus === 'delivered' && job.status !== 'delivered' ? { delivered_at: new Date().toISOString() } : {}),
  }).eq('id', jobId)
  if (error) throw new Error(`Couldn't change the status: ${error.message}`)
  await logStatusChange(db, jobId, job.client_id as string | null, job.name as string, newStatus)
}
