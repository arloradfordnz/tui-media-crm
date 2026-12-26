// Keep the calendar honest about shoots.
//
// Booking a shoot set jobs.shoot_date and stopped there. The calendar reads
// the events table, so the one date in the business that is genuinely
// immovable — someone else's diary, a crew, a location — was the one date the
// calendar did not know about. The shoot showed up on the job record, on the
// jobs list, in the assistant's context, and nowhere you would actually look
// to answer "what am I doing on Thursday".
//
// This mirrors shoot_date into a single events row per job. It is a mirror,
// not a copy: the job is the source of truth, and the event is derived, so
// moving the shoot moves the event and clearing the shoot removes it.

import { eventDay } from '@/lib/shoot-pack'

type Supa = any // eslint-disable-line @typescript-eslint/no-explicit-any

const SHOOT_EVENT_TYPE = 'shoot'

/**
 * Reconcile the shoot event for one job against its current shoot_date.
 *
 * Idempotent, and safe to call after any job write — including ones that
 * changed nothing about the date. Failures are logged and swallowed: a
 * calendar row is not worth failing a job save over, and the next save
 * reconciles it anyway.
 */
export async function syncShootEvent(supabase: Supa, jobId: string): Promise<void> {
  try {
    const { data: job } = await supabase
      .from('jobs')
      .select('id, name, client_id, shoot_date, shoot_location, clients(name)')
      .eq('id', jobId)
      .single()

    if (!job) return

    const { data: shoots } = await supabase
      .from('events')
      .select('id, date, notes, from_job, shoot_outcome')
      .eq('job_id', jobId)
      .eq('event_type', SHOOT_EVENT_TYPE)
    const rows = (shoots ?? []) as { id: string; date: string; notes: string | null; from_job: boolean; shoot_outcome: string | null }[]

    // Only the mirror follows the job. A job can have other shoots on the
    // calendar (a retainer month's second one, or one logged by hand), and a
    // shoot that has happened is a record: neither moves or goes because the
    // job's date did.
    const mirror = rows.find((e) => e.from_job && e.shoot_outcome !== 'happened') ?? null

    // Shoot date cleared, or never set: there is nothing to be on the
    // calendar. Removing rather than leaving a stale entry, because a shoot
    // that is no longer booked showing up on Thursday is worse than nothing.
    if (!job.shoot_date) {
      if (mirror) await supabase.from('events').delete().eq('id', mirror.id)
      return
    }

    // A shoot already on that day is this shoot, whoever put it there.
    const day = eventDay(job.shoot_date)
    const existing = rows.find((e) => eventDay(e.date) === day) ?? mirror
    if (mirror && existing && mirror.id !== existing.id) {
      await supabase.from('events').delete().eq('id', mirror.id)
    }

    const clientName = (job.clients as { name?: string } | null)?.name
    const title = clientName ? `${clientName} — ${job.name}` : job.name

    if (existing) {
      await supabase
        .from('events')
        .update({
          title,
          from_job: true,
          // Kept in step with the job so a shoot that moves client (or one
          // mirrored before events carried a client at all) still counts
          // toward the right retainer month.
          client_id: job.client_id ?? null,
          date: job.shoot_date,
          // start_time and end_time are deliberately untouched. They are only
          // ever set by hand on the calendar, and the job has no idea what
          // time of day the shoot is — overwriting them here would erase the
          // one piece of information the calendar knows and the job doesn't.
          notes: job.shoot_location || existing.notes || null,
        })
        .eq('id', existing.id)
      return
    }

    await supabase.from('events').insert({
      job_id: jobId,
      client_id: job.client_id ?? null,
      title,
      from_job: true,
      event_type: SHOOT_EVENT_TYPE,
      date: job.shoot_date,
      notes: job.shoot_location || null,
    })
  } catch (err) {
    console.error('[job-calendar] shoot sync failed for', jobId, err)
  }
}

/**
 * Remove a job's shoot event before the job itself goes.
 *
 * events.job_id is ON DELETE SET NULL, so without this a deleted job leaves a
 * detached shoot sitting on the calendar with nothing behind it and no way to
 * tell what it was for.
 */
export async function removeShootEvent(supabase: Supa, jobId: string): Promise<void> {
  try {
    await supabase.from('events').delete().eq('job_id', jobId).eq('event_type', SHOOT_EVENT_TYPE)
  } catch (err) {
    console.error('[job-calendar] shoot cleanup failed for', jobId, err)
  }
}
