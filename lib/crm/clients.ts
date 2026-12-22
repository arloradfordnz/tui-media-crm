import type { SupabaseClient } from '@supabase/supabase-js'
import { CUSTOMER_VALUE_OPTIONS, AD_SPEND_OPTIONS, approxFor } from '@/lib/application-fields'
import { normalizeBrand } from '@/lib/brand'

// Clients: the one implementation behind the client form and quick menus
// (app/actions/clients.ts) and the MCP tools (lib/mcp/tools.ts). Deleting a
// client is not here and no MCP tool reaches it.

type Db = SupabaseClient

export const CLIENT_STATUSES = ['active', 'lead', 'past', 'archived'] as const
export const PIPELINE_STAGES = ['enquiry', 'discovery', 'proposal', 'negotiation', 'won'] as const
// 'video_ads' is the post-rebrand offer; the rest stay for the retainer clients
// still on the books.
export const CLIENT_CATEGORIES = ['video_ads', 'retainer', 'marketing', 'one_off', 'events', 'wedding'] as const

/** What the client list and record read; never the portal token or anything that opens a link. */
export const CLIENT_SUMMARY_COLUMNS = 'id, name, contact_person, email, phone, location, status, pipeline_stage, client_category, lead_source, first_contact, tags, industry, brand, monthly_retainer, shoots_per_month, videos_per_month, created_at'

export type NewClientInput = {
  name: string
  contactPerson?: string | null
  email?: string | null
  phone?: string | null
  location?: string | null
  leadSource?: string | null
  /** ISO date or YYYY-MM-DD. */
  firstContact?: string | null
  pipelineStage?: string | null
  status?: string | null
  clientCategory?: string | null
  industry?: string | null
  brand?: string | null
  /** The application answers the site's form asks for. */
  sells?: string | null
  interest?: string | null
  timeline?: string | null
  notes?: string | null
  /** Stored as a JSON array in a text column. */
  tags?: string[] | null
  monthlyRetainer?: number | null
  shootsPerMonth?: number | null
  videosPerMonth?: number | null
}

export async function insertClient(db: Db, input: NewClientInput): Promise<{ error: string; id?: undefined } | { id: string; error?: undefined }> {
  if (!input.name?.trim()) return { error: 'Client / business name is required.' }
  if (input.firstContact && Number.isNaN(new Date(input.firstContact).getTime())) return { error: `"${input.firstContact}" is not a date. Use YYYY-MM-DD.` }

  const { data, error } = await db.from('clients').insert({
    name: input.name.trim(),
    contact_person: input.contactPerson || null,
    email: input.email || null,
    phone: input.phone || null,
    location: input.location || null,
    lead_source: input.leadSource || null,
    first_contact: input.firstContact ? new Date(input.firstContact).toISOString() : null,
    pipeline_stage: input.pipelineStage || 'enquiry',
    status: input.status || 'lead',
    client_category: input.clientCategory || null,
    industry: input.industry || null,
    brand: normalizeBrand(input.brand ?? ''),
    sells: input.sells || null,
    interest: input.interest || null,
    timeline: input.timeline || null,
    notes: input.notes || null,
    tags: input.tags ? JSON.stringify(input.tags) : null,
    monthly_retainer: input.monthlyRetainer ?? null,
    shoots_per_month: input.shootsPerMonth ?? null,
    videos_per_month: input.videosPerMonth ?? null,
  }).select('id').single()

  if (error || !data) return { error: error?.message ?? 'Could not create the client.' }
  return { id: data.id as string }
}

export type ClientPatch = {
  name?: string
  contactPerson?: string | null
  legalName?: string | null
  email?: string | null
  phone?: string | null
  location?: string | null
  leadSource?: string | null
  firstContact?: string | null
  pipelineStage?: string
  status?: string
  clientCategory?: string | null
  industry?: string | null
  brand?: string | null
  /** The application answers. */
  sells?: string | null
  interest?: string | null
  customerValueBand?: string | null
  adSpendBand?: string | null
  decisionMaker?: string | null
  capacity?: string | null
  timeline?: string | null
  notes?: string | null
  tags?: string[] | null
  monthlyRetainer?: number | null
  shootsPerMonth?: number | null
  videosPerMonth?: number | null
  videosOpenEnded?: boolean
  isVolunteer?: boolean
  /** 'YYYY-MM', stored as the 1st of that month; null clears. */
  retainerPausedFrom?: string | null
}

