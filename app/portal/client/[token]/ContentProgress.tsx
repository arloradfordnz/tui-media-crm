import { Fragment } from 'react'
import { Clapperboard, CalendarDays, Check } from 'lucide-react'

// What a client sees about their monthly content: how many videos this month,
// how many are delivered, where the month is up to, when the next shoot is,
// and anything still to come from earlier months. Counts come from the same
// backlog as the Retainers page (videos uploaded to the portal), so the client
// and Arlo are always looking at the same number.

export type PortalProgress = {
  /** `jobName`: the project the shoot is for, when the event is tied to one. */
  nextShoot: { date: string; startTime: string | null; jobName?: string | null } | null
  retainer: {
    videosPerMonth: number
    shootsPerMonth: number | null
    /** No set number of videos: show what came in, never "x of y". */
    openEnded: boolean
    paused: boolean
    currentMonth: { label: string; expected: number; delivered: number; shootsDone: number; markedDone: boolean } | null
    catchUp: { label: string; missing: number; delivered: number; expected: number }[]
    videosOwed: number
  } | null
}

// `date` is a calendar day (YYYY-MM-DD), not an instant, so it is read and
// printed in UTC. Converting it to NZ time moved it: noon UTC is 1am the next
// day in NZ summer, which showed a 30 January shoot as Sunday 31 January.
function dayOf(date: string): Date {
  return new Date(`${date}T12:00:00Z`)
}

