import type Anthropic from '@anthropic-ai/sdk'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase-admin'
import { readSettings, writeSetting, SETTING_KEYS } from '@/lib/crm/settings'
import { addLocation, changeLocation, recalcLocation, removeLocation, setLocationDate } from '@/lib/crm/locations'
import { addPerson, listPeople, removePerson, resendInvite } from '@/lib/crm/portal-people'
import { addRevision, answerRevision, type RevisionResponse } from '@/lib/crm/revisions'
import { deleteClientPhoto, deleteDeliveryFile, setDeliveryStatus } from '@/lib/crm/files'
import { setShootLocation, setShootOutcome } from '@/lib/crm/shoot-outcome'
import { runSuggestion, undoSuggestion } from '@/lib/crm/email-suggestion'
import { syncCalendarNow } from '@/lib/crm/calendar'
import { writeShotList } from '@/lib/shoot-pack'
import { syncClientMail } from '@/lib/client-mail'
import { runMonthSetup } from '@/lib/month-setup'
import { syncClientLifetimeValues } from '@/lib/lifetime-value'

// The rest of what the dashboard's buttons do, for Tui. Each tool calls the
// same lib/crm function as the button it matches, so nothing is done half way
// (a location without its distance, a deleted file still in storage).
//
// Adding a button to the CRM? Give Tui the same thing: here when it does more
// than write one row, or in CRM_WRITE_TABLES (lib/ai-tools.ts) when it doesn't.

type Input = Record<string, unknown>

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object' as const, properties, required })
const str = (description?: string) => ({ type: 'string', ...(description ? { description } : {}) })

