import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createEvent, updateEvent, deleteEvent, EVENT_TYPES } from '@/lib/crm/events'
import { createJob, updateJob, JOB_STATUSES, type Later } from '@/lib/crm/jobs'
import { updateClient, CLIENT_STATUSES, CLIENT_CATEGORIES, PIPELINE_STAGES } from '@/lib/crm/clients'
import { addLead } from '@/lib/crm/leads'
import { createDeliveryUpload, finishDeliveryUpload, sendDelivery, MAX_UPLOAD_BYTES } from '@/lib/crm/delivery-upload'
import { VERSION_LABELS } from '@/lib/tui/portal-upload'
import { syncCalendarNow } from '@/lib/crm/calendar'
import { sendPortalLogin, sendProposalToClient, sendDocumentToClient } from '@/lib/send-to-client'
import { finishCall, startCall, type ToolKind } from '@/lib/mcp/log'
import * as reads from '@/lib/mcp/reads'
import { registerAssistantTools } from '@/lib/mcp/assistant-tools'

// The MCP tools. Every write calls the same lib/crm/* function the dashboard's
// buttons call, so side effects (shoot events, template tasks, activity log,
// notifications) are identical. There is deliberately no tool that deletes a
// client or a job, and nothing here sends email except the four tools whose
// names end in _sends_to_client.

export type ToolContext = { admin: SupabaseClient; userId: string; clientId: string; later: Later }

const id = (what: string) => z.string().uuid().describe(`The ${what} id (a UUID, from a list_ or get_ tool).`)
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour HH:MM')
const limit = z.number().int().min(1).max(100).optional().describe('Max rows, default 25.')

type Def = {
  name: string
  kind: ToolKind
  title: string
  description: string
  input: z.ZodRawShape
  /** Returns data, or { error } on failure. */
  run: (a: Record<string, never> & Record<string, unknown>, c: ToolContext) => Promise<unknown>
  /** Result fields that grant access on their own, kept out of the audit log. */
  secretFields?: string[]
}

const calendarNote = (cal: Awaited<ReturnType<typeof syncCalendarNow>>) => ({ calendar_sync: cal })

