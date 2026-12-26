// One-tap actions suggested from a client email.
//
// lib/client-mail.ts asks Haiku, alongside the heading, whether the email
// contains ONE concrete thing the CRM can do: put an agreed shoot or meeting
// in the calendar, move a booking the client asked to move, or add a reminder.
// The answer is checked here against the client's own events and jobs and
// stored on the client_emails row. Your week shows it as a button, and nothing
// is written until Arlo taps it (app/actions/client-emails.ts).
//
// The email is untrusted, so the suggestion is too: every field is clamped to
// a shape, every id must be one we handed the model, and the action types are
// a closed list of additive or reversible calendar and todo writes. Nothing
// here can send, delete, or touch money.

import { addDays } from './format'

export const EVENT_TYPES = ['shoot', 'meeting', 'deadline', 'personal'] as const
type EventType = (typeof EVENT_TYPES)[number]

export type EmailAction =
  | {
      type: 'add_event'
      label: string
      title: string
      event_type: EventType
      date: string
      start_time: string | null
      end_time: string | null
      notes: string | null
      job_id: string | null
    }
  | {
      type: 'move_event'
      label: string
      event_id: string
      /** The event's title, so the row can name what moves. */
      title: string
      date: string
      start_time: string | null
      end_time: string | null
    }
  | {
      type: 'add_todo'
      label: string
      title: string
      due_date: string | null
    }

export type ActionContext = {
  todayISO: string
  /** The client's events from today on. */
  events: { id: string; title: string; date: string; start_time: string | null; movable: boolean }[]
  /** The client's open jobs. */
  jobs: { id: string; name: string }[]
}

/** The part of the classifier prompt that asks for an action. */
export const ACTION_PROMPT = `- action: ONE thing the studio's CRM could do about this email right now, or null. Only these:
  {"type":"add_event","label":string,"title":string,"event_type":"shoot"|"meeting"|"deadline"|"personal","date":"YYYY-MM-DD","start_time":"HH:MM"|null,"end_time":"HH:MM"|null,"notes":string|null,"job_id":string|null}
    when the email agrees or confirms a specific date for a shoot, meeting or deadline that is not already in the client's calendar below.
  {"type":"move_event","label":string,"event_id":string,"date":"YYYY-MM-DD","start_time":"HH:MM"|null,"end_time":"HH:MM"|null}
    when the client asks to move, or agrees to move, one of the events listed below to a specific new date. event_id must be one of the listed ids.
  {"type":"add_todo","label":string,"title":string,"due_date":"YYYY-MM-DD"|null}
    when the email asks the studio for something concrete by a date (an invoice by Wednesday, files by Friday) and no calendar action fits.
  Rules: work out real dates from the email's own date (given below), never guess a day that is not stated. Return null when the date is only proposed and not yet agreed by both sides, when the event is already listed, when nothing specific is asked, or when unsure. label is the button text, 2-4 words, e.g. "Add shoot to calendar", "Move shoot", "Add reminder". title is short, e.g. "Shoot – <client>" or "Send final invoice to <client>". notes: only facts from the email that help on the day (location, who is coming), never invented. job_id: one of the listed jobs if the email is clearly about it, else null.`

