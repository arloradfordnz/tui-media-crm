import type { SupabaseClient } from '@supabase/supabase-js'
import { insertClient, type NewClientInput } from '@/lib/crm/clients'

// Leads are clients whose status is 'lead'. Two things add them: the public
// application forms (app/api/enquiry/route.ts) and the MCP add_lead tool. The
// matching rules that stop one person becoming two rows live here, so the two
// cannot disagree about who already exists.

type Db = SupabaseClient

export type ExistingClient = {
  id: string
  notes: string | null
  status: string | null
  pipeline_stage: string | null
  name: string | null
  contact_person: string | null
  phone: string | null
  first_contact: string | null
  lead_source: string | null
  brand: string | null
  client_category: string | null
}

/**
 * The client this email already belongs to, if any.
 *
 * Matched without regard to case: emails Arlo typed in by hand keep their
 * capitals, and an exact match missed them and made a duplicate client.
 * limit(1), not maybeSingle(), which errors (and so also made a duplicate)
 * when two rows already share the address.
 */
export async function findClientByEmail(supabase: Db, email: string): Promise<ExistingClient | null> {
  const { data } = await supabase
    .from('clients')
    .select('id, notes, status, pipeline_stage, name, contact_person, phone, first_contact, lead_source, brand, client_category')
    .ilike('email', email.replace(/[\\%_]/g, (c) => '\\' + c))
    .order('created_at', { ascending: true })
    .limit(1)
  return (data?.[0] as ExistingClient | undefined) ?? null
}

/** A client with exactly this name (any case), for leads that come with no email. */
export async function findClientByExactName(supabase: Db, name: string): Promise<{ id: string; name: string } | null> {
  const clean = name.trim()
  if (!clean) return null
  const { data } = await supabase.from('clients').select('id, name').ilike('name', clean.replace(/[\\%_]/g, (c) => '\\' + c)).limit(1)
  return (data?.[0] as { id: string; name: string } | undefined) ?? null
}

/**
 * What a repeat enquiry may change on an existing client.
 *
 * Only what this enquiry actually answered: writing its nulls over an earlier
 * enquiry would erase answers the client gave the first time. And who they are
 * is Arlo's record, not the form's: the name he tidied, the brand and kind of
 * work he set, and above all when they FIRST got in touch, which a repeat
 * enquiry used to reset to today. Those only fill a gap.
 */
const KEEP_IF_SET = ['name', 'contact_person', 'phone', 'first_contact', 'lead_source', 'brand', 'client_category'] as const

export function repeatEnquiryPatch(fields: Record<string, unknown>, existing: ExistingClient, note: string) {
  const keep = KEEP_IF_SET as readonly string[]
  const answered = Object.fromEntries(
    Object.entries(fields).filter(([k, v]) =>
      keep.includes(k) ? v !== null && !existing[k as (typeof KEEP_IF_SET)[number]] : v !== null),
  )
  return {
    ...answered,
    // Never demote a client who is already won or active back to a lead just
    // because they got in touch again about a second project.
    status: existing.status === 'lead' ? 'lead' : existing.status,
    pipeline_stage: existing.pipeline_stage === 'won' ? 'won' : 'enquiry',
    notes: [existing.notes, note].filter(Boolean).join('\n\n'),
  }
}

export type AddLeadInput = {
  name: string
  contactPerson?: string | null
  email?: string | null
  phone?: string | null
  location?: string | null
  leadSource?: string | null
  clientCategory?: string | null
  industry?: string | null
  notes?: string | null
}

export type AddLeadResult =
  | { error: string }
  | { existing: true; client: { id: string; name: string; status: string | null } }
  | { existing: false; client: { id: string; name: string } }

/**
 * Add a lead the way the New client form does (a client with status 'lead' at
 * the enquiry stage), but refusing to make a second row for someone who is
 * already there: a retried call, or a lead who is already a client, comes back
 * as `existing` and nothing is changed. Updating them is update_client's job.
 *
 * No portal login or email goes out. Sending anything to a client is a
 * separate, named tool.
 */
export async function addLead(db: Db, input: AddLeadInput): Promise<AddLeadResult> {
  const name = input.name?.trim()
  if (!name) return { error: 'A lead needs a name (the business, or the person if there is no business).' }
  const email = input.email?.trim().toLowerCase() || null

  if (email) {
    const byEmail = await findClientByEmail(db, email)
    if (byEmail) return { existing: true, client: { id: byEmail.id, name: byEmail.name ?? name, status: byEmail.status } }
  } else {
    const byName = await findClientByExactName(db, name)
    if (byName) return { existing: true, client: { id: byName.id, name: byName.name, status: null } }
  }

  const fields: NewClientInput = {
    name,
    contactPerson: input.contactPerson,
    email,
    phone: input.phone,
    location: input.location,
    leadSource: input.leadSource || 'Claude',
    firstContact: new Date().toISOString(),
    pipelineStage: 'enquiry',
    status: 'lead',
    clientCategory: input.clientCategory,
    industry: input.industry,
    notes: input.notes,
  }
  const created = await insertClient(db, fields)
  if (created.error !== undefined) return { error: created.error }

  await db.from('activities').insert({
    action: 'lead_added',
    details: `Lead added: ${name}`,
    client_id: created.id,
  })
  return { existing: false, client: { id: created.id, name } }
}
