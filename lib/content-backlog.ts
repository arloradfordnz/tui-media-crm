// Retainer content backlog — how far behind Arlo actually is, measured by
// video files uploaded to the portal rather than by job status.
//
// Why not job status: statuses get set once and go stale, and the
// deliverables.completed flag isn't used at all in practice (every row is
// false, including on months that shipped in full). The only honest signal
// that a video exists is a delivery_files row hanging off its deliverable.
//
// The shape of retainer work: each retainer client gets one job per month,
// named with the month ("July Content", "Team Bainbridge — June Content").
// Its deliverables are that month's videos — four deliverables means four
// videos owed for that month. So:
//
//   expected videos for a month = deliverables on that month's job
//   delivered videos            = deliverables with at least one upload
//
// A month with no job at all is the worst case, not an absent one: it means
// the month was never even set up. Those are counted using the client's
// typical monthly volume so a missing July still reads as "3 videos owed"
// rather than silently scoring zero.

import { isClientVisible } from '@/lib/delivery-visibility'

export type MonthStatus = {
  month: string          // '2026-07'
  label: string          // 'July 2026'
  jobId: string | null   // null when the month was never set up
  jobName: string | null
  expected: number
  uploaded: number
  missing: number
  shoots: number         // shoot events logged against this client that month
  jobExists: boolean
  /** A job for this month is marked delivered, handed over or cancelled. */
  jobDone: boolean
  /** Agreed with the client to skip (retainer_waivers): owes nothing. */
  waived: boolean
  waiveReason: string | null
  isCurrentMonth: boolean
}

export type ClientBacklog = {
  clientId: string
  clientName: string
  monthlyRetainer: number | null
  typicalVideosPerMonth: number
  /**
   * The stored retainer target, or null when nobody has set one and
   * typicalVideosPerMonth is therefore still a guess from job history. The
   * difference matters to anything that repeats the number back: "4 a month"
   * and "looks like about 4 a month" are not the same claim.
   */
  videosPerMonth: number | null
  /** The shoot target from the client record. Null when nothing is set. */
  shootsPerMonth: number | null
  /**
   * No set number of videos: one shoot a month and whatever comes out of it.
   * Every month expects what it delivered, so nothing is ever owed.
   */
  openEnded: boolean
  /** Unpaid work Arlo does as a volunteer. */
  volunteer: boolean
  /** First month not owed ('2026-08'), or null when the retainer is running. */
  pausedFrom: string | null
  /** Shoots logged this calendar month, however many videos came out of them. */
  shootsThisMonth: number
  months: MonthStatus[]
  overdueMonths: number          // whole months past that still owe videos
  videosOwed: number             // videos owed across those past months
  monthsNeverStarted: number     // past months with no job at all
  currentMonth: MonthStatus | null
  lastUploadAt: string | null
}

export type ContentBacklog = {
  today: string
  current_month: string
  method: string
  clients: ClientBacklog[]
  totals: {
    videos_owed: number
    clients_behind: number
    months_never_started: number
  }
}

const MONTH_NAMES = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
]
const MONTH_ABBR = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec']
const ABBR_INDEX: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 }

const MONTH_RE = new RegExp(`\\b(${[...MONTH_NAMES, ...MONTH_ABBR].join('|')})\\b`, 'i')

function monthKey(year: number, monthIdx: number): string {
  return `${year}-${String(monthIdx + 1).padStart(2, '0')}`
}

function monthLabel(year: number, monthIdx: number): string {
  return `${MONTH_NAMES[monthIdx].charAt(0).toUpperCase()}${MONTH_NAMES[monthIdx].slice(1)} ${year}`
}

// Pull the month out of a job name. Job names carry a month but almost never a
// year, so the year is inferred from when the job was created: of the three
// candidate years, take whichever puts the month closest to the creation date.
// That way a January job created in late December lands in the new year rather
// than eleven months in the past.
export function parseJobMonth(name: string, createdAt: string | null): { year: number; monthIdx: number } | null {
  const match = MONTH_RE.exec(name)
  if (!match) return null

  const token = match[1].toLowerCase()
  const monthIdx = MONTH_NAMES.indexOf(token) >= 0 ? MONTH_NAMES.indexOf(token) : ABBR_INDEX[token] ?? -1
  if (monthIdx < 0) return null

  const created = createdAt ? new Date(createdAt) : new Date()
  const createdYear = created.getFullYear()
  let best = createdYear
  let bestDistance = Infinity
  for (const year of [createdYear - 1, createdYear, createdYear + 1]) {
    const distance = Math.abs(new Date(year, monthIdx, 15).getTime() - created.getTime())
    if (distance < bestDistance) { bestDistance = distance; best = year }
  }
  return { year: best, monthIdx: monthIdx }
}

