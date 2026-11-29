// The application form on tuimedia.nz, landing in the CRM.
//
// The rebrand replaced "book a call" with an application: what they sell, what
// a customer is worth, what they'll spend, who signs it off, whether they could
// handle the work. That is precisely the information that decides whether a
// lead is worth a call — and until now all of it went to hello@tuimedia.nz as
// an email and nowhere else, so qualifying a lead meant going back through the
// inbox and the CRM had a client record with a name and nothing behind it.
//
// Since the site added monthly content, the form only asks customer value and
// ad spend when the enquiry includes an ad project, so either can be missing.
//
// The site still sends the email (see wireframe/api/enquiry.js in the rebrand
// repo). This endpoint is additive, and deliberately so: if the CRM is down or
// this route changes shape, the enquiry must still reach a human. The site
// treats a failure here as non-fatal and the visitor never sees it.

import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { timingSafeEqual } from 'node:crypto'
import { CUSTOMER_VALUE_OPTIONS, AD_SPEND_OPTIONS, approxFor } from '@/lib/application-fields'
import { parseEnquiryDate, checkDate, draftWeddingReply, longDate } from '@/lib/wedding-enquiry'
import type { SupabaseClient } from '@supabase/supabase-js'

export const runtime = 'nodejs'

type Payload = {
  /** 'wedding' or 'commercial' from arloradford.nz. Absent from tuimedia.nz. */
  kind?: string
  date?: string
  place?: string
  package?: string
  timing?: string
  name?: string
  business?: string
  email?: string
  interest?: string
  sell?: string
  value?: string
  spend?: string
  when?: string
  decision?: string
  capacity?: string
  notes?: string
}

/**
 * The form asks for money in words, not in a number field: "about 1.5k",
 * "$4,500", "5000 a month", "not sure yet". Storing that as text would make it
 * unsortable and unfilterable, and rejecting it would lose the lead — so pull a
 * number out where there is one and keep the raw answer in the notes either way.
 *
 * "1.5k" → 1500. "$4,500" → 4500. "not sure" → null.
 */
function parseMoney(raw: string | undefined): number | null {
  if (!raw) return null
  const match = String(raw).replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*([km])?/i)
  if (!match) return null
  const n = parseFloat(match[1])
  if (!Number.isFinite(n)) return null
  const suffix = match[2]?.toLowerCase()
  if (suffix === 'k') return n * 1_000
  if (suffix === 'm') return n * 1_000_000
  return n
}