/**
 * Change a client. A key left out is left alone; null clears. The dashboard
 * form sends every field, so for it this is a full save; Claude sends only
 * what changed.
 */
export async function updateClient(db: Db, clientId: string, patch: ClientPatch): Promise<{ error?: string; client?: { id: string; name: string } }> {
  const u: Record<string, unknown> = {}
  const text = (key: string, v: string | null | undefined) => { if (v !== undefined) u[key] = v || null }

  if (patch.name !== undefined) {
    if (!patch.name.trim()) return { error: 'Client / business name is required.' }
    u.name = patch.name.trim()
  }
  text('contact_person', patch.contactPerson)
  text('legal_name', patch.legalName)
  text('email', patch.email)
  text('phone', patch.phone)
  text('location', patch.location)
  text('lead_source', patch.leadSource)
  if (patch.firstContact !== undefined) {
    if (patch.firstContact && Number.isNaN(new Date(patch.firstContact).getTime())) return { error: `"${patch.firstContact}" is not a date. Use YYYY-MM-DD.` }
    u.first_contact = patch.firstContact ? new Date(patch.firstContact).toISOString() : null
  }
  if (patch.pipelineStage !== undefined) u.pipeline_stage = patch.pipelineStage
  // Not checked against CLIENT_STATUSES / CLIENT_CATEGORIES here: the full
  // client form has always saved whatever the record already held, and
  // rejecting a legacy value would stop an unrelated edit from saving. The
  // quick menus and the MCP tool check their own input.
  if (patch.status !== undefined) u.status = patch.status
  if (patch.clientCategory !== undefined) u.client_category = patch.clientCategory || null
  text('industry', patch.industry)
  if (patch.brand !== undefined) u.brand = normalizeBrand(patch.brand ?? '')
  text('sells', patch.sells)
  text('interest', patch.interest)
  text('decision_maker', patch.decisionMaker)
  text('capacity', patch.capacity)
  text('timeline', patch.timeline)
  text('notes', patch.notes)
  // The bands are stored as text AND as a rough number (the midpoint), because
  // the new-job form and Insights still read the number. Unanswered stays null.
  if (patch.customerValueBand !== undefined) {
    u.customer_value_band = patch.customerValueBand || null
    u.customer_value = approxFor(CUSTOMER_VALUE_OPTIONS, patch.customerValueBand ?? '')
  }
  if (patch.adSpendBand !== undefined) {
    u.ad_spend_band = patch.adSpendBand || null
    u.ad_spend_budget = approxFor(AD_SPEND_OPTIONS, patch.adSpendBand ?? '')
  }
  if (patch.tags !== undefined) u.tags = patch.tags ? JSON.stringify(patch.tags) : null
  if (patch.monthlyRetainer !== undefined) u.monthly_retainer = patch.monthlyRetainer
  if (patch.shootsPerMonth !== undefined) u.shoots_per_month = patch.shootsPerMonth
  if (patch.videosPerMonth !== undefined) u.videos_per_month = patch.videosPerMonth
  if (patch.videosOpenEnded !== undefined) u.videos_open_ended = patch.videosOpenEnded
  if (patch.isVolunteer !== undefined) u.is_volunteer = patch.isVolunteer
  if (patch.retainerPausedFrom !== undefined) {
    if (patch.retainerPausedFrom && !/^\d{4}-\d{2}$/.test(patch.retainerPausedFrom)) return { error: 'retainer_paused_from must be YYYY-MM.' }
    u.retainer_paused_from = patch.retainerPausedFrom ? `${patch.retainerPausedFrom}-01` : null
  }

  if (Object.keys(u).length === 0) return { error: 'Nothing to change.' }

  const { data, error } = await db.from('clients').update(u).eq('id', clientId).select('id, name').maybeSingle()
  if (error) return { error: error.message }
  if (!data) return { error: 'Client not found.' }
  return { client: data as { id: string; name: string } }
}