function clockTime(startTime: string | null): string | null {
  if (!startTime) return null
  const [h, m] = startTime.split(':').map(Number)
  if (Number.isNaN(h)) return null
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`
}

function shootDay(date: string, startTime: string | null): string {
  const day = dayOf(date).toLocaleDateString('en-NZ', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
  const time = clockTime(startTime)
  return time ? `${day}, ${time}` : day
}

/** "Today", "Tomorrow", "In 9 days", "In 8 weeks": from today in NZ. */
function countdown(date: string): string | null {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Pacific/Auckland' })
  const days = Math.round((dayOf(date).getTime() - dayOf(today).getTime()) / 86_400_000)
  if (days < 0) return null
  if (days === 0) return 'Today'
  if (days === 1) return 'Tomorrow'
  if (days < 21) return `In ${days} days`
  return `In ${Math.round(days / 7)} weeks`
}

/**
 * Arlo Radford's next shoot: the date set large between two hairlines, with
 * the year, start time, project and how long to go on one line under it.
 */
export function ArNextShoot({ shoot }: { shoot: NonNullable<PortalProgress['nextShoot']> }) {
  const d = dayOf(shoot.date)
  const weekday = d.toLocaleDateString('en-NZ', { weekday: 'long', timeZone: 'UTC' })
  const dayMonth = d.toLocaleDateString('en-NZ', { day: 'numeric', month: 'long', timeZone: 'UTC' })
  const time = clockTime(shoot.startTime)
  const left = countdown(shoot.date)
  // The year only when it isn't this one.
  const thisYear = new Date().toLocaleDateString('en-CA', { timeZone: 'Pacific/Auckland' }).slice(0, 4)
  const year = String(d.getUTCFullYear())
  const meta = [
    year !== thisYear && year,
    time && `From ${time}`,
    shoot.jobName,
  ].filter((p): p is string => !!p)
  return (
    <div className="ar-shoot">
      <p className="ar-eyebrow">Next shoot</p>
      <p className="ar-shoot-date">{weekday} <em>{dayMonth}</em></p>
      {/* Each piece wraps as a unit, so a phone never splits a project name
          across lines when it doesn't have to. */}
      <p className="ar-shoot-meta" suppressHydrationWarning>
        {meta.map((p, i) => <Fragment key={i}>{i > 0 && ' · '}<span>{p}</span></Fragment>)}
        {left && <>{meta.length > 0 && ' · '}<strong>{left}</strong></>}
      </p>
    </div>
  )
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** `ar`: an Arlo Radford client, so the site's centred serif heading (the card itself is restyled by arlo-radford.css). */
export default function ContentProgress({ progress, ar = false }: { progress: PortalProgress; ar?: boolean }) {
  const { retainer, nextShoot } = progress
  const month = retainer?.currentMonth ?? null
  const openEnded = !!retainer?.openEnded

  // Three stages a month moves through. Delivered wins; any shoot done or
  // video in means editing; otherwise the month is still waiting on a shoot.
  // With no set number of videos there's no count to reach, so the month is
  // delivered when Arlo marks its job delivered.
  const stage = !month ? null
    : (openEnded ? month.markedDone : month.expected > 0 && month.delivered >= month.expected) ? 2
    : month.shootsDone > 0 || month.delivered > 0 ? 1
    : 0
  const stages = ['Shoot', 'Editing', 'Delivered']

  const subtitle = month
    ? (stage === 2 ? `${month.label} is all delivered` : `Where we're up to in ${month.label}`)
    : retainer?.paused ? 'Your monthly content is paused'
    : nextShoot ? 'Your next shoot' : ''

  return (
    <div>
      {ar ? (
        <div className="ar-section-head">
          <h2 className="ar-h2">Your <em>content</em></h2>
          {subtitle && <p className="ar-section-sub">{subtitle}</p>}
        </div>
      ) : (
      <div className="flex items-center gap-3 mb-4">
        <div className="stat-icon-bubble bubble-sm">
          <Clapperboard className="w-4 h-4" />
        </div>
        <div>
          <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>Your Content</h2>
          {subtitle && <p className="text-xs mt-0.5" style={{ color: 'var(--text-tertiary)' }}>{subtitle}</p>}
        </div>
      </div>
      )}

      <div className="card portal-progress">
        {month && (
          <>
            <div className="portal-progress-head">
              {openEnded ? (
                <p className="portal-progress-count">
                  <strong>{month.delivered}</strong> {month.delivered === 1 ? 'video' : 'videos'}
                </p>
              ) : (
                <p className="portal-progress-count">
                  <strong>{month.delivered}</strong> of {plural(month.expected, 'video')}
                </p>
              )}
              <p className="portal-progress-caption">delivered for {month.label}</p>
            </div>

            {/* A bar only means something against a target. */}
            {!openEnded && month.expected > 0 && (
              <div className="portal-progress-bar" role="img" aria-label={`${month.delivered} of ${month.expected} videos delivered`}>
                {Array.from({ length: month.expected }, (_, i) => (
                  <span key={i} className={i < month.delivered ? 'is-done' : ''} />
                ))}
              </div>
            )}

            <ol className="portal-progress-steps">
              {stages.map((label, i) => {
                const done = i < stage! || stage === 2
                return (
                  <li key={label} className={done ? 'is-done' : i === stage ? 'is-current' : ''} aria-current={i === stage && !done ? 'step' : undefined}>
                    <span className="portal-progress-dot">{done && <Check className="w-3 h-3" strokeWidth={3} />}</span>
                    <span className="portal-progress-step-label">{label}</span>
                  </li>
                )
              })}
            </ol>
          </>
        )}

        {/* Arlo Radford shows a booked shoot in its own block (ArNextShoot),
            so here it only says when one isn't booked yet. */}
        {(nextShoot || month) && (
          <div className="portal-progress-rows">
            {!(ar && nextShoot) && (
            <div className="portal-progress-row">
              <span>{!ar && <CalendarDays className="w-3.5 h-3.5" />} Next shoot</span>
              <span>{nextShoot ? shootDay(nextShoot.date, nextShoot.startTime) : stage === 0 ? "We'll be in touch to book it" : 'Not booked yet'}</span>
            </div>
            )}
            {month && retainer?.shootsPerMonth ? (
              <div className="portal-progress-row">
                <span>Shoots this month</span>
                <span>{month.shootsDone} of {retainer.shootsPerMonth} done</span>
              </div>
            ) : null}
          </div>
        )}

        {retainer && retainer.catchUp.length > 0 && (
          <div className="portal-progress-catchup">
            <p className="portal-progress-catchup-title">
              Still to come from earlier months: <strong>{plural(retainer.videosOwed, 'video')}</strong>
            </p>
            <ul>
              {retainer.catchUp.map((m) => (
                <li key={m.label}>
                  <span>{m.label}</span>
                  <span>{m.delivered} of {m.expected} delivered, {m.missing} to come</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {retainer?.paused && !month && retainer.catchUp.length === 0 && (
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>Nothing outstanding. Let us know when you want to start again.</p>
        )}
      </div>
    </div>
  )
}