export const CRM_TOOLS: Anthropic.Tool[] = [
  {
    name: 'get_settings',
    description: 'Read the CRM settings and what each one does. Look here when Arlo wants something gone or changed that has no record of its own, like the Instagram post days on the calendar or a kind of row in Your week.',
    input_schema: obj({}),
  },
  {
    name: 'update_setting',
    description: `Change one CRM setting. Settings: ${SETTING_KEYS.join(', ')}. Call get_settings first unless you know the values it takes. week_hidden_kinds is the whole list, so keep the kinds already there.`,
    input_schema: obj({ key: { type: 'string', enum: SETTING_KEYS }, value: str() }, ['key', 'value']),
  },
  {
    name: 'job_location',
    description: 'Add, change, date, re-measure or remove a shoot location on a job. Works out the return distance and keeps the job and its shoot event in step. Read the locations on a job with crm_read table job_locations.',
    input_schema: obj({
      action: { type: 'string', enum: ['add', 'change', 'set_date', 'recalculate', 'remove'] },
      job_id: str('For add.'),
      location_id: str('For everything except add.'),
      address: str('For add and change.'),
      shoot_date: str('YYYY-MM-DD, for add and set_date. Empty clears it.'),
    }, ['action']),
  },
  {
    name: 'confirm_shoot',
    description: 'Answer the "Did the shoot happen?" and "Where was the shoot?" rows in Your week. happened false means it did not go ahead, so it stops counting toward the client\'s month and the mileage log. Pass address when Arlo says where it was. event_id comes from get_your_week or list_events.',
    input_schema: obj({ event_id: str(), happened: { type: 'boolean' }, address: str('Where it was, for the mileage log.') }, ['event_id']),
  },
  {
    name: 'shot_list',
    description: 'Change the shot list in a shoot pack. Pass text to save it exactly as given, or leave text out to have a fresh one drafted from the job. Read the current one with crm_read table events, column shot_list.',
    input_schema: obj({ event_id: str('The shoot event.'), text: str() }, ['event_id']),
  },
  {
    name: 'add_revision',
    description: 'Log a change request against one delivered file, counting it as a round. Use when a client asked for changes by phone or email. Sends nothing.',
    input_schema: obj({ job_id: str(), file_id: str('From crm_read table delivery_files.'), request: str('The changes wanted.') }, ['job_id', 'file_id', 'request']),
  },
  {
    name: 'answer_revision',
    description: 'Accept, decline or reply to a client revision request. Emails the client, so it puts a Send button in front of Arlo.',
    input_schema: obj({ revision_id: str(), response: { type: 'string', enum: ['accepted', 'declined', 'reply'] }, reply: str('Message to the client. Required for reply.') }, ['revision_id', 'response']),
  },
  {
    name: 'set_delivery_status',
    description: 'Mark a delivered file not_sent, viewed or approved. not_sent makes it a draft, hidden from the client portal; viewed and approved keep it (or put it) in the portal. Sends nothing. To send it to the client use send_delivery_file.',
    input_schema: obj({ file_id: str(), status: { type: 'string', enum: ['not_sent', 'viewed', 'approved'] } }, ['file_id', 'status']),
  },
  {
    name: 'send_delivery_file',
    description: 'Email the client that an already uploaded file is ready in their portal, and mark it sent. Puts a Send button in front of Arlo.',
    input_schema: obj({ file_id: str('From crm_read table delivery_files.') }, ['file_id']),
  },
  {
    name: 'delete_delivery_file',
    description: 'Delete a delivered video or photo from a job for good, stored file included. Only when Arlo names the file.',
    input_schema: obj({ file_id: str('From crm_read table delivery_files.') }, ['file_id']),
  },
  {
    name: 'delete_client_photo',
    description: 'Delete a photo from a client record for good, stored file included. Only when Arlo names the photo.',
    input_schema: obj({ photo_id: str('From crm_read table client_photos.') }, ['photo_id']),
  },
  {
    name: 'list_portal_people',
    description: 'The extra people who can sign in to a client portal, besides the main contact.',
    input_schema: obj({ client_id: str() }, ['client_id']),
  },
  {
    name: 'add_portal_person',
    description: 'Give another person at a client their own portal login and email them an invite. Only with an address Arlo gave you. Puts a Send button in front of him. The main contact uses send_portal_login instead.',
    input_schema: obj({ client_id: str(), name: str(), email: str() }, ['client_id', 'name', 'email']),
  },
  {
    name: 'resend_portal_invite',
    description: 'Send an extra portal person their invite again, to the address already on their login.',
    input_schema: obj({ client_id: str(), user_id: str('From list_portal_people.') }, ['client_id', 'user_id']),
  },
  {
    name: 'remove_portal_person',
    description: 'Remove an extra person from a client portal. Deletes their login.',
    input_schema: obj({ client_id: str(), user_id: str('From list_portal_people.') }, ['client_id', 'user_id']),
  },
  {
    name: 'mark_notifications_read',
    description: 'Mark every notification as read.',
    input_schema: obj({}),
  },
  {
    name: 'unhide_week_item',
    description: 'Bring back a Your week row that was put away or snoozed. Leave key out to list what is put away.',
    input_schema: obj({ key: str() }),
  },
  {
    name: 'email_suggestion',
    description: 'Do, or undo, the action suggested on a client email in Your week (add the event, move the booking, add the reminder), the same as its button. email_id comes from get_your_week.',
    input_schema: obj({ email_id: str(), action: { type: 'string', enum: ['do', 'undo'] } }, ['email_id', 'action']),
  },
  {
    name: 'refresh_crm',
    description: 'Run one of the CRM background jobs now: client_mail (check for new client emails), google_calendar (sync the calendar both ways), monthly_jobs (make any missing monthly content jobs), lifetime_values (client totals from Xero).',
    input_schema: obj({ what: { type: 'string', enum: ['client_mail', 'google_calendar', 'monthly_jobs', 'lifetime_values'] } }, ['what']),
  },
]

const READ_ONLY = new Set(['get_settings', 'list_portal_people'])
export const CRM_MUTATING = CRM_TOOLS.map((t) => t.name).filter((n) => !READ_ONLY.has(n))
/** These email a client, so Arlo presses the button (CONFIRM_TOOLS in lib/ai-tools.ts). */
export const CRM_CONFIRM = ['answer_revision', 'send_delivery_file', 'add_portal_person']

