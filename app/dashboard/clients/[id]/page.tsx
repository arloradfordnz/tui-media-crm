import type { PortalPerson } from '@/app/actions/portal-people'
import { createServerSupabaseClient } from '@/lib/supabase'
import { displayLifetimeValue } from '@/lib/lifetime-value'
import { getContentBacklog, type ClientBacklog } from '@/lib/content-backlog'
import { getAppSetting } from '@/app/actions/settings'
import { notFound } from 'next/navigation'
import ClientRecord from './ClientRecord'
import { createAdminClient } from '@/lib/supabase-admin'

export default async function ClientDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; portal?: string }> }) {
  const { id } = await params
  const { tab, portal } = await searchParams

  const supabase = await createServerSupabaseClient()

  type ClientRow = { id: string; name: string; contact_person: string | null; email: string | null; phone: string | null; marketing_email: string | null; location: string | null; lead_source: string | null; first_contact: string | null; pipeline_stage: string; status: string; client_category: string | null; lifetime_value: number; monthly_retainer: number | null; shoots_per_month: number | null; videos_per_month: number | null; videos_open_ended: boolean | null; is_volunteer: boolean | null; retainer_paused_from: string | null; notes: string | null; tags: string | null; portal_token?: string | null }

  // Queried on its own, and tolerant of the column not being there.
  //
  // portal_invited_at arrives with migration_client_accounts.sql, which is run
  // by hand in the Supabase SQL editor. Folded into the select above, a deploy
  // that landed before that migration would fail the whole clients query and
  // every client record page would read "not found" until the SQL was run.
  // Split out, the worst case is that the setup button says "Send" instead of
  // "Resend" for a few minutes.
  // When the client last signed in to their portal, which is how we know the
  // setup email arrived and was used: setting a password signs them in. Two
  // calls in sequence (link row, then the auth user), but in the same wave as
  // everything else on the page. Null for no account or never signed in.
  const portalSignedInAtPromise = (async () => {
    try {
      const admin = createAdminClient()
      if (!admin) return null
      const { data: link } = await admin.from('client_users').select('user_id').eq('client_id', id).eq('is_primary', true).maybeSingle()
      if (!link?.user_id) return null
      const { data } = await admin.auth.admin.getUserById(link.user_id as string)
      return data?.user?.last_sign_in_at ?? null
    } catch {
      return null
    }
  })()

  // Everyone in the portal besides the main contact (app/actions/portal-people.ts).
  const portalPeoplePromise = (async (): Promise<PortalPerson[]> => {
    try {
      const admin = createAdminClient()
      if (!admin) return []
      const { data: rows } = await admin.from('client_users').select('user_id, name, created_at').eq('client_id', id).eq('is_primary', false).order('created_at')
      const users = await Promise.all((rows ?? []).map((r) => admin.auth.admin.getUserById(r.user_id as string)))
      return (rows ?? []).map((r, i) => ({
        userId: r.user_id as string,
        name: (r.name as string | null) ?? '',
        email: users[i].data?.user?.email ?? '',
        lastSignInAt: users[i].data?.user?.last_sign_in_at ?? null,
      }))
    } catch {
      return []
    }
  })()

  const portalInvitedAtPromise = (async () => {
    try {
      const { data } = await supabase
        .from('clients')
        .select('portal_invited_at')
        .eq('id', id)
        .single()
      return (data?.portal_invited_at as string | null) ?? null
    } catch {
      return null
    }
  })()

  // Same treatment, same reason: the rebrand columns (industry, brand, and the
  // application answers) arrive with migration_video_ads.sql, run by hand in
  // the Supabase SQL editor. Folded into the main select, a deploy that landed
  // before that migration ran would fail the whole clients query and every
  // client record would read "not found". Split out, the worst case is that the
  // application block is empty until the SQL is run.
  const rebrandFieldsPromise = (async () => {
    const empty = {
      industry: null, brand: null, sells: null, customer_value: null,
      ad_spend_budget: null, decision_maker: null, capacity: null, timeline: null,
      interest: null, customer_value_band: null, ad_spend_band: null,
    }
    try {
      const { data, error } = await supabase
        .from('clients')
        .select('industry, brand, sells, customer_value, ad_spend_budget, decision_maker, capacity, timeline, interest, customer_value_band, ad_spend_band')
        .eq('id', id)
        .single()
      if (error || !data) return empty
      return data
    } catch {
      return empty
    }
  })()

  // Everything this page needs, in ONE round of round trips.
  //
  // The two tolerant lookups above are started, not awaited — they used to be
  // two `await`s in a row ahead of this block, which meant the page made three
  // sequential trips for three different column sets of THE SAME clients row
  // before it asked for anything else. They stay separate queries (each has to
  // be able to fail on its own when its migration has not run; see the
  // comments above), but separate is not the same as sequential.
  // The backlog is only shown for retainer clients, but which kind this is
  // isn't known until the client row lands. Starting it now costs nothing
  // (it joins the same wave) and saves retainer pages a whole second round.
  const backlogPromise = getContentBacklog(supabase, new Date()).catch(() => null)

  const [
    clientResult,
    { data: jobs },
    { data: activities },
    { data: documents },
    invoiceDayRaw,
    portalInvitedAt,
    rebrandFields,
    portalSignedInAt,
    portalPeople,
  ] = await Promise.all([
    supabase
      .from('clients')
      .select('id, name, contact_person, email, phone, marketing_email, location, lead_source, first_contact, pipeline_stage, status, client_category, lifetime_value, monthly_retainer, shoots_per_month, videos_per_month, videos_open_ended, is_volunteer, retainer_paused_from, notes, tags, portal_token')
      .eq('id', id)
      .single(),
    supabase
      .from('jobs')
      .select('id, name, job_type, status, quote_value, shoot_date')
      .eq('client_id', id)
      .order('created_at', { ascending: false }),
    supabase
      .from('activities')
      .select('id, action, details, created_at, job_id, jobs(name)')
      .eq('client_id', id)
      .order('created_at', { ascending: false })
      .limit(20),
    supabase
      .from('documents')
      .select('id, name, doc_type, updated_at')
      .eq('client_id', id)
      .order('updated_at', { ascending: false }),
    getAppSetting('retainer_invoice_day'),
    portalInvitedAtPromise,
    rebrandFieldsPromise,
    portalSignedInAtPromise,
    portalPeoplePromise,
  ])

  const client = clientResult.data as ClientRow | null
  if (!client) notFound()

  const completedJobs = (jobs ?? []).filter((j) => j.status === 'delivered' || j.status === 'archived').length

  // Normalise keys to camelCase for the client component
  const clientData = {
    id: client.id,
    name: client.name,
    contactPerson: client.contact_person,
    email: client.email,
    phone: client.phone,
    marketingEmail: client.marketing_email,
    location: client.location,
    leadSource: client.lead_source,
    firstContact: client.first_contact,
    pipelineStage: client.pipeline_stage,
    status: client.status,
    clientCategory: client.client_category,
    // Paid Xero revenue, or booked job value if that is higher. See displayLifetimeValue.
    lifetimeValue: displayLifetimeValue(client.lifetime_value, jobs),
    monthlyRetainer: client.monthly_retainer,
    shootsPerMonth: client.shoots_per_month,
    videosPerMonth: client.videos_per_month,
    videosOpenEnded: !!client.videos_open_ended,
    isVolunteer: !!client.is_volunteer,
    retainerPausedFrom: client.retainer_paused_from?.slice(0, 7) ?? null,
    invoiceDay: invoiceDayRaw ? parseInt(invoiceDayRaw, 10) : null,
    industry: (rebrandFields.industry as string | null) ?? null,
    brand: (rebrandFields.brand as string | null) ?? 'tui_media',
    sells: (rebrandFields.sells as string | null) ?? null,
    customerValue: rebrandFields.customer_value !== null && rebrandFields.customer_value !== undefined ? Number(rebrandFields.customer_value) : null,
    adSpendBudget: rebrandFields.ad_spend_budget !== null && rebrandFields.ad_spend_budget !== undefined ? Number(rebrandFields.ad_spend_budget) : null,
    decisionMaker: (rebrandFields.decision_maker as string | null) ?? null,
    capacity: (rebrandFields.capacity as string | null) ?? null,
    timeline: (rebrandFields.timeline as string | null) ?? null,
    interest: (rebrandFields.interest as string | null) ?? null,
    customerValueBand: (rebrandFields.customer_value_band as string | null) ?? null,
    adSpendBand: (rebrandFields.ad_spend_band as string | null) ?? null,
    notes: client.notes,
    tags: client.tags,
    portalToken: client.portal_token ?? null,
    portalInvitedAt,
    portalSignedInAt,
    portalPeople,
    // Set by createClient's redirect, for the toast saying the login went out.
    portalNotice: (portal === 'sent' || portal === 'failed' ? portal : null) as 'sent' | 'failed' | null,
    documents: (documents ?? []).map((d) => ({
      id: d.id,
      name: d.name,
      docType: d.doc_type,
      updatedAt: d.updated_at,
    })),
    jobs: (jobs ?? []).filter((j) => j.status !== 'archived').map((j) => ({
      id: j.id,
      name: j.name,
      jobType: j.job_type,
      status: j.status,
      quoteValue: j.quote_value,
      shootDate: j.shoot_date,
    })),
    activities: (activities ?? []).map((a) => ({
      id: a.id,
      action: a.action,
      details: a.details,
      createdAt: a.created_at,
      job: a.jobs as unknown as { name: string } | null,
    })),
  }

  // The real month-by-month picture for this client, counted from uploads.
  // Only retainer clients have a cadence to measure, so everyone else skips
  // the two extra queries entirely.
  let backlog: ClientBacklog | null = null
  if (clientData.clientCategory === 'retainer') {
    const full = await backlogPromise
    backlog = full?.clients.find((c) => c.clientId === id) ?? null
  }

  return (
    <ClientRecord
      client={clientData}
      completedJobs={completedJobs}
      activeTab={tab || 'details'}
      backlog={backlog}
    />
  )
}
