// The attention model: what actually needs Arlo today, as typed buckets.
//
// One place that decides what is urgent, so every surface that shows it
// agrees.
//
// Everything here is CRM-only: Supabase queries and pure functions, no Xero
// and no Gmail. That is deliberate. Those are slow, uncached on cold start and
// fail independently, and blocking first paint on them is what made the
// dashboard feel dead. Xero-derived figures load separately behind Suspense.

import { getContentBacklog, type ContentBacklog } from './content-backlog'
import { createAdminClient } from './supabase-admin'
import { MONTH_SETUP_KEY, type MonthSetupReport } from './month-setup'
import { longDate, replyMailto } from './wedding-enquiry'
import { eventDay } from './shoot-pack'
import { postsByWeek, slotsForWeek, weekStart, POSTS_PER_WEEK } from './instagram-slots'
import { actionHref, describeAction, doneLabel, emailRowState, whenLabel, type EmailAction } from './email-actions'
import { addDays, nzDay } from './format'
import { SHOOT_CHECK_DAYS, shootIsOver, shootsToCheck, type ShootCheck, type ShootRow } from './shoot-check'
import { SETTING_WEEK_HIDDEN_KINDS, parseHiddenKinds } from './crm/setting-keys'

export type Severity = 'urgent' | 'due' | 'watch'

export type AttentionItem = {
  id: string
  kind: string
  severity: Severity
  /** One sentence. This is the whole item — there is no second line. */
  sentence: string
  /** The single thing to do about it. */
  action: { label: string; href: string }
  /** Short muted qualifier: a date, an amount, a count. */
  meta?: string
  /** Set when the row can be dismissed by hand (client emails): its client_emails id. */
  doneEmailId?: string
  /** Set on overdue task rows: Done ticks the task itself. */
  doneTaskId?: string
  /** Set on the Instagram row: Done logs a post for today. */
  donePost?: boolean
  /** One thing the CRM can do about it in a tap, suggested from a client
   *  email (lib/email-actions.ts). `done` once it has been used. */
  suggestion?: { emailId: string; label: string; detail: string; doneLabel: string; href: string; done: boolean }
  /** A shoot that should be over: did it happen, and where was it. */
  shoot?: ShootCheck
  /** id plus a version of the thing it is about. Done and Snooze are stored
   *  against this, so a Done holds only until that thing changes. See
   *  supabase/migrations/20261110_0002_attention_dismissals.sql. */
  key: string
}

// Past this, a quiet lead, a stalled job or an unanswered proposal is not news.
// It has been on the list for two weeks already and been passed over, so it
// drops off rather than becoming furniture. Tui still knows about it.
const SHELF_LIFE_DAYS = 21

export type WeekEvent = {
  id: string
  title: string
  eventType: string
  /** YYYY-MM-DD, NZ calendar day — needed once a row can be any of seven days. */
  date: string
  startTime: string | null
  endTime: string | null
  job: { id: string; name: string } | null
}

export type Attention = {
  todayISO: string
  todayLabel: string
  /** The next 7 days, today included — see the home screen's "This week"
      section. Widened from a single day: a banner that only ever spoke about
      today had nothing to say on the far more common case of a clear today
      with a shoot booked for Thursday. */
  weekEvents: WeekEvent[]
  hasShootThisWeek: boolean
  /** Ranked: urgent, then due, then watch. Renderers slice this. */
  items: AttentionItem[]
  backlog: ContentBacklog | null
}

const SEVERITY_ORDER: Record<Severity, number> = { urgent: 0, due: 1, watch: 2 }

function plural(n: number, one: string, many = one + 's') {
  return `${n} ${n === 1 ? one : many}`
}

/** Whole days between an ISO date and today, positive = in the past. */
function daysAgo(iso: string | null, todayISO: string): number {
  if (!iso) return 0
  const a = new Date(iso.slice(0, 10)).getTime()
  const b = new Date(todayISO).getTime()
  return Math.round((b - a) / 86400000)
}

/**
 * Build the attention model.
 *
 * `now` is injectable so the caller owns the timezone reference — "is this
 * overdue?" is a question about the local date, not UTC. Pass the real instant:
 * it is turned into NZ time here, so an already shifted one lands a day ahead.
 */