/** What the Send button says, or null when the tool is not one of these. */
export async function describeCrmTool(name: string, input: Input): Promise<string | null> {
  if (!CRM_CONFIRM.includes(name)) return null
  const db = createAdminClient()
  const id = (k: string) => String(input[k] ?? '')
  type Client = { name: string; email: string | null } | null
  const who = (c: Client | undefined) => c ? `${c.name}${c.email ? ` at ${c.email}` : ' (no email on file, so nothing is sent)'}` : 'the client'
  try {
    if (name === 'add_portal_person') {
      const { data } = await db!.from('clients').select('name').eq('id', id('client_id')).single()
      return `Give ${id('name')} (${id('email')}) a login to ${data?.name ?? 'this client'}'s portal and email them the invite.`
    }
    if (name === 'send_delivery_file') {
      const { data } = await db!.from('delivery_files').select('original_name, deliverables(jobs(name, clients(name, email)))').eq('id', id('file_id')).single()
      const job = (data?.deliverables as unknown as { jobs: { name: string; clients: Client } | null } | null)?.jobs
      return `Send "${data?.original_name ?? 'this file'}"${job ? ` from "${job.name}"` : ''} to ${who(job?.clients)}.`
    }
    const { data } = await db!.from('revisions').select('round, jobs(name, clients(name, email))').eq('id', id('revision_id')).single()
    const job = data?.jobs as unknown as { name: string; clients: Client } | null
    const verb = input.response === 'accepted' ? 'Accept' : input.response === 'declined' ? 'Decline' : 'Reply to'
    const reply = id('reply').trim()
    return `${verb} revision round ${data?.round ?? ''}${job ? ` on "${job.name}"` : ''} and email ${who(job?.clients)}${reply ? `: "${reply}"` : '.'}`
  } catch {
    return 'Email this to the client.'
  }
}

const ok = (rest: object = {}) => JSON.stringify({ success: true, ...rest })
const fail = (error: string) => JSON.stringify({ error })
const NO_ADMIN = 'The server is missing its service key, so this cannot be done from here.'