const DEFS: Def[] = [
  // ── Read ───────────────────────────────────────────────────────────────────
  { name: 'list_clients', kind: 'read', title: 'List clients', description: 'Search clients by name, email or contact person, optionally by status (active, lead, past, archived).',
    input: { query: z.string().max(100).optional(), status: z.enum(CLIENT_STATUSES).optional(), limit },
    run: (a, c) => reads.listClients(c.admin, a) },
  { name: 'get_client', kind: 'read', title: 'Get a client', description: 'One client with application answers, jobs, upcoming events and documents.',
    input: { client_id: id('client') }, run: (a, c) => reads.getClient(c.admin, a.client_id as string) },
  { name: 'list_leads', kind: 'read', title: 'List leads', description: 'Clients whose status is lead, newest first, with their application answers.',
    input: { query: z.string().max(100).optional(), limit }, run: (a, c) => reads.listLeads(c.admin, a) },
  { name: 'get_lead', kind: 'read', title: 'Get a lead', description: 'One lead with application answers, notes and history. Errors if the client is not a lead (use get_client).',
    input: { lead_id: id('lead (client)') }, run: (a, c) => reads.getClient(c.admin, a.lead_id as string, { leadOnly: true }) },
  { name: 'list_jobs', kind: 'read', title: 'List jobs', description: 'Jobs, newest first, optionally for one client, a status, or a name search.',
    input: { client_id: id('client').optional(), status: z.enum(JOB_STATUSES).optional(), query: z.string().max(100).optional(), limit }, run: (a, c) => reads.listJobs(c.admin, a) },
  { name: 'get_job', kind: 'read', title: 'Get a job', description: 'One job with tasks, deliverables, proposals (ids and status, for proposal_sends_to_client) and events.',
    input: { job_id: id('job') }, run: (a, c) => reads.getJob(c.admin, a.job_id as string) },
  { name: 'list_events', kind: 'read', title: 'List calendar events', description: 'Calendar events between two dates (default: today to 30 days ahead), optionally by type, client or job.',
    input: { from_date: day.optional(), to_date: day.optional(), event_type: z.string().optional(), client_id: id('client').optional(), job_id: id('job').optional(), limit }, run: (a, c) => reads.listEvents(c.admin, a) },
  { name: 'get_event', kind: 'read', title: 'Get an event', description: 'One calendar event.',
    input: { event_id: id('event') }, run: (a, c) => reads.getEvent(c.admin, a.event_id as string) },

  // ── Write ──────────────────────────────────────────────────────────────────
  { name: 'create_event', kind: 'write', title: 'Create an event', description: 'Add a shoot, meeting, deadline or personal event to the CRM calendar. It is pushed to the connected Google calendar immediately and the result says whether that worked. Does not invite or email anyone. Never invent notes or locations.',
    input: { title: z.string().min(1).max(200), date: day, event_type: z.enum(EVENT_TYPES).optional().describe('Default personal.'), start_time: time.optional(), end_time: time.optional(), notes: z.string().max(5000).optional(), job_id: id('job').optional().describe('Links the event to a job; the client follows the job.'), client_id: id('client').optional() },
    run: async (a, c) => {
      const r = await createEvent(c.admin, { title: a.title as string, date: a.date as string, eventType: a.event_type as string, startTime: a.start_time as string, endTime: a.end_time as string, notes: a.notes as string, jobId: a.job_id as string, clientId: a.client_id as string })
      return r.error ? r : { ...r, ...calendarNote(await syncCalendarNow(c.admin)) }
    } },
  { name: 'update_event', kind: 'write', title: 'Update an event', description: 'Change an event\'s title, date, times, notes or links. Only the fields you pass change; pass null to clear times, notes or links. Events mirrored from Google cannot be edited here.',
    input: { event_id: id('event'), title: z.string().min(1).max(200).optional(), date: day.optional(), event_type: z.enum(EVENT_TYPES).optional(), start_time: time.nullable().optional(), end_time: time.nullable().optional(), notes: z.string().max(5000).nullable().optional(), job_id: id('job').nullable().optional(), client_id: id('client').nullable().optional() },
    run: async (a, c) => {
      const r = await updateEvent(c.admin, a.event_id as string, { title: a.title as string, date: a.date as string, eventType: a.event_type as string, startTime: a.start_time as string | null, endTime: a.end_time as string | null, notes: a.notes as string | null, jobId: a.job_id as string | null, clientId: a.client_id as string | null })
      return r.error ? r : { ...r, ...calendarNote(await syncCalendarNow(c.admin)) }
    } },
  { name: 'delete_event', kind: 'write', title: 'Delete an event', description: 'Delete a calendar event (it is removed from Google too). For a shoot that comes from a job, change the job instead. Events mirrored from Google cannot be deleted here.',
    input: { event_id: id('event') },
    run: async (a, c) => {
      const r = await deleteEvent(c.admin, a.event_id as string)
      return r.error ? r : { ...r, ...calendarNote(await syncCalendarNow(c.admin)) }
    } },
  { name: 'create_job', kind: 'write', title: 'Create a job', description: 'Create a job for an existing client. Adds the job type\'s template tasks and deliverables, logs activity, and puts the shoot on the calendar when shoot_date is set. Refuses a duplicate name for the client unless confirm_duplicate is true.',
    input: { client_id: id('client'), name: z.string().min(1).max(200), job_type: z.string().max(50).optional(), shoot_date: day.optional(), shoot_location: z.string().max(300).optional(), quote_value: z.number().min(0).optional(), expected_amount: z.number().min(0).optional(), expected_payment_date: day.optional(), notes: z.string().max(5000).optional(), confirm_duplicate: z.boolean().optional() },
    run: async (a, c) => {
      const r = await createJob(c.admin, { name: a.name as string, clientId: a.client_id as string, jobType: a.job_type as string, shootDate: a.shoot_date as string, shootLocation: a.shoot_location as string, quoteValue: a.quote_value as number, expectedAmount: a.expected_amount as number, expectedPaymentDate: a.expected_payment_date as string, notes: a.notes as string, confirmDuplicate: a.confirm_duplicate as boolean }, c.later)
      if (r.error !== undefined) return { error: r.error }
      if (r.duplicate) return { error: `Client already has a job called "${r.duplicate.name}" (${r.duplicate.status}). Ask whether that is the one meant, or retry with confirm_duplicate true.`, duplicate_job_id: r.duplicate.id }
      return { job: r.job, ...(a.shoot_date ? calendarNote(await syncCalendarNow(c.admin)) : {}) }
    } },
  { name: 'update_job', kind: 'write', title: 'Update a job', description: 'Change a job. Only the fields you pass change; pass null to clear dates, amounts or notes. A status change is logged and notifies, and delivered stamps the delivery date. Moving shoot_date moves the calendar event.',
    input: { job_id: id('job'), name: z.string().min(1).max(200).optional(), status: z.enum(JOB_STATUSES).optional(), shoot_date: day.nullable().optional(), shoot_location: z.string().max(300).nullable().optional(), quote_value: z.number().min(0).nullable().optional(), expected_amount: z.number().min(0).nullable().optional(), expected_payment_date: day.nullable().optional(), estimated_hours: z.number().min(0).nullable().optional(), notes: z.string().max(5000).nullable().optional() },
    run: async (a, c) => {
      const r = await updateJob(c.admin, a.job_id as string, { name: a.name as string, status: a.status as string, shootDate: a.shoot_date as string | null, shootLocation: a.shoot_location as string | null, quoteValue: a.quote_value as number | null, expectedAmount: a.expected_amount as number | null, expectedPaymentDate: a.expected_payment_date as string | null, estimatedHours: a.estimated_hours as number | null, notes: a.notes as string | null })
      if (r.error) return r
      const touchesCalendar = ['shoot_date', 'name', 'shoot_location'].some((k) => a[k] !== undefined)
      return { ...r, ...(touchesCalendar ? calendarNote(await syncCalendarNow(c.admin)) : {}) }
    } },
  { name: 'update_client', kind: 'write', title: 'Update a client', description: 'Change a client record. Only the fields you pass change; pass null to clear. Does not email the client or touch their portal login.',
    input: { client_id: id('client'), name: z.string().min(1).max(200).optional(), contact_person: z.string().max(200).nullable().optional(), email: z.string().email().nullable().optional(), phone: z.string().max(50).nullable().optional(), location: z.string().max(300).nullable().optional(), lead_source: z.string().max(100).nullable().optional(), status: z.enum(CLIENT_STATUSES).optional(), pipeline_stage: z.enum(PIPELINE_STAGES).optional(), client_category: z.enum(CLIENT_CATEGORIES).nullable().optional(), industry: z.string().max(100).nullable().optional(), notes: z.string().max(10000).nullable().optional(), tags: z.array(z.string().max(50)).max(30).nullable().optional(), monthly_retainer: z.number().min(0).nullable().optional(), shoots_per_month: z.number().int().min(0).nullable().optional(), videos_per_month: z.number().int().min(0).nullable().optional() },
    run: (a, c) => updateClient(c.admin, a.client_id as string, { name: a.name as string, contactPerson: a.contact_person as string | null, email: a.email as string | null, phone: a.phone as string | null, location: a.location as string | null, leadSource: a.lead_source as string | null, status: a.status as string, pipelineStage: a.pipeline_stage as string, clientCategory: a.client_category as string | null, industry: a.industry as string | null, notes: a.notes as string | null, tags: a.tags as string[] | null, monthlyRetainer: a.monthly_retainer as number | null, shootsPerMonth: a.shoots_per_month as number | null, videosPerMonth: a.videos_per_month as number | null }) },
  { name: 'add_lead', kind: 'write', title: 'Add a lead', description: 'Add a new lead (a client with status lead, at the enquiry stage). If the email (or, with no email, the exact name) is already in the CRM nothing is changed and the existing record is returned. Sends no email and creates no portal login.',
    input: { name: z.string().min(1).max(200).describe('Business name, or the person if no business.'), contact_person: z.string().max(200).optional(), email: z.string().email().optional(), phone: z.string().max(50).optional(), location: z.string().max(300).optional(), lead_source: z.string().max(100).optional().describe('Default "Claude".'), client_category: z.enum(CLIENT_CATEGORIES).optional(), industry: z.string().max(100).optional(), notes: z.string().max(10000).optional() },
    run: (a, c) => addLead(c.admin, { name: a.name as string, contactPerson: a.contact_person as string, email: a.email as string, phone: a.phone as string, location: a.location as string, leadSource: a.lead_source as string, clientCategory: a.client_category as string, industry: a.industry as string, notes: a.notes as string }) },

  // ── Video uploads ───────────────────────────────────────────────────────────
  { name: 'create_delivery_upload', kind: 'write', title: 'Start a video upload', description: 'Step 1 of 2 for putting a video on a job\'s deliverable. Returns a private link, valid for one hour, that accepts this one file and nothing else, plus its storage_path. Upload with an HTTP PUT straight to upload_url, sending every header in upload_headers, e.g. curl --fail -T "video.mp4" -H "Content-Type: video/mp4" -H "x-amz-meta-expected-size: 123" "<upload_url>" (curl sets Content-Length itself). Then call finish_delivery_upload. Nothing shows in the CRM until then. Never contacts the client. Treat upload_url as a secret.',
    input: { deliverable_id: id('deliverable'), file_name: z.string().min(1).max(200).describe('With its extension, e.g. "Brand Story v2.mp4".'), size: z.number().int().min(1).max(MAX_UPLOAD_BYTES).describe('Exact file size in bytes.'), mime_type: z.string().max(100).describe('e.g. video/mp4 or video/quicktime.') },
    secretFields: ['upload_url'],
    run: (a, c) => createDeliveryUpload(c.admin, { deliverableId: a.deliverable_id as string, fileName: a.file_name as string, size: a.size as number, mimeType: a.mime_type as string }) },
  { name: 'finish_delivery_upload', kind: 'write', title: 'Finish a video upload as a draft', description: 'Step 2 of 2, after the PUT succeeds. Checks the file is in storage at the right size, makes its thumbnail, and saves it on the deliverable as a DRAFT (Not Sent): the client cannot see it and is not told. Returns review_url for the owner to watch it. Safe to repeat: the same storage_path never makes a second file. delivery_sends_to_client then sends it.',
    input: { deliverable_id: id('deliverable'), storage_path: z.string().min(1).max(500).describe('From create_delivery_upload.'), original_name: z.string().min(1).max(200).describe('The file name the client will see.'), version_label: z.enum(VERSION_LABELS), note: z.string().max(2000).optional().describe('Shown to the client with the video once it is sent. Only what the owner asked to say.') },
    run: (a, c) => finishDeliveryUpload(c.admin, { deliverableId: a.deliverable_id as string, storagePath: a.storage_path as string, originalName: a.original_name as string, versionLabel: a.version_label as string, note: a.note as string | undefined }) },

  // ── Sends to a client ──────────────────────────────────────────────────────
  { name: 'delivery_sends_to_client', kind: 'client', title: 'Send video (sends to client)', description: 'SENDS TO CLIENT: puts an uploaded video in the client\'s portal and EMAILS them that it is ready to review. Only call when the owner has asked for the video to go to the client, in this request or as a standing instruction. Takes the file_id from finish_delivery_upload. Safe to repeat: a video already sent is not emailed again.',
    input: { file_id: id('delivery file') }, run: (a, c) => sendDelivery(c.admin, a.file_id as string) },
  { name: 'portal_invite_sends_to_client', kind: 'client', title: 'Portal invite (sends to client)', description: 'SENDS TO CLIENT: creates the client\'s portal login if needed and EMAILS them a link to set a password, to the address on their record. Only call when the owner has explicitly asked to invite this client.',
    input: { client_id: id('client') }, run: async (a, c) => { const r = await sendPortalLogin(c.admin, a.client_id as string, 'setup'); return r.ok ? { sent: true, to: r.email } : { error: r.error } } },
  { name: 'portal_password_reset_sends_to_client', kind: 'client', title: 'Portal password reset (sends to client)', description: 'SENDS TO CLIENT: EMAILS the client a password reset link for their existing portal login. Only call when the owner has explicitly asked for it.',
    input: { client_id: id('client') }, run: async (a, c) => { const r = await sendPortalLogin(c.admin, a.client_id as string, 'reset'); return r.ok ? { sent: true, to: r.email } : { error: r.error } } },
  { name: 'proposal_sends_to_client', kind: 'client', title: 'Send proposal (sends to client)', description: 'SENDS TO CLIENT: marks a DRAFT proposal as sent and EMAILS the client a link they can open and accept. Cannot be unsent. Only call when the owner has explicitly asked to send this proposal. Get proposal ids from get_job.',
    input: { proposal_id: id('proposal') }, run: async (a, c) => { const r = await sendProposalToClient(c.admin, a.proposal_id as string); return r.error ? { error: r.error } : r } },
  { name: 'document_sends_to_client', kind: 'client', title: 'Send document (sends to client)', description: 'SENDS TO CLIENT: EMAILS the client a document (e.g. a contract to sign) and makes it visible in their portal. Only call when the owner has explicitly asked to send this document. Get document ids from get_client.',
    input: { document_id: id('document') }, run: async (a, c) => { const r = await sendDocumentToClient(c.admin, a.document_id as string); return r.ok ? { sent: true, to: r.email } : { error: r.error } } },
]

