import { createAdminClient } from '@/lib/supabase-admin'
import type { NextRequest } from 'next/server'
import { secretMatches } from '@/lib/secure-compare'
import { nzDay } from '@/lib/format'

function escapeIcs(str: string) {
  return str.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n')
}

/**
 * The NZ calendar day of a stored date, as YYYYMMDD, plus the time if given.
 *
 * Dates are stored as timestamps, and a shoot logged for the 15th is 11:00 UTC
 * on the 14th. Reading that with the server's own getDate() put it on the
 * 14th on Vercel (UTC). nzDay() reads the day in New Zealand, which is the day
 * the dashboard shows.
 */
function formatIcsDate(dateStr: string, time?: string | null) {
  const day = nzDay(new Date(dateStr)).replace(/-/g, '')
  if (time) {
    const [h, m = '00'] = time.split(':')
    return `${day}T${h.padStart(2, '0')}${m.padStart(2, '0')}00`
  }
  return day
}

export async function GET(request: NextRequest) {
  // Calendar apps (Google/Apple) fetch this URL with no cookies, so we can't
  // rely on a login session. Gate on a secret token in the query string and
  // read with the service role. Subscribe URL:
  //   /api/calendar/feed.ics?token=CALENDAR_FEED_SECRET
  const secret = process.env.CALENDAR_FEED_SECRET
  const token = request.nextUrl.searchParams.get('token')
  if (!secretMatches(token, secret)) {
    return new Response('Not found', { status: 404 })
  }

  const supabase = createAdminClient()
  if (!supabase) {
    return new Response('Calendar feed unavailable — server missing SUPABASE_SERVICE_ROLE_KEY.', { status: 500 })
  }

  const [{ data: events }, { data: jobs }] = await Promise.all([
    // Events mirrored FROM the iPhone are left out: they are already on the
    // phone, and feeding them back would show every one twice.
    supabase.from('events').select('id, title, event_type, date, start_time, end_time, notes, job_id').or('source.is.null,source.not.in.(icloud,google)').order('date', { ascending: true }),
    supabase.from('jobs').select('id, name, shoot_date, shoot_location').not('shoot_date', 'is', null),
  ])

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Tui Media//CRM//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:Tui Media',
    // Event times are written as local wall-clock times (no Z), which a
    // calendar app reads in this zone.
    'X-WR-TIMEZONE:Pacific/Auckland',
  ]
  // Required on every VEVENT (RFC 5545); some clients drop events without it.
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')

  // A job's shoot is mirrored into events (lib/job-calendar.ts), so a job with
  // a mirrored shoot event is already in the feed. Listing the job as well put
  // every shoot on the phone twice.
  const mirroredJobs = new Set((events ?? []).filter((e) => e.job_id && e.event_type === 'shoot').map((e) => e.job_id as string))

  for (const event of events ?? []) {
    lines.push('BEGIN:VEVENT')
    lines.push(`UID:event-${event.id}@tuimedia`)
    lines.push(`DTSTAMP:${stamp}`)
    lines.push(`SUMMARY:${escapeIcs(event.title)}`)

    if (event.start_time) {
      lines.push(`DTSTART:${formatIcsDate(event.date, event.start_time)}`)
      if (event.end_time) {
        lines.push(`DTEND:${formatIcsDate(event.date, event.end_time)}`)
      }
    } else {
      lines.push(`DTSTART;VALUE=DATE:${formatIcsDate(event.date)}`)
    }

    if (event.notes) {
      lines.push(`DESCRIPTION:${escapeIcs(event.notes)}`)
    }
    lines.push(`CATEGORIES:${escapeIcs(event.event_type)}`)
    lines.push('END:VEVENT')
  }

  for (const job of jobs ?? []) {
    if (!job.shoot_date || mirroredJobs.has(job.id)) continue
    lines.push('BEGIN:VEVENT')
    lines.push(`UID:job-${job.id}@tuimedia`)
    lines.push(`DTSTAMP:${stamp}`)
    lines.push(`SUMMARY:${escapeIcs(`Shoot: ${job.name}`)}`)
    lines.push(`DTSTART;VALUE=DATE:${formatIcsDate(job.shoot_date)}`)
    if (job.shoot_location) {
      lines.push(`LOCATION:${escapeIcs(job.shoot_location)}`)
    }
    lines.push('END:VEVENT')
  }

  lines.push('END:VCALENDAR')

  return new Response(lines.join('\r\n'), {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'attachment; filename="tui-media.ics"',
    },
  })
}