type RawDeliverable = { id: string; delivery_files: { id: string; created_at: string; version_label?: string | null; delivery_status?: string | null }[] | null }
// A draft is not delivered, so it counts for nothing here until it is sent.
const deliveredOf = (d: RawDeliverable) => (d.delivery_files ?? []).filter((f) => isClientVisible(f.delivery_status))
const cutsOf = (d: RawDeliverable) => deliveredOf(d).filter((f) => f.version_label !== 'raw_files')
const isRawOnly = (d: RawDeliverable) => deliveredOf(d).length > 0 && cutsOf(d).length === 0
type RawJob = {
  id: string
  name: string
  status: string | null
  created_at: string | null
  client_id: string
  deliverables: RawDeliverable[] | null
}
type RawClient = {
  id: string
  name: string
  monthly_retainer: number | null
  shoots_per_month: number | null
  videos_per_month: number | null
  retainer_paused_from: string | null
  videos_open_ended: boolean | null
  is_volunteer: boolean | null
}

/**
 * Build the retainer content backlog from live CRM data.
 *
 * `now` is injectable so the caller controls the timezone reference — every
 * caller passes NZ wall-clock, because "is August late?" depends on the local
 * date, not UTC.
 */
export async function getContentBacklog(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  now: Date = new Date(),
  // Scope to one client (the client portal). Everything else wants them all.
  opts: { clientId?: string } = {}
): Promise<ContentBacklog> {
  const nzNow = new Date(now.toLocaleString('en-US', { timeZone: 'Pacific/Auckland' }))
  const currentYear = nzNow.getFullYear()
  const currentMonthIdx = nzNow.getMonth()
  const currentKey = monthKey(currentYear, currentMonthIdx)

  // ── Everything this function needs, in ONE round trip ────────────────────
  //
  // It used to be three queries deep: retainer clients, then their jobs, then
  // their shoots. The last two were made concurrent first, and then both were
  // folded into the clients query as embedded resources, which is what
  // PostgREST is for — clients → jobs → deliverables → delivery_files all hang
  // off real foreign keys, and so does events.client_id.
  //
  // That matters more than the row counts suggest. This is called from inside
  // getAttention's Promise.all, so the home screen waits on the longest chain
  // in that group and this was always it; and a Supabase call is an HTTPS
  // request to PostgREST, which costs real time even with compute sitting in
  // the same datacentre as the database.
  //
  // Verified against live data that the flattened embeds are byte-identical to
  // what the separate queries returned.
  const CLIENT_COLS = 'id, name, monthly_retainer, shoots_per_month, videos_per_month, retainer_paused_from, videos_open_ended, is_volunteer'
  // Done and cancelled jobs are included on purpose: a finished month still
  // shipped its videos, and dropping it would invent a hole in the history.
  const JOB_EMBED = 'jobs(id, name, status, created_at, client_id, deliverables(id, delivery_files(id, created_at, version_label, delivery_status)))'
  // Shoots, bucketed below by the NZ calendar month they happened in.
  // Deliberately keyed off the event's own client_id rather than its job: a
  // retainer month job holds one shoot_date, so a month with two shoots in it
  // could never be represented through the job. Logging the shoot directly
  // against the client is the only way the second one exists at all.
  const SHOOT_EMBED = 'events(client_id, date, shoot_outcome)'
  // Months agreed to skip. Rides in the same round trip.
  const WAIVER_EMBED = 'retainer_waivers(month, reason)'

  // Archiving a client is supposed to take it off every list that chases
  // ongoing work. This one was missing the check every other retainer query
  // already has (see /api/weekly-briefing) — so archiving Nelson City Framers
  // didn't move it, it just kept accruing "videos owed" against a client that
  // isn't being billed any more.
  const scoped = <Q extends { eq: (col: string, val: string) => Q }>(q: Q): Q =>
    opts.clientId ? q.eq('id', opts.clientId) : q

  let rows = await scoped(supabase
    .from('clients')
    .select(`${CLIENT_COLS}, ${JOB_EMBED}, ${SHOOT_EMBED}, ${WAIVER_EMBED}`))
    .eq('client_category', 'retainer')
    .neq('status', 'archived')
    // Filters the EMBEDDED events only — a retainer with no shoots still comes
    // back, with an empty array.
    .eq('events.event_type', 'shoot')
    // A month bucket below reads jobs[0] for its id and joins the rest of the
    // names in array order, so the order of this embed is load-bearing when a
    // client has two jobs in one month. The old separate query had no ORDER BY
    // at all and took whatever Postgres handed back, which meant that name was
    // never stable in the first place. Oldest first, explicitly.
    .order('created_at', { referencedTable: 'jobs', ascending: true })

  // The shoot log is the one part of this that may not exist yet:
  // events.client_id arrives with supabase/migration_shoot_log.sql, which was
  // run by hand. Asking for an embed that has no foreign key behind it fails
  // the WHOLE query, which would take the Retainers page and the assistant's
  // context down with it — so on failure this drops just the shoot embed and
  // asks again. Still one round trip in the normal case, and the fallback
  // loses the shoot counts exactly as the old try/catch did.
  let shootsAvailable = true
  if (rows.error) {
    console.warn('[content-backlog] shoot counts unavailable, continuing without them:', rows.error.message)
    shootsAvailable = false
    rows = await scoped(supabase
      .from('clients')
      .select(`${CLIENT_COLS}, ${JOB_EMBED}, ${WAIVER_EMBED}`))
      .eq('client_category', 'retainer')
      .neq('status', 'archived')
      .order('created_at', { referencedTable: 'jobs', ascending: true })
  }

  type NestedClient = RawClient & {
    jobs?: RawJob[]
    events?: { client_id: string | null; date: string; shoot_outcome: string | null }[]
    retainer_waivers?: { month: string; reason: string | null }[]
  }
  const nested = (rows.data ?? []) as NestedClient[]

  // NestedClient is a RawClient with two extra keys, so this needs no copying:
  // the rest of the file reads only the RawClient fields, and every value that
  // leaves this function is mapped field by field into ClientBacklog below.
  const clients: RawClient[] = nested
  if (clients.length === 0) {
    return {
      today: nzNow.toLocaleDateString('en-CA'),
      current_month: currentKey,
      method: 'Counted from videos actually uploaded to the portal.',
      clients: [],
      totals: { videos_owed: 0, clients_behind: 0, months_never_started: 0 },
    }
  }

  const jobs: RawJob[] = []
  const shootsByClientMonth = new Map<string, Map<string, number>>()
  for (const c of nested) {
    for (const j of c.jobs ?? []) jobs.push(j)
    if (!shootsAvailable) continue
    for (const row of c.events ?? []) {
      if (!row.client_id || !row.date || row.shoot_outcome === 'missed') continue
      // NZ local month, matching how every other date in this file is read.
      const key = new Date(row.date).toLocaleDateString('en-CA', { timeZone: 'Pacific/Auckland' }).slice(0, 7)
      const forClient = shootsByClientMonth.get(row.client_id) ?? new Map<string, number>()
      forClient.set(key, (forClient.get(key) ?? 0) + 1)
      shootsByClientMonth.set(row.client_id, forClient)
    }
  }

  const waivers = new Map<string, Map<string, string | null>>(
    nested.map((c) => [c.id, new Map((c.retainer_waivers ?? []).map((w) => [w.month, w.reason]))])
  )

  const shootsFor = (clientId: string, month: string) =>
    shootsByClientMonth.get(clientId)?.get(month) ?? 0

  const result: ClientBacklog[] = []

  for (const client of clients) {
    const clientJobs = jobs.filter((j) => j.client_id === client.id)

    // Group month-named jobs by month. Two jobs for the same month merge —
    // their deliverables all count toward that month.
    const byMonth = new Map<string, { year: number; monthIdx: number; jobs: RawJob[] }>()
    for (const job of clientJobs) {
      const parsed = parseJobMonth(job.name, job.created_at)
      if (!parsed) continue
      const key = monthKey(parsed.year, parsed.monthIdx)
      const existing = byMonth.get(key)
      if (existing) existing.jobs.push(job)
      else byMonth.set(key, { year: parsed.year, monthIdx: parsed.monthIdx, jobs: [job] })
    }

    // No month-named jobs means there's no cadence to measure against. Say
    // nothing rather than inventing a backlog out of one-off project work.
    if (byMonth.size === 0) continue

    const countFor = (entry: { jobs: RawJob[] }) => {
      // Raw files aren't a video: a deliverable holding only raw footage
      // neither counts toward the month nor as one delivered.
      const deliverables = entry.jobs.flatMap((j) => j.deliverables ?? []).filter((d) => !isRawOnly(d))
      const uploaded = deliverables.filter((d) => cutsOf(d).length > 0).length
      return { expected: deliverables.length, uploaded }
    }

    // Typical monthly volume, used to size months that were never created at
    // all (no job means no deliverables to count).
    //
    // `videos_per_month` is the authoritative retainer target when it's set —
    // ask Arlo, don't guess. Falling back to "the most recent month that had
    // deliverables" used to be the only source, and it broke the moment one
    // month shipped light: a July scoped to three videos (one combined into
    // another, say) silently became the new "typical" for August and every
    // month after, with nothing to correct it back to the real number.
    const sortedKeys = [...byMonth.keys()].sort()
    const openEnded = !!client.videos_open_ended
    let typical = openEnded ? 0 : client.videos_per_month ?? 0
    if (typical === 0 && !openEnded) {
      for (const key of [...sortedKeys].reverse()) {
        const { expected } = countFor(byMonth.get(key)!)
        if (expected > 0) { typical = expected; break }
      }
    }
    if (typical === 0 && !openEnded) typical = client.shoots_per_month ?? 0
    if (typical === 0 && !openEnded) continue

    // A paused retainer owes nothing from the pause month on, so the walk
    // stops there instead of at today. Without this a pause read as a run of
    // never-started months, each sized at the full monthly volume.
    const pausedFrom = client.retainer_paused_from?.slice(0, 7) ?? null

    // Walk every month from the client's first content month to now, so gaps
    // show up as months rather than being skipped over.
    const first = byMonth.get(sortedKeys[0])!
    const months: MonthStatus[] = []
    let cursorYear = first.year
    let cursorMonth = first.monthIdx
    let guard = 0

    while (guard++ < 36) {
      const key = monthKey(cursorYear, cursorMonth)
      if (pausedFrom && key >= pausedFrom) break
      const entry = byMonth.get(key)
      const { expected, uploaded } = entry ? countFor(entry) : { expected: 0, uploaded: 0 }
      // Open-ended: a month expects exactly what it delivered, so it is never
      // short, and a month with nothing in it is just a quiet month.
      // Waived: whatever was uploaded stands, nothing more is expected.
      const waived = waivers.get(client.id)?.has(key) ?? false
      const effectiveExpected = waived || openEnded ? uploaded : entry && expected > 0 ? expected : typical

      months.push({
        month: key,
        label: monthLabel(cursorYear, cursorMonth),
        jobId: entry?.jobs[0]?.id ?? null,
        jobName: entry?.jobs.map((j) => j.name).join(' + ') ?? null,
        expected: effectiveExpected,
        uploaded,
        missing: Math.max(0, effectiveExpected - uploaded),
        shoots: shootsFor(client.id, key),
        jobExists: !!entry,
        jobDone: !!entry?.jobs.some((j) => ['delivered', 'handed_over', 'cancelled'].includes(j.status ?? '')),
        isCurrentMonth: key === currentKey,
        waived,
        waiveReason: waived ? waivers.get(client.id)?.get(key) ?? null : null,
      })

      if (key === currentKey) break
      cursorMonth++
      if (cursorMonth > 11) { cursorMonth = 0; cursorYear++ }
    }

    const pastMonths = months.filter((m) => !m.isCurrentMonth)
    const behindMonths = pastMonths.filter((m) => m.missing > 0)

    const allUploads = clientJobs
      .flatMap((j) => j.deliverables ?? [])
      .flatMap((d) => cutsOf(d))
      .map((f) => f.created_at)
      .filter(Boolean)
      .sort()

    result.push({
      clientId: client.id,
      clientName: client.name,
      monthlyRetainer: client.monthly_retainer,
      typicalVideosPerMonth: typical,
      videosPerMonth: client.videos_per_month ?? null,
      shootsPerMonth: client.shoots_per_month ?? null,
      openEnded,
      volunteer: !!client.is_volunteer,
      pausedFrom,
      shootsThisMonth: shootsFor(client.id, currentKey),
      months,
      overdueMonths: behindMonths.length,
      videosOwed: behindMonths.reduce((sum, m) => sum + m.missing, 0),
      monthsNeverStarted: pastMonths.filter((m) => !m.jobExists && !m.waived).length,
      currentMonth: months.find((m) => m.isCurrentMonth) ?? null,
      lastUploadAt: allUploads.length > 0 ? allUploads[allUploads.length - 1] : null,
    })
  }

  // Worst offenders first — that's the order Arlo needs to hear it in.
  result.sort((a, b) => b.videosOwed - a.videosOwed || b.overdueMonths - a.overdueMonths)

  return {
    today: nzNow.toLocaleDateString('en-CA'),
    current_month: currentKey,
    method: 'Videos counted from actual uploads to the client portal, not job status. A month with no job at all counts as fully outstanding, sized by that client\'s typical monthly volume.',
    clients: result,
    totals: {
      videos_owed: result.reduce((sum, c) => sum + c.videosOwed, 0),
      clients_behind: result.filter((c) => c.videosOwed > 0).length,
      months_never_started: result.reduce((sum, c) => sum + c.monthsNeverStarted, 0),
    },
  }
}