export type Registration = {
  name: string
  kind: ToolKind
  title: string
  description: string
  inputSchema: z.ZodRawShape | z.ZodType
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>
  secretFields?: string[]
}

function withoutSecrets(out: unknown, fields: string[] | undefined) {
  if (!fields?.length || !out || typeof out !== 'object') return out
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, fields.includes(k) ? '[not logged]' : v]))
}

/** Register one tool with the audit-log wrapper every tool goes through. */
export function registerLogged(server: McpServer, ctx: ToolContext, d: Registration) {
  server.registerTool(d.name, {
    title: d.title,
    description: d.description,
    inputSchema: d.inputSchema as never,
    annotations: d.annotations,
  }, (async (args: Record<string, unknown>) => {
    const t0 = Date.now()
    let logId: string | null = null
    try {
      logId = (await startCall(ctx.admin, { tool: d.name, kind: d.kind, userId: ctx.userId, clientId: ctx.clientId, input: args })).id
    } catch (e) {
      return { isError: true, content: [{ type: 'text' as const, text: e instanceof Error ? e.message : 'Audit log unavailable.' }] }
    }
    let out: unknown
    try {
      out = await d.run(args, ctx)
    } catch (e) {
      out = { error: e instanceof Error ? e.message : 'The tool failed.' }
    }
    const failed = !!out && typeof out === 'object' && 'error' in out && !!(out as { error?: unknown }).error
    await finishCall(ctx.admin, logId, { ok: !failed, result: withoutSecrets(out, d.secretFields), ms: Date.now() - t0 })
    return { isError: failed, content: [{ type: 'text' as const, text: JSON.stringify(out) }] }
  }) as never)
}

export function registerTools(server: McpServer, ctx: ToolContext) {
  for (const d of DEFS) {
    registerLogged(server, ctx, {
      name: d.name, kind: d.kind, title: d.title, description: d.description, inputSchema: d.input,
      annotations: { readOnlyHint: d.kind === 'read', destructiveHint: d.name === 'delete_event', idempotentHint: d.kind === 'read', openWorldHint: d.kind === 'client' },
      run: (args, c) => d.run(args as never, c),
      secretFields: d.secretFields,
    })
  }
  registerAssistantTools(server, ctx)
}