// Constant-time, and length-safe: timingSafeEqual throws on a length mismatch
// rather than returning false, which would turn a wrong-length secret into a
// 500 and a confusing debugging session.
function secretMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export async function POST(req: Request) {
  const expected = process.env.ENQUIRY_SECRET
  if (!expected) {
    console.error('ENQUIRY_SECRET is not set — refusing to accept enquiries')
    return NextResponse.json({ ok: false, error: 'Not configured' }, { status: 500 })
  }

  // This route writes to the clients table with the service-role key, so it is
  // effectively an unauthenticated write endpoint on the public internet. The
  // shared secret is the only thing standing between the form and someone
  // filling the CRM with junk.
  const provided = req.headers.get('x-enquiry-secret') || ''
  if (!secretMatches(provided, expected)) {
    return NextResponse.json({ ok: false, error: 'Unauthorised' }, { status: 401 })
  }

  let body: Payload
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON' }, { status: 400 })
  }

  // arloradford.nz sends its own two forms here, told apart by `kind`.
  if (body.kind === 'wedding' || body.kind === 'commercial') {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY
    if (!url || !key) return NextResponse.json({ ok: false, error: 'Not configured' }, { status: 500 })
    return fileArloRadfordEnquiry(createClient(url, key), body)
  }

  const business = String(body.business || '').trim()
  const email = String(body.email || '').trim().toLowerCase()
  if (!business || !email) {
    return NextResponse.json({ ok: false, error: 'business and email are required' }, { status: 400 })
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    console.error('Supabase service credentials missing')
    return NextResponse.json({ ok: false, error: 'Not configured' }, { status: 500 })
  }
  const supabase = createClient(url, key)

  // The free-text answers are kept verbatim as well as parsed. parseMoney turns
  // "about 1.5k" into 1500 for sorting and filtering, but "about" is the part
  // that tells you how firm the number is, and that only survives here.
  const applicationNote = [
    '── Application from tuimedia.nz ──',
    body.name && `Name: ${body.name}`,
    body.interest && `After: ${body.interest}`,
    body.sell && `Sells: ${body.sell}`,
    body.value && `Customer worth: ${body.value}`,
    body.spend && `Monthly ad spend: ${body.spend}`,
    body.when && `Wants to start: ${body.when}`,
    body.decision && `Signs it off: ${body.decision}`,
    body.capacity && `Capacity for more work: ${body.capacity}`,
    body.notes && `Notes: ${body.notes}`,
  ].filter(Boolean).join('\n')

  const fields = {
    name: business,
    contact_person: body.name?.trim() || null,
    email,
    lead_source: 'Website Application',
    first_contact: new Date().toISOString(),
    pipeline_stage: 'enquiry',
    status: 'lead',
    // The site offers monthly content and event videos. Monthly is social
    // media (stored as 'retainer'); an event is events; anything else one-off.
    client_category: body.interest === 'Monthly content' ? 'retainer' : /event/i.test(body.interest ?? '') ? 'events' : 'one_off',
    brand: 'tui_media',
    sells: body.sell?.trim() || null,
    interest: body.interest?.trim() || null,
    customer_value_band: body.value?.trim() || null,
    ad_spend_band: body.spend?.trim() || null,
    // The site sends bands. A known band becomes its midpoint; anything else
    // (an older form, a hand-typed figure) falls back to pulling a number out.
    customer_value: approxFor(CUSTOMER_VALUE_OPTIONS, body.value?.trim()) ?? parseMoney(body.value),
    ad_spend_budget: approxFor(AD_SPEND_OPTIONS, body.spend?.trim()) ?? parseMoney(body.spend),
    decision_maker: body.decision?.trim() || null,
    capacity: body.capacity?.trim() || null,
    timeline: body.when?.trim() || null,
  }

  // Someone applying twice, or an existing client applying for a second
  // project, must not become a second row — the pipeline would then show two of
  // them and the history would be split across both. Update the existing record
  // instead, and append rather than overwrite the notes so the first
  // application's answers survive the second one.
  //
  // Matched without regard to case: emails Arlo typed in by hand keep their
  // capitals, and an exact match missed them and made a duplicate client.
  // limit(1), not maybeSingle(), which errors (and so also made a duplicate)
  // when two rows already share the address.
  const { data: matches } = await supabase
    .from('clients')
    .select('id, notes, status, pipeline_stage, name, contact_person, first_contact, lead_source, brand, client_category')
    .ilike('email', email.replace(/[\\%_]/g, (c) => '\\' + c))
    .order('created_at', { ascending: true })
    .limit(1)
  const existing = matches?.[0] ?? null

  let clientId: string | null = null

  if (existing) {
    // Only what this application actually answered. A monthly-content
    // application has no customer value or ad spend (the site only asks those
    // about ad projects), and writing its nulls over a past ad application
    // would erase answers the client gave the first time.
    //
    // Who they are is Arlo's record, not the form's: the name he tidied, the
    // brand and kind of work he set, and above all when they FIRST got in
    // touch, which a repeat enquiry used to reset to today. Those only fill a
    // gap. The application answers themselves are updated.
    const KEEP_IF_SET = ['name', 'contact_person', 'first_contact', 'lead_source', 'brand', 'client_category'] as const
    const answered = Object.fromEntries(
      Object.entries(fields).filter(([k, v]) =>
        v !== null && !(KEEP_IF_SET as readonly string[]).includes(k) || (KEEP_IF_SET as readonly string[]).includes(k) && !existing[k as (typeof KEEP_IF_SET)[number]]),
    )
    const { error } = await supabase
      .from('clients')
      .update({
        ...answered,
        // Never demote a client who is already won or active back to a lead
        // just because they applied again for a second project.
        status: existing.status === 'lead' ? 'lead' : existing.status,
        pipeline_stage: existing.pipeline_stage === 'won' ? 'won' : 'enquiry',
        notes: [existing.notes, applicationNote].filter(Boolean).join('\n\n'),
      })
      .eq('id', existing.id)
    if (error) {
      console.error('Enquiry update failed', error)
      return NextResponse.json({ ok: false, error: 'Write failed' }, { status: 500 })
    }
    clientId = existing.id
  } else {
    const { data, error } = await supabase
      .from('clients')
      .insert({ ...fields, notes: applicationNote })
      .select('id')
      .single()
    if (error || !data) {
      console.error('Enquiry insert failed', error)
      return NextResponse.json({ ok: false, error: 'Write failed' }, { status: 500 })
    }
    clientId = data.id
  }

  // Best-effort: the enquiry is already saved, and failing the request now
  // would tell the site the write didn't happen when it did.
  const spend = fields.ad_spend_budget
  await Promise.allSettled([
    supabase.from('notifications').insert({
      title: existing ? 'Repeat application' : 'New application',
      message: `${business}${spend ? ` — ${spend.toLocaleString('en-NZ', { style: 'currency', currency: 'NZD', maximumFractionDigits: 0 })}/mo ad spend` : ''}`,
      type: 'enquiry',
      client_id: clientId,
      link_url: `/dashboard/clients/${clientId}`,
    }),
    supabase.from('activities').insert({
      action: 'enquiry_received',
      details: `Application received from ${business}`,
      client_id: clientId,
    }),
  ])

  return NextResponse.json({ ok: true, clientId })
}