export async function getAttention(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  now: Date = new Date()
): Promise<Attention> {
  const nzNow = new Date(now.toLocaleString('en-US', { timeZone: 'Pacific/Auckland' }))
  const todayISO = nzNow.toLocaleDateString('en-CA')
  const todayLabel = nzNow.toLocaleDateString('en-NZ', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  })

  const nowMinutes = nzNow.getHours() * 60 + nzNow.getMinutes()
  // Fetched a day wide on both sides and cut to NZ days below. An event saved
  // with its real time sits on the UTC day before when it is a morning one, so
  // cutting in the query lost a 9:30am shoot from its own day.
  const eventsFrom = `${addDays(todayISO, -SHOOT_CHECK_DAYS - 1)}T00:00:00Z`
  const eventsTo = `${addDays(todayISO, 90)}T23:59:59Z`
  const stale7d = new Date(now.getTime() - 7 * 86400000).toISOString()
  const staleLead5d = new Date(now.getTime() - 5 * 86400000).toISOString()
  const shootWindow5d = new Date(now.getTime() + 5 * 86400000).toISOString().slice(0, 10)
  const staleProposal4d = new Date(now.getTime() - 4 * 86400000).toISOString()
  const handoverWindow7d = new Date(now.getTime() + 7 * 86400000).toISOString()
  const shelfLife = new Date(now.getTime() - SHELF_LIFE_DAYS * 86400000).toISOString()
  const deadlineCutoff = new Date(now.getTime() - 14 * 86400000).toISOString().slice(0, 10)

  const [
    eventsRes,
    overdueTasksRes,
    stalledJobsRes,
    overdueDeadlinesRes,
    shootsNeedingPrepRes,
    staleProposalsRes,
    coldLeadsRes,
    handoversDueRes,
    pendingRevisionsRes,
    clientEmailsRes,
    backlog,
    dismissalsRes,
    monthSetupRes,
    weddingEnquiriesRes,
    postsThisWeek,
    hiddenKindsRes,
  ] = await Promise.all([
    supabase
      .from('events')
      .select('id, title, event_type, date, start_time, end_time, notes, client_id, job_id, shoot_outcome, location, clients(name), jobs(id, name, status, shoot_date, shoot_location, job_locations(shoot_date))')
      .gte('date', eventsFrom)
      .lte('date', eventsTo)
      .order('date', { ascending: true })
      .order('start_time', { ascending: true }),
    supabase
      .from('job_tasks')
      .select('id, title, due_date, jobs(id, name, clients(name))')
      .eq('completed', false)
      .not('due_date', 'is', null)
      .lte('due_date', todayISO)
      .order('due_date')
      .limit(20),
    supabase
      .from('jobs')
      .select('id, name, status, updated_at, clients(name), deliverables(delivery_files(created_at))')
      .in('status', ['editing', 'review'])
      .lt('updated_at', stale7d)
      .gte('updated_at', shelfLife)
      .order('updated_at')
      .limit(20),
    supabase
      .from('events')
      .select('id, title, date, job_id, jobs(id, name)')
      .eq('event_type', 'deadline')
      .lt('date', todayISO)
      .gte('date', deadlineCutoff)
      .order('date')
      .limit(10),
    supabase
      .from('jobs')
      .select('id, name, shoot_date, status, clients(name)')
      .not('shoot_date', 'is', null)
      .gte('shoot_date', addDays(todayISO, -1))
      .lte('shoot_date', shootWindow5d)
      .in('status', ['enquiry', 'booked'])
      .order('shoot_date')
      .limit(10),
    supabase
      .from('proposals')
      .select('id, status, sent_at, total_value, job_id, jobs(id, name, clients(name))')
      .eq('status', 'sent')
      .lt('sent_at', staleProposal4d)
      .gte('sent_at', shelfLife)
      .is('responded_at', null)
      .order('sent_at')
      .limit(10),
    supabase
      .from('clients')
      .select('id, name, pipeline_stage, updated_at')
      .eq('status', 'lead')
      .in('pipeline_stage', ['enquiry', 'discovery', 'proposal', 'negotiation'])
      .lt('updated_at', staleLead5d)
      .gte('updated_at', shelfLife)
      .order('updated_at')
      .limit(10),
    // Campaigns at the end of their managed month.
    //
    // This is the deadline on a video ad project that costs money to miss: the
    // fee bought one month of managing the ads, and every day past
    // campaign_ends_at without a handover is work being done for free. Nothing
    // else in this file catches it — the job is neither stalled (it's being
    // worked on) nor overdue by task (the launch tasks are ticked).
    //
    // Returns { data: null } rather than throwing if migration_video_ads.sql
    // hasn't been run, which the `?? []` below absorbs.
    supabase
      .from('jobs')
      .select('id, name, campaign_ends_at, clients(name)')
      .not('campaign_ends_at', 'is', null)
      .is('handover_at', null)
      .lte('campaign_ends_at', handoverWindow7d)
      .neq('status', 'cancelled')
      .order('campaign_ends_at')
      .limit(10),
    // Client revision requests nobody has answered. A reply alone stamps
    // responded_at without leaving 'pending', so "unanswered" is both
    // conditions — once Arlo has replied or accepted, it is off this list.
    //
    // Returns { data: null } rather than throwing if
    // migration_revision_responses.sql hasn't been run, absorbed by `?? []`.
    supabase
      .from('revisions')
      .select('id, round, request, requested_by, created_at, job_id, jobs(id, name, clients(name)), deliverables(title)')
      .eq('status', 'pending')
      .is('responded_at', null)
      .order('created_at')
      .limit(10),
    // Mail from a client that nothing has been sent back to — filed by
    // lib/client-mail.ts, which turns each email into a heading about that
    // client. Ten days is the cut-off: past that it is either dealt with in a
    // way the sent folder did not record, or no longer news.
    //
    // Returns { data: null } rather than throwing if client_emails does not
    // exist yet, absorbed by `?? []`.
    supabase
      .from('client_emails')
      .select('id, heading, kind, received_at, client_id, suggested_action, action_done_at, clients(id, name)')
      .eq('needs_action', true)
      .is('answered_at', null)
      .gte('received_at', new Date(now.getTime() - 10 * 86400000).toISOString())
      .order('received_at')
      .limit(10),
    // Best-effort: the backlog costs two nested queries, and losing it should
    // cost the backlog line, not the whole page.
    getContentBacklog(supabase, now).catch(() => null),
    // Done and Snooze. Same wave, so putting rows away costs no extra trip.
    // { data: null } before the migration runs, absorbed below.
    supabase.from('attention_dismissals').select('key, until'),
    // The monthly retainer setup's last report (lib/month-setup.ts). kv_cache
    // has no policy for the signed-in role, so it is read with the service
    // client; the row holds nothing a signed-in admin can't already see.
    (async () => {
      const admin = createAdminClient()
      if (!admin) return null
      const { data } = await admin.from('kv_cache').select('value').eq('key', MONTH_SETUP_KEY).maybeSingle()
      return (data?.value ?? null) as MonthSetupReport | null
    })().catch(() => null),
    // Wedding enquiries from arloradford.nz with a drafted reply, until the
    // pipeline moves on from enquiry. { data: null } before the migration
    // that adds event_date and enquiry_reply runs, absorbed below.
    supabase
      .from('clients')
      .select('id, name, email, event_date, enquiry_reply, notes, first_contact')
      .eq('client_category', 'wedding')
      .eq('status', 'lead')
      .eq('pipeline_stage', 'enquiry')
      .not('enquiry_reply', 'is', null)
      .gte('first_contact', shelfLife)
      .order('first_contact')
      .limit(10),
    // Tui Media's own Instagram posts this week, against two slots.
    postsByWeek(supabase, weekStart(todayISO), todayISO).catch(() => null),
    // Kinds of row Arlo has switched off altogether (lib/crm/settings.ts).
    supabase.from('app_settings').select('value').eq('key', SETTING_WEEK_HIDDEN_KINDS).maybeSingle(),
  ])

  const events = (eventsRes?.data ?? []) as ShootRow[]
  const weekEnd = addDays(todayISO, 7)
  // A shoot that was called off is not booked any more.
  const week = events.filter((e) => {
    const day = eventDay(e.date)
    return day >= todayISO && day < weekEnd && e.shoot_outcome !== 'missed'
  })

  const items: AttentionItem[] = []

  // ── Client revision requests waiting on a response ──────────
  // First, so they lead the urgent group: this is a client waiting on Arlo,
  // and the link lands on the revision itself (?revision=) with the
  // accept / decline / reply controls ready.
  for (const r of (pendingRevisionsRes?.data ?? []) as {
    id: string; round: number; request: string | null; requested_by: string | null; created_at: string; job_id: string
    jobs: { id: string; name: string; clients: { name: string } | null } | null
    deliverables: { title: string } | null
  }[]) {
    // "Sam Smith at Bainbridge" once a client has more than one person in
    // their portal, so it is clear whose feedback this is.
    const clientName = r.jobs?.clients?.name ?? 'A client'
    const client = r.requested_by && r.requested_by !== clientName ? `${r.requested_by} at ${clientName}` : clientName
    // Client, then job, then deliverable — enough to know which one without
    // opening it. A job-level revision has no deliverable, so it ends at the job.
    const what = [r.jobs?.name, r.deliverables?.title].filter(Boolean).join(' · ')
    const waiting = daysAgo(r.created_at, todayISO)
    const ask = (r.request ?? '').replace(/\s+/g, ' ').trim()
    items.push({
      id: `revision:${r.id}`,
      key: `revision:${r.id}`,
      kind: 'revision_request',
      severity: 'urgent',
      sentence: `${client} wants revisions${what ? ` — ${what}` : ''}`,
      action: { label: 'Review', href: `/dashboard/jobs/${r.job_id}?revision=${r.id}` },
      meta: [
        `Round ${r.round}`,
        waiting <= 0 ? 'asked today' : `waiting ${plural(waiting, 'day')}`,
        ask ? `“${ask.length > 70 ? ask.slice(0, 70).trimEnd() + '…' : ask}”` : null,
      ].filter(Boolean).join(' · '),
    })
  }

  // ── Client emails waiting on a reply ────────────────────────
  // The heading is written per email ("wants to move Thursday's shoot"), so
  // each row reads as news about that client. A reschedule or a payment query
  // is time-sensitive; the rest are due.
  for (const e of (clientEmailsRes?.data ?? []) as {
    id: string; heading: string; kind: string; received_at: string; client_id: string
    suggested_action: EmailAction | null; action_done_at: string | null
    clients: { id: string; name: string } | null
  }[]) {
    const waiting = daysAgo(e.received_at, todayISO)
    const a = e.suggested_action
    const state = emailRowState({
      kind: e.kind,
      action: a,
      doneDay: e.action_done_at ? nzDay(new Date(e.action_done_at)) : null,
      todayISO,
      events: events.filter((ev) => ev.client_id === e.client_id).map((ev) => ({ date: eventDay(ev.date), start_time: ev.start_time })),
    })
    if (state === 'resolved') continue
    items.push({
      id: `email:${e.id}`,
      key: `email:${e.id}`,
      kind: 'client_email',
      severity: e.kind === 'reschedule' || e.kind === 'payment' ? 'urgent' : 'due',
      sentence: `${e.clients?.name ?? 'A client'} ${e.heading}`,
      action: { label: 'Open client', href: `/dashboard/clients/${e.client_id}` },
      meta: waiting <= 0 ? 'emailed today' : `emailed ${plural(waiting, 'day')} ago`,
      doneEmailId: e.id,
      ...(a && state === 'suggest' ? { suggestion: { emailId: e.id, label: a.label, detail: describeAction(a), doneLabel: doneLabel(a), href: actionHref(a), done: !!e.action_done_at } } : {}),
    })
  }

  // ── Overdue tasks ───────────────────────────────────────────
  for (const t of (overdueTasksRes?.data ?? []) as {
    id: string; title: string; due_date: string
    jobs: { id: string; name: string; clients: { name: string } | null } | null
  }[]) {
    const late = daysAgo(t.due_date, todayISO)
    items.push({
      id: `task:${t.id}`,
      key: `task:${t.id}@${t.due_date}`,
      doneTaskId: t.id,
      kind: 'overdue_task',
      severity: 'urgent',
      sentence: `${t.title}${t.jobs ? ` — ${t.jobs.name}` : ''}`,
      action: { label: 'Open job', href: t.jobs ? `/dashboard/jobs/${t.jobs.id}` : '/dashboard/jobs' },
      meta: late <= 0 ? 'due today' : `${plural(late, 'day')} overdue`,
    })
  }

  // ── Overdue deadline events ─────────────────────────────────
  for (const e of (overdueDeadlinesRes?.data ?? []) as {
    id: string; title: string; date: string; jobs: { id: string; name: string } | null
  }[]) {
    items.push({
      id: `deadline:${e.id}`,
      key: `deadline:${e.id}@${e.date}`,
      kind: 'overdue_deadline',
      severity: 'urgent',
      sentence: `Deadline passed: ${e.title}`,
      action: { label: 'Open calendar', href: '/dashboard/calendar' },
      meta: `${plural(daysAgo(e.date, todayISO), 'day')} ago`,
    })
  }

  // ── Shoots close with nothing organised ─────────────────────
  for (const j of (shootsNeedingPrepRes?.data ?? []) as {
    id: string; name: string; shoot_date: string; status: string; clients: { name: string } | null
  }[]) {
    const days = -daysAgo(eventDay(j.shoot_date), todayISO)
    if (days < 0) continue
    items.push({
      id: `prep:${j.id}`,
      key: `prep:${j.id}@${j.shoot_date}@${j.status}`,
      kind: 'shoot_without_prep',
      severity: 'urgent',
      sentence: `${j.clients?.name ?? j.name} shoots ${days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${plural(days, 'day')}`} but is still ${j.status}`,
      action: { label: 'Open job', href: `/dashboard/jobs/${j.id}` },
    })
  }

  // ── Managed month up, nothing handed over ───────────────────
  for (const j of (handoversDueRes?.data ?? []) as {
    id: string; name: string; campaign_ends_at: string; clients: { name: string } | null
  }[]) {
    const late = daysAgo(j.campaign_ends_at, todayISO)
    const who = j.clients?.name ?? j.name
    items.push({
      id: `handover:${j.id}`,
      key: `handover:${j.id}@${j.campaign_ends_at}`,
      kind: 'handover_due',
      // Past the end date this is urgent and stays urgent — unpaid work is
      // being done for as long as it goes unnoticed.
      severity: late > 0 ? 'urgent' : 'due',
      sentence: late > 0
        ? `${who}'s managed month is up — hand over the ad account, footage and cuts`
        : `${who}'s managed month ends ${late === 0 ? 'today' : `in ${plural(-late, 'day')}`}`,
      action: { label: 'Open job', href: `/dashboard/jobs/${j.id}` },
      meta: late > 0 ? `${plural(late, 'day')} over` : undefined,
    })
  }

  // ── Retainer videos owed ────────────────────────────────────
  if (backlog && backlog.totals.videos_owed > 0) {
    items.push({
      id: 'backlog',
      // Comes back only when the count changes, not every visit.
      key: `backlog@${backlog.totals.videos_owed}`,
      kind: 'content_backlog',
      severity: 'due',
      sentence: `${plural(backlog.totals.videos_owed, 'video')} owed — ${backlog.clients
        .filter((c) => c.videosOwed > 0)
        .map((c) => `${c.clientName} (${c.videosOwed})`)
        .join(', ')}`,
      action: { label: 'Open retainers', href: '/dashboard/retainers' },
      meta: backlog.totals.months_never_started > 0
        ? `${plural(backlog.totals.months_never_started, 'month')} never set up`
        : undefined,
    })
  }

  // ── Shoot pack, the evening before ──────────────────────────
  // From 3pm the day before (after school) until the end of the shoot day,
  // each shoot gets a row that opens its pack: address, contact, brief and
  // shot list on one page.
  {
    const tomorrowISO = new Date(Date.parse(`${todayISO}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)
    const evening = nzNow.getHours() >= 15
    for (const e of week) {
      if (e.event_type !== 'shoot' || shootIsOver(e, todayISO, nowMinutes)) continue
      const day = eventDay(e.date)
      const isToday = day === todayISO
      if (!isToday && !(day === tomorrowISO && evening)) continue
      items.push({
        id: `shoot-pack:${e.id}`,
        key: `shoot-pack:${e.id}@${day}`,
        kind: 'shoot_pack',
        severity: 'due',
        sentence: `${isToday ? "Today's" : "Tomorrow's"} shoot: ${e.title}`,
        action: { label: 'Shoot pack', href: `/dashboard/shoots/${e.id}` },
        meta: e.start_time ? e.start_time.slice(0, 5) : undefined,
      })
    }
  }

  // ── Shoots that should be over ──────────────────────────────
  // Did it happen, then where was it, each only when the CRM can't already
  // tell (lib/shoot-check.ts).
  for (const s of shootsToCheck(events, todayISO, nowMinutes)) {
    const name = s.clientName ? `the ${s.clientName} shoot` : `“${s.title}”`
    items.push({
      id: `shoot-${s.ask}:${s.eventId}`,
      key: `shoot-${s.ask}:${s.eventId}@${s.day}`,
      kind: s.ask === 'outcome' ? 'shoot_check' : 'shoot_location',
      severity: 'due',
      sentence: s.ask === 'outcome' ? `Did ${name} happen?` : `Where was ${name}?`,
      action: s.jobId
        ? { label: 'Open job', href: `/dashboard/jobs/${s.jobId}` }
        : { label: 'Shoot pack', href: `/dashboard/shoots/${s.eventId}` },
      meta: [whenLabel(s.day, s.startTime, s.endTime), s.jobName].filter(Boolean).join(' · '),
      shoot: s,
    })
  }

  // ── New wedding enquiries ───────────────────────────────────
  // The playbook says reply the same day, so these sit with the urgent rows.
  // The reply is already drafted; the row's link opens it in Mail.
  for (const w of (weddingEnquiriesRes?.data ?? []) as {
    id: string; name: string; email: string | null; event_date: string | null
    enquiry_reply: string; notes: string | null; first_contact: string
  }[]) {
    if (!w.email) continue
    const calendar = /Calendar: (.*)/.exec(w.notes ?? '')?.[1] ?? null
    const when = w.event_date ? longDate(w.event_date) : null
    items.push({
      id: `wedding:${w.id}`,
      key: `wedding:${w.id}@${w.first_contact}`,
      kind: 'wedding_enquiry',
      severity: 'urgent',
      sentence: `New wedding enquiry: ${w.name}${when ? `, ${when}` : ''}${calendar ? ` (${calendar.charAt(0).toLowerCase()}${calendar.slice(1)})` : ''}`,
      action: {
        label: 'Reply',
        href: replyMailto(w.email, {
          subject: w.event_date ? `Your wedding on ${longDate(w.event_date)}` : 'Your wedding film',
          body: w.enquiry_reply,
        }),
      },
      meta: daysAgo(w.first_contact, todayISO) === 0 ? 'today' : `${plural(daysAgo(w.first_contact, todayISO), 'day')} ago`,
    })
  }

  // ── Instagram, two posts a week ─────────────────────────────
  // The earliest slot this week that is due or past and not yet covered.
  if (postsThisWeek) {
    const monday = weekStart(todayISO)
    const posted = postsThisWeek.get(monday) ?? 0
    const slot = slotsForWeek(monday, posted).find((sl) => !sl.covered && sl.date <= todayISO)
    if (slot) {
      items.push({
        id: 'instagram',
        key: `instagram:${monday}@${posted}`,
        kind: 'instagram_post',
        severity: slot.date === todayISO ? 'due' : 'urgent',
        sentence: slot.date === todayISO
          ? 'Tui Media Instagram post due today'
          : `Missed ${slot.dayName}'s Tui Media Instagram post`,
        action: { label: 'Calendar', href: '/dashboard/calendar' },
        meta: `${posted} of ${POSTS_PER_WEEK} this week`,
        donePost: true,
      })
    }
  }

  // ── Monthly retainer setup ──────────────────────────────────
  // Only this month's report counts: last month's skips and billing notes were
  // either fixed or re-reported by this month's run.
  const currentMonthKey = todayISO.slice(0, 7)
  const setup = monthSetupRes && monthSetupRes.month === currentMonthKey ? monthSetupRes : null
  if (setup) {
    const freshlyMade = setup.createdAt && daysAgo(setup.createdAt, todayISO) <= 7
    if (freshlyMade && setup.created.length > 0) {
      const videos = setup.created.reduce((n, c) => n + c.videos, 0)
      items.push({
        id: `month-setup:${setup.month}`,
        key: `month-setup:${setup.month}@${setup.created.length}`,
        kind: 'month_setup',
        severity: 'watch',
        sentence: `${setup.label.split(' ')[0]} content jobs made for ${setup.created.map((c) => c.clientName).join(', ')}`,
        action: { label: 'Open retainers', href: '/dashboard/retainers' },
        meta: videos > 0 ? `${plural(videos, 'video')} to make` : undefined,
      })
    }
    for (const s of setup.skipped) {
      items.push({
        id: `month-skip:${s.clientId}`,
        key: `month-skip:${s.clientId}@${setup.month}`,
        kind: 'month_setup_skipped',
        severity: 'due',
        sentence: s.reason,
        action: { label: 'Open client', href: `/dashboard/clients/${s.clientId}` },
      })
    }
    for (const b of setup.billing) {
      items.push({
        id: `billing:${b.clientId ?? b.clientName}`,
        // Keyed on the wording, so Done holds until the amounts change.
        key: `billing:${b.clientId ?? b.clientName}@${b.issue}`,
        kind: 'retainer_billing',
        severity: 'due',
        sentence: b.issue,
        action: b.clientId
          ? { label: 'Open client', href: `/dashboard/clients/${b.clientId}` }
          : { label: 'Open money', href: '/dashboard/money' },
      })
    }
  }

  // ── Jobs sitting still ──────────────────────────────────────
  for (const j of (stalledJobsRes?.data ?? []) as {
    id: string; name: string; status: string; updated_at: string; clients: { name: string } | null
    deliverables: { delivery_files: { created_at: string }[] | null }[] | null
  }[]) {
    // An upload is work on the job, though it does not touch the job's own row.
    const uploads = (j.deliverables ?? []).flatMap((d) => (d.delivery_files ?? []).map((f) => f.created_at))
    if (uploads.some((at) => Date.parse(at) >= Date.parse(stale7d))) continue
    items.push({
      id: `stalled:${j.id}`,
      key: `stalled:${j.id}@${j.updated_at}`,
      kind: 'stalled_job',
      severity: 'due',
      sentence: `${j.clients?.name ? `${j.clients.name}: ` : ''}${j.name} has sat in ${j.status} untouched`,
      action: { label: 'Open job', href: `/dashboard/jobs/${j.id}` },
      meta: `${plural(daysAgo(j.updated_at, todayISO), 'day')}`,
    })
  }

  // ── Proposals with no reply ─────────────────────────────────
  for (const p of (staleProposalsRes?.data ?? []) as {
    id: string; sent_at: string; total_value: number | null
    jobs: { id: string; name: string; clients: { name: string } | null } | null
  }[]) {
    items.push({
      id: `proposal:${p.id}`,
      key: `proposal:${p.id}`,
      kind: 'stale_proposal',
      severity: 'due',
      sentence: `${p.jobs?.clients?.name ?? p.jobs?.name ?? 'A proposal'} hasn't replied to their proposal`,
      action: {
        label: 'Open job',
        href: p.jobs ? `/dashboard/jobs/${p.jobs.id}` : '/dashboard/jobs',
      },
      meta: `sent ${plural(daysAgo(p.sent_at, todayISO), 'day')} ago`,
    })
  }

  // ── Leads gone quiet ────────────────────────────────────────
  for (const c of (coldLeadsRes?.data ?? []) as {
    id: string; name: string; pipeline_stage: string; updated_at: string
  }[]) {
    items.push({
      id: `lead:${c.id}`,
      key: `lead:${c.id}@${c.updated_at}`,
      kind: 'cold_lead',
      severity: 'watch',
      sentence: `${c.name} has gone quiet at ${c.pipeline_stage}`,
      action: { label: 'Open client', href: `/dashboard/clients/${c.id}` },
      meta: `${plural(daysAgo(c.updated_at, todayISO), 'day')} since contact`,
    })
  }

  const putAway = new Set(
    ((dismissalsRes?.data ?? []) as { key: string; until: string | null }[])
      .filter((d) => d.until === null || new Date(d.until) > now)
      .map((d) => d.key)
  )
  const hiddenKinds = new Set(parseHiddenKinds(hiddenKindsRes?.data?.value))
  const visible = items.filter((i) => !putAway.has(i.key) && !hiddenKinds.has(i.kind))
  visible.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])

  const weekEvents = week.map((e) => ({
    id: e.id,
    title: e.title,
    eventType: e.event_type,
    date: eventDay(e.date),
    startTime: e.start_time,
    endTime: e.end_time,
    job: e.jobs ? { id: e.jobs.id, name: e.jobs.name } : null,
  }))

  return {
    todayISO,
    todayLabel,
    weekEvents,
    hasShootThisWeek: weekEvents.some((e) => e.eventType === 'shoot'),
    items: visible,
    backlog,
  }
}