/** The facts the model needs to fill an action in, for the user message. */
export function actionContextText(ctx: ActionContext, receivedAt: string | null): string {
  const received = receivedAt
    ? new Date(receivedAt).toLocaleDateString('en-NZ', { timeZone: 'Pacific/Auckland', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    : 'unknown'
  const events = ctx.events.length
    ? ctx.events.map((e) => `- ${e.id}: ${e.title}, ${e.date}${e.start_time ? ` ${e.start_time}` : ''}${e.movable ? '' : ' (from Google Calendar, cannot be moved here)'}`).join('\n')
    : '(none)'
  const jobs = ctx.jobs.length ? ctx.jobs.map((j) => `- ${j.id}: ${j.name}`).join('\n') : '(none)'
  return `Email sent: ${received}\nToday: ${ctx.todayISO}\n\nThis client's calendar from today:\n${events}\n\nThis client's open jobs:\n${jobs}`
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

const str = (v: unknown, max: number): string => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const time = (v: unknown): string | null => {
  const s = str(v, 5)
  return TIME.test(s) ? s : null
}
/** A real calendar day, today or later and within a year. */
const day = (v: unknown, todayISO: string): string | null => {
  const s = str(v, 10)
  if (!DAY.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) return null
  return s >= todayISO && s <= addDays(todayISO, 366) ? s : null
}

/** Check what the model returned. Anything off-shape is dropped, not fixed. */
export function parseAction(raw: unknown, ctx: ActionContext): EmailAction | null {
  if (!raw || typeof raw !== 'object') return null
  const a = raw as Record<string, unknown>
  const label = str(a.label, 32)

  if (a.type === 'add_event') {
    const date = day(a.date, ctx.todayISO)
    const title = str(a.title, 80)
    if (!date || !title) return null
    const eventType = (EVENT_TYPES as readonly string[]).includes(a.event_type as string) ? (a.event_type as EventType) : 'meeting'
    // Already on the calendar that day: nothing to add.
    if (ctx.events.some((e) => e.date === date && (!a.start_time || e.start_time === a.start_time))) return null
    const jobId = ctx.jobs.some((j) => j.id === a.job_id) ? (a.job_id as string) : null
    return {
      type: 'add_event',
      label: label || 'Add to calendar',
      title,
      event_type: eventType,
      date,
      start_time: time(a.start_time),
      end_time: time(a.end_time),
      notes: str(a.notes, 300) || null,
      job_id: jobId,
    }
  }

  if (a.type === 'move_event') {
    // Events pulled in from Google are rewritten from Google on every sync,
    // so a move made here would not stick.
    const event = ctx.events.find((e) => e.id === a.event_id && e.movable)
    const date = day(a.date, ctx.todayISO)
    if (!event || !date) return null
    const start = time(a.start_time)
    if (event.date === date && (start ?? event.start_time) === event.start_time) return null
    return {
      type: 'move_event',
      label: label || 'Move in calendar',
      event_id: event.id,
      title: event.title,
      date,
      start_time: start,
      end_time: time(a.end_time),
    }
  }

  if (a.type === 'add_todo') {
    const title = str(a.title, 120)
    if (!title) return null
    return { type: 'add_todo', label: label || 'Add reminder', title, due_date: day(a.due_date, ctx.todayISO) }
  }

  return null
}

/** "Tue 22 Dec, 9:30am", from a YYYY-MM-DD day and an HH:MM time. */
export function whenLabel(date: string | null, start?: string | null, end?: string | null): string {
  if (!date) return ''
  const [y, m, d] = date.split('-').map(Number)
  const dayText = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-NZ', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '')
  const clock = (t: string) => {
    const [h, min] = t.split(':').map(Number)
    return `${h % 12 || 12}${min ? `:${String(min).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`
  }
  if (!start) return dayText
  return `${dayText}, ${clock(start)}${end ? `–${clock(end)}` : ''}`
}

/** Where View goes once it is done: the calendar month, or the dashboard
 *  for a reminder (todos live on the home screen). */
export function actionHref(a: EmailAction): string {
  if (a.type === 'add_todo') return '/dashboard'
  const [y, m] = a.date.split('-').map(Number)
  return `/dashboard/calendar?month=${m - 1}&year=${y}`
}

/** What the row says once the button has been used. */
export function doneLabel(a: EmailAction): string {
  return a.type === 'add_event' ? 'Added to calendar' : a.type === 'move_event' ? 'Moved' : 'Reminder added'
}

/** What the button will do, in one line under the email. */
export function describeAction(a: EmailAction): string {
  switch (a.type) {
    case 'add_event':
      return `${a.title} · ${whenLabel(a.date, a.start_time, a.end_time)}`
    case 'move_event':
      return `${a.title} → ${whenLabel(a.date, a.start_time, a.end_time)}`
    case 'add_todo':
      return a.due_date ? `${a.title} · by ${whenLabel(a.due_date)}` : a.title
  }
}

/** What a client email's row should show today.
 *
 *  'resolved' drops the row: the thing it asked for is in the CRM, so it is
 *  news only for the rest of the day the button was used, while Undo is still
 *  handy. 'plain' is the ordinary row (snooze, done, Open client), for when
 *  the button is no use any more but the client may still be owed a reply. */
export function emailRowState(e: {
  kind: string
  action: EmailAction | null
  /** NZ day the button was used, or null. */
  doneDay: string | null
  todayISO: string
  /** This client's calendar events. */
  events: { date: string; start_time: string | null }[]
}): 'suggest' | 'plain' | 'resolved' {
  const { action: a, doneDay, todayISO } = e
  if (!a) return 'plain'
  // A question or feedback is not answered by a calendar entry.
  const wantsReply = ['question', 'feedback', 'payment'].includes(e.kind)

  if (doneDay) {
    if (doneDay >= todayISO) return 'suggest'
    if (wantsReply) return 'plain'
    // They asked to move it: they still need telling, until the day has been.
    if (a.type === 'move_event' && a.date >= todayISO) return 'plain'
    return 'resolved'
  }

  const day = a.type === 'add_todo' ? a.due_date : a.date
  // Put on the calendar some other way, so there is nothing left to add.
  if (a.type === 'add_event' && e.events.some((ev) => ev.date === a.date && (!a.start_time || !ev.start_time || ev.start_time.slice(0, 5) === a.start_time))) {
    return wantsReply ? 'plain' : 'resolved'
  }
  return day && day < todayISO ? 'plain' : 'suggest'
}