/**
 * Compact one-line-per-client summary for injecting into a prompt.
 *
 * Every tracked month is listed with its real numbers, including the ones that
 * are fully delivered. Summarising those as "all delivered" without figures
 * left a vacuum the model would fill with invented counts when asked about a
 * specific month, so the cheap fix is to never omit a number.
 */
export function summariseBacklog(backlog: ContentBacklog): string {
  if (backlog.clients.length === 0) return ''

  const pastPart = (m: MonthStatus) => {
    const flags: string[] = []
    if (m.waived) flags.push(`WAIVED${m.waiveReason ? `: ${m.waiveReason}` : ''}, owes nothing`)
    else if (!m.jobExists) flags.push('job never created')
    if (m.waived) { /* said above */ }
    else if (m.missing > 0) flags.push(`${m.missing} owed`)
    else flags.push('delivered')
    flags.push(`${m.shoots} shoot${m.shoots === 1 ? '' : 's'}`)
    return `${m.label} ${m.uploaded}/${m.expected} (${flags.join(', ')})`
  }

  const lines = backlog.clients.map((c) => {
    const past = c.months.filter((m) => !m.isCurrentMonth)
    const headline = c.videosOwed > 0
      ? `owes ${c.videosOwed} video${c.videosOwed === 1 ? '' : 's'}`
      : 'owes nothing, past months all delivered'

    const pastText = past.length > 0 ? ` Past months: ${past.map(pastPart).join('; ')}.` : ''
    const cur = c.currentMonth
    const shootTarget = c.shootsPerMonth ? ` of ${c.shootsPerMonth}` : ''
    const curText = cur
      ? ` Current month ${cur.label}: ${cur.uploaded}/${cur.expected} uploaded so far${cur.jobExists ? '' : ', job not created yet'}, ${cur.shoots}${shootTarget} shoot${cur.shoots === 1 && !shootTarget ? '' : 's'} logged.`
      : ''

    const paused = c.pausedFrom ? ` Retainer PAUSED from ${c.pausedFrom}: nothing is owed for that month or after, and it is not current work.` : ''
    const cadence = c.shootsPerMonth ? `, ${c.shootsPerMonth} shoots/month` : ''
    // "~" only where the number is still inferred from job history. Where the
    // target is actually stored, say it flat, because hedging a figure Arlo
    // himself set reads as though the CRM does not trust its own record.
    const volume = c.openEnded
      ? 'no set number of videos (whatever each shoot yields, so nothing is ever owed)'
      : c.videosPerMonth
      ? `${c.videosPerMonth} videos/month`
      : `~${c.typicalVideosPerMonth} videos/month (inferred, no target set)`
    const pay = c.volunteer ? 'VOLUNTEER, unpaid, Arlo does this for free' : `$${c.monthlyRetainer ?? 0}/mo`
    return `${c.clientName} [${pay}, ${volume}${cadence}]: ${headline}.${pastText}${curText}${paused}`
  })

  return [
    'Retainer content backlog, counted from actual video files uploaded to the client portal rather than job status.',
    `AUTHORITATIVE TOTAL OWED: ${backlog.totals.videos_owed} video${backlog.totals.videos_owed === 1 ? '' : 's'} across ${backlog.totals.clients_behind} client${backlog.totals.clients_behind === 1 ? '' : 's'}. Use this number as given, and never recompute it.`,
    'Past months and the current month are two different categories and must never be added together into any combined figure, in any framing ("total videos to sort out", "across both months", "that need jobs and uploads", or similar). Only past months are behind. The current month is upcoming work still in progress, expected but not yet due, so its expected count is never debt and never joins a total with what is actually owed. If you want to mention both, say them as two separate sentences with two separate numbers, never summed.',
    'Every figure below is uploaded/expected, so quote them directly rather than estimating.',
    'Shoot counts are filming days logged against the client, which is a separate thing from videos delivered: one shoot often yields several videos, and a month can be fully shot with nothing edited yet. A month showing 0 shoots usually means Arlo has not told you about them rather than that no filming happened, so treat a zero as a prompt to ask, never as proof nothing was shot. Use log_shoot when he says he has done one.',
    ...lines.map((l) => `  ${l}`),
  ].join('\n')
}