/** Runs one of CRM_TOOLS, or returns null when the name is not one of them. */
export async function runCrmTool(
  name: string,
  input: Input,
  db: SupabaseClient,
  runTool: (name: string, input: Input, db: SupabaseClient) => Promise<string>,
): Promise<string | null> {
  const s = (k: string) => (typeof input[k] === 'string' ? (input[k] as string).trim() : '')

  switch (name) {
    case 'get_settings': return JSON.stringify(await readSettings(db))

    case 'update_setting': {
      const res = await writeSetting(db, createAdminClient(), s('key'), s('value'))
      return 'error' in res ? fail(res.error) : ok(res)
    }

    case 'job_location': {
      const locationId = s('location_id')
      const action = s('action')
      if (action === 'add' && !s('job_id')) return fail('add needs a job_id.')
      if (action !== 'add' && !locationId) return fail(`${action} needs a location_id.`)
      if ((action === 'add' || action === 'change') && !s('address')) return fail('Pass the address.')
      if (s('shoot_date') && !/^\d{4}-\d{2}-\d{2}$/.test(s('shoot_date'))) return fail('shoot_date must be YYYY-MM-DD.')
      if (action === 'set_date') {
        const { error } = await setLocationDate(db, locationId, s('shoot_date') || null)
        return error ? fail(error) : ok()
      }
      if (action === 'remove') {
        const { error } = await removeLocation(db, locationId)
        return error ? fail(error) : ok()
      }
      const res = action === 'add' ? await addLocation(db, s('job_id'), { text: s('address') }, undefined, s('shoot_date') || null)
        : action === 'change' ? await changeLocation(db, locationId, { text: s('address') })
        : action === 'recalculate' ? await recalcLocation(db, locationId)
        : { error: 'action must be add, change, set_date, recalculate or remove.' }
      return res.error !== undefined ? fail(res.error) : ok({ location: res.row, ...('warning' in res && res.warning ? { warning: res.warning } : {}) })
    }

    case 'confirm_shoot': {
      if (typeof input.happened !== 'boolean' && !s('address')) return fail('Say whether it happened, or pass the address.')
      if (typeof input.happened === 'boolean') {
        const { error } = await setShootOutcome(db, s('event_id'), input.happened ? 'happened' : 'missed')
        if (error) return fail(error)
      }
      if (!s('address')) return ok()
      const { error, warning } = await setShootLocation(db, s('event_id'), { text: s('address') })
      return error ? fail(error) : ok(warning ? { warning } : {})
    }

    case 'shot_list': {
      const text = s('text')
      if (!text) {
        const res = await writeShotList(db, s('event_id'))
        return res.ok ? ok({ shot_list: res.shotList }) : fail(res.error)
      }
      const { data, error } = await db.from('events').update({ shot_list: text, shot_list_at: new Date().toISOString() }).eq('id', s('event_id')).select('id').maybeSingle()
      return error ? fail(error.message) : data ? ok() : fail('No event has that id.')
    }

    case 'add_revision': {
      const res = await addRevision(db, s('job_id'), s('file_id'), s('request'))
      return res.error ? fail(res.error) : ok(res)
    }

    case 'answer_revision': {
      const response = s('response')
      if (!['accepted', 'declined', 'reply'].includes(response)) return fail('response must be accepted, declined or reply.')
      const res = await answerRevision(db, s('revision_id'), response as RevisionResponse, s('reply'))
      return res.error !== undefined ? fail(res.error) : ok({ emailed: res.emailed ?? 'nobody, there is no email on file' })
    }

    case 'set_delivery_status': {
      if (s('status') === 'sent') return fail('Use send_delivery_file, which emails the client.')
      const res = await setDeliveryStatus(db, s('file_id'), s('status'))
      return res.error ? fail(res.error) : ok()
    }

    case 'send_delivery_file': {
      const res = await setDeliveryStatus(db, s('file_id'), 'sent')
      if (res.emailFailed) return fail('The file is in their portal now, but the email to the client failed.')
      return res.error ? fail(res.error) : ok({ emailed: res.emailed ?? 'nobody, there is no email on file' })
    }

    case 'delete_delivery_file': {
      const res = await deleteDeliveryFile(db, s('file_id'))
      return res.error ? fail(res.error) : ok({ deleted: res.name })
    }

    case 'delete_client_photo': {
      const res = await deleteClientPhoto(db, s('photo_id'))
      return res.error ? fail(res.error) : ok({ deleted: res.name })
    }

    case 'list_portal_people':
    case 'add_portal_person':
    case 'resend_portal_invite':
    case 'remove_portal_person': {
      const admin = createAdminClient()
      if (!admin) return fail(NO_ADMIN)
      const clientId = s('client_id')
      if (name === 'list_portal_people') return JSON.stringify({ people: await listPeople(admin, clientId) })
      const res = name === 'add_portal_person' ? await addPerson(admin, clientId, s('name'), s('email'))
        : name === 'resend_portal_invite' ? await resendInvite(admin, clientId, s('user_id'))
        : await removePerson(admin, clientId, s('user_id'))
      return res.ok ? ok(res.email ? { emailed: res.email } : {}) : fail(res.error)
    }

    case 'mark_notifications_read': {
      const { error } = await db.from('notifications').update({ read: true }).eq('read', false)
      return error ? fail(error.message) : ok()
    }

    case 'unhide_week_item': {
      if (!s('key')) {
        const { data, error } = await db.from('attention_dismissals').select('key, until')
        return error ? fail(error.message) : JSON.stringify({ put_away: data })
      }
      const { data, error } = await db.from('attention_dismissals').delete().eq('key', s('key')).select('key')
      return error ? fail(error.message) : data?.length ? ok() : fail('Nothing put away has that key. Leave key out to list them.')
    }

    case 'email_suggestion': {
      const res = s('action') === 'undo' ? await undoSuggestion(db, s('email_id')) : await runSuggestion(db, s('email_id'), runTool)
      return res.ok ? ok() : fail(res.error ?? 'That did not work.')
    }

    case 'refresh_crm': {
      const admin = createAdminClient()
      if (!admin) return fail(NO_ADMIN)
      const what = s('what')
      try {
        if (what === 'client_mail') return ok(await syncClientMail(admin, { force: true }))
        if (what === 'monthly_jobs') return ok({ report: await runMonthSetup(admin) })
        if (what === 'google_calendar') {
          const r = await syncCalendarNow(admin)
          return r.synced ? ok(r) : fail(r.error ?? r.note ?? 'The calendar did not sync.')
        }
        if (what === 'lifetime_values') {
          const r = await syncClientLifetimeValues(db)
          return r.connected ? ok(r) : fail('Xero is not connected.')
        }
      } catch (err) {
        return fail(err instanceof Error ? err.message : 'That did not finish.')
      }
      return fail('what must be client_mail, google_calendar, monthly_jobs or lifetime_values.')
    }

    default: return null
  }
}