// ── arloradford.nz ──────────────────────────────────────────────────────────
//
// Weddings (and commercial enquiries) sold under Arlo's own name, so the
// client's brand is arlo_radford: their portal, emails and documents say Arlo
// Radford (lib/brand.ts). They are still invoiced by Tui Media. A wedding gets a
// date check and a drafted reply (lib/wedding-enquiry.ts); Today shows it as
// a row with a Reply link. A commercial enquiry is filed as a lead and nothing
// more, since its answer depends on the project.
async function fileArloRadfordEnquiry(supabase: SupabaseClient, body: Payload) {
  const names = String(body.name || '').trim()
  const email = String(body.email || '').trim().toLowerCase()
  if (!names || !email) {
    return NextResponse.json({ ok: false, error: 'name and email are required' }, { status: 400 })
  }
  const wedding = body.kind === 'wedding'
  const place = body.place?.trim() || null
  const pkg = body.package?.trim() || null
  const rawDate = body.date?.trim() || ''
  const isoDate = wedding ? parseEnquiryDate(rawDate) : null

  let reply: string | null = null
  let dateNote: string | null = null
  if (wedding) {
    const check = await checkDate(supabase, isoDate)
    dateNote = check.state === 'free' ? 'Date is free'
      : check.state === 'booked' ? `Already booked that day: ${check.what}`
      : check.state === 'busy' ? `Something else on that day: ${check.what}`
      : 'No single date given'
    reply = (await draftWeddingReply(supabase, { names, rawDate, isoDate, place, pkg, check })).body
  }

  const note = [
    `── ${wedding ? 'Wedding' : 'Commercial'} enquiry from arloradford.nz ──`,
    `Names: ${names}`,
    body.business && `Business: ${body.business}`,
    rawDate && `Date: ${rawDate}${isoDate ? ` (${longDate(isoDate)})` : ''}`,
    dateNote && `Calendar: ${dateNote}`,
    place && `Where: ${place}`,
    pkg && `After: ${pkg}`,
    body.timing && `When: ${body.timing}`,
    body.notes && `Notes: ${body.notes}`,
  ].filter(Boolean).join('\n')

  const fields = {
    name: wedding ? names : String(body.business || '').trim() || names,
    contact_person: names,
    email,
    lead_source: 'arloradford.nz',
    first_contact: new Date().toISOString(),
    pipeline_stage: 'enquiry',
    status: 'lead',
    client_category: wedding ? 'wedding' : 'one_off',
    brand: 'arlo_radford',
    interest: pkg,
    timeline: rawDate || body.timing?.trim() || null,
    event_date: isoDate,
    enquiry_reply: reply,
  }

  const { data: existing } = await supabase
    .from('clients').select('id, notes, status, pipeline_stage').eq('email', email).maybeSingle()

  let clientId: string
  if (existing) {
    const answered = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== null))
    const { error } = await supabase.from('clients').update({
      ...answered,
      status: existing.status === 'lead' ? 'lead' : existing.status,
      pipeline_stage: existing.pipeline_stage === 'won' ? 'won' : 'enquiry',
      notes: [existing.notes, note].filter(Boolean).join('\n\n'),
    }).eq('id', existing.id)
    if (error) {
      console.error('arloradford enquiry update failed', error)
      return NextResponse.json({ ok: false, error: 'Write failed' }, { status: 500 })
    }
    clientId = existing.id
  } else {
    const { data, error } = await supabase.from('clients').insert({ ...fields, notes: note }).select('id').single()
    if (error || !data) {
      console.error('arloradford enquiry insert failed', error)
      return NextResponse.json({ ok: false, error: 'Write failed' }, { status: 500 })
    }
    clientId = data.id
  }

  // A wedding gets its job straight away, as an enquiry, so the proposal and
  // contract flows have something to hang off. No shoot_date: that is for
  // booked work and would put it on the calendar.
  const jobName = `${names} Wedding`
  const { data: sameJob } = wedding
    ? await supabase.from('jobs').select('id').eq('client_id', clientId).eq('name', jobName).maybeSingle()
    : { data: null }
  await Promise.allSettled([
    wedding && !sameJob
      ? supabase.from('jobs').insert({
          name: jobName,
          client_id: clientId,
          job_type: 'wedding',
          status: 'enquiry',
          notes: note,
        })
      : Promise.resolve(null),
    supabase.from('notifications').insert({
      title: wedding ? 'New wedding enquiry' : 'New commercial enquiry',
      message: wedding ? `${names}${isoDate ? `, ${longDate(isoDate)}` : ''}${dateNote ? ` (${dateNote.toLowerCase()})` : ''}` : fields.name,
      type: 'enquiry',
      client_id: clientId,
      link_url: `/dashboard/clients/${clientId}`,
    }),
    supabase.from('activities').insert({
      action: 'enquiry_received',
      details: `${wedding ? 'Wedding' : 'Commercial'} enquiry from arloradford.nz: ${names}`,
      client_id: clientId,
    }),
  ])

  return NextResponse.json({ ok: true, clientId })
}
