'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { createServerSupabaseClient } from '@/lib/supabase'
import { createAdminClient } from '@/lib/supabase-admin'
import { sendProposalAcceptedEmail } from '@/lib/email'
import { sendProposalToClient } from '@/lib/send-to-client'
import { emitAssistantEvent } from '@/lib/tui/events'
import { isAdminViewing } from '@/lib/admin-ip'
import { brandIdentity, resolveBrand } from '@/lib/brand'
import { ADMIN_EMAIL } from '@/lib/app-config'

export async function createProposal(jobId: string) {
  const supabase = await createServerSupabaseClient()

  const { data: job } = await supabase
    .from('jobs')
    .select('id, name, quote_value, client_id, brand, clients(name, email, contact_person, brand)')
    .eq('id', jobId)
    .single()

  if (!job) return { error: 'Job not found.' }

  // limit(1), not single(): single() errors when nothing matches (fine) but
  // also when two rows do, which then made a third.
  const { data: existingRows } = await supabase.from('proposals').select('id').eq('job_id', jobId).order('created_at', { ascending: true }).limit(1)
  const existing = existingRows?.[0]
  if (existing) {
    redirect(`/dashboard/jobs/${jobId}/proposal/${existing.id}`)
  }

  const client = job.clients as unknown as { name: string; email: string | null; contact_person: string | null; brand: string | null }
  const id = brandIdentity(resolveBrand(job.brand as string | null, client.brand))
  const services = job.quote_value
    ? JSON.stringify([{ description: job.name, amount: job.quote_value }])
    : '[]'

  const { data: proposal, error } = await supabase.from('proposals').insert({
    job_id: jobId,
    // A starting point in Arlo's own voice, for when he writes one by hand.
    // Tui's drafted proposals replace all of this.
    cover_note: `${id.brand === 'tui_media' ? 'Hi' : 'Kia ora'} ${client.contact_person?.split(' ')[0] || 'there'},\n\nThanks for having a chat about ${job.name}. Here's what I'd suggest, with the price and what's included below.\n\nHave a look through and let me know if you want to tweak anything. If it all looks good, tap Accept and I'll be in touch to lock in a date.\n\nCheers,\nArlo`,
    services,
    total_value: job.quote_value || 0,
    inclusions: 'Filming on location\nEditing and colour grading\nLicensed music and captions\nTwo rounds of changes on each video\nFinal videos delivered through your client portal',
    payment_terms: `50% deposit to lock in the shoot date, then the rest on delivery. Invoices are due within 7 days by bank transfer. ${id.gstNote} This price is good for 30 days.`,
  }).select('id').single()

  if (error || !proposal) return { error: error?.message || 'Failed to create proposal.' }

  await supabase.from('activities').insert({ action: 'proposal_created', details: `Proposal created for "${job.name}"`, job_id: jobId, client_id: job.client_id })

  revalidatePath(`/dashboard/jobs/${jobId}`)
  redirect(`/dashboard/jobs/${jobId}/proposal/${proposal.id}`)
}

export async function updateProposal(prevState: { error?: string } | undefined, formData: FormData) {
  const proposalId = formData.get('proposalId') as string
  const coverNote = formData.get('coverNote') as string
  const services = formData.get('services') as string
  const inclusions = formData.get('inclusions') as string
  const paymentTerms = formData.get('paymentTerms') as string
  const totalValue = formData.get('totalValue') as string
  const pricingMode = formData.get('pricingMode') === 'options' ? 'options' : 'total'
  const priceSuffix = ((formData.get('priceSuffix') as string) || '').trim()

  const supabase = await createServerSupabaseClient()
  const { data: proposal } = await supabase.from('proposals').select('job_id, status').eq('id', proposalId).single()
  if (!proposal) return { error: 'Proposal not found.' }

  // Only a draft can change: once it is sent the client has seen those figures.
  if (proposal.status !== 'draft') return { error: 'This proposal has been sent, so it can no longer be changed.' }

  const { error: updateError } = await supabase.from('proposals').update({
    cover_note: coverNote || null,
    services: services || '[]',
    inclusions: inclusions || null,
    payment_terms: paymentTerms || '',
    total_value: totalValue ? parseFloat(totalValue) : 0,
    pricing_mode: pricingMode,
    price_suffix: priceSuffix || null,
    updated_at: new Date().toISOString(),
  }).eq('id', proposalId)
  if (updateError) return { error: `Couldn't save: ${updateError.message}` }

  revalidatePath(`/dashboard/jobs/${proposal.job_id}`)
  revalidatePath(`/dashboard/jobs/${proposal.job_id}/proposal/${proposalId}`)
  return { success: true }
}

export async function sendProposal(proposalId: string): Promise<{ error?: string; emailed?: boolean; emailError?: string }> {
  const supabase = await createServerSupabaseClient()
  const result = await sendProposalToClient(supabase, proposalId)
  if (result.error) return { error: result.error }

  if (result.jobId) {
    revalidatePath(`/dashboard/jobs/${result.jobId}`)
    revalidatePath(`/dashboard/jobs/${result.jobId}/proposal/${proposalId}`)
  }
  return { emailed: result.emailed, emailError: result.emailError }
}

export async function acceptProposal(token: string) {
  // Public proposal page — no login. Auth is the token; write with service role.
  const supabase = createAdminClient()
  if (!supabase) return { error: 'Server misconfigured.' }

  const { data: proposal } = await supabase
    .from('proposals')
    .select('id, job_id, total_value, status, pricing_mode, jobs(id, name, client_id, clients(name, email))')
    .eq('token', token)
    .single()

  if (!proposal || proposal.status !== 'sent') return { error: 'Proposal not available.' }

  const job = proposal.jobs as unknown as { id: string; name: string; client_id: string; clients: { name: string; email: string | null } }

  // Conditional on still being 'sent', and checked: a double-click (or two
  // tabs) both passed the status read above, and each went on to book the job
  // and send the acceptance email. Only the request that flips the row goes on.
  const { data: flipped, error: acceptError } = await supabase
    .from('proposals')
    .update({ status: 'accepted', responded_at: new Date().toISOString() })
    .eq('id', proposal.id)
    .eq('status', 'sent')
    .select('id')
  if (acceptError) return { error: "Couldn't accept the proposal. Please try again." }
  if (!flipped?.length) return {}

  // When the client is choosing between packages there is no single price to
  // carry onto the job, so only the status moves.
  const picksPackage = proposal.pricing_mode === 'options'
  await Promise.all([
    supabase.from('jobs').update(picksPackage ? { status: 'booked' } : { status: 'booked', quote_value: proposal.total_value }).eq('id', proposal.job_id),
    supabase.from('activities').insert({ action: 'proposal_accepted', details: `Proposal accepted for "${job.name}"`, job_id: proposal.job_id, client_id: job.client_id }),
    supabase.from('notifications').insert({ title: 'Proposal Accepted!', message: `${job.clients.name} accepted the proposal for "${job.name}"`, type: 'status_change', job_id: proposal.job_id, client_id: job.client_id }),
    sendProposalAcceptedEmail(ADMIN_EMAIL, job.clients.name, job.name),
  ])

  // Won work. Also the moment a proposals_awaiting_response flag stops being
  // true, which the next sweep resolves on its own.
  emitAssistantEvent(supabase, {
    kind: 'client_action',
    key: `client_action:proposal_accepted:${proposal.id}`,
    subject: `${job.clients.name} accepted the proposal for ${job.name}${proposal.total_value && !picksPackage ? ` ($${proposal.total_value})` : ''}`,
    severity: 'high',
    urgent: true,
    detail: { job_id: proposal.job_id, value: proposal.total_value },
  })

  revalidatePath(`/dashboard/jobs/${proposal.job_id}`)
}

export async function declineProposal(token: string) {
  const supabase = createAdminClient()
  if (!supabase) return { error: 'Server misconfigured.' }

  const { data: proposal } = await supabase
    .from('proposals')
    .select('id, job_id, status, jobs(name, client_id)')
    .eq('token', token)
    .single()

  if (!proposal || proposal.status !== 'sent') return { error: 'Proposal not available.' }

  const job = proposal.jobs as unknown as { name: string; client_id: string }

  // Same conditional flip as acceptProposal, so a decline can never overwrite
  // an accept that landed a moment earlier.
  const { data: flipped, error: declineError } = await supabase
    .from('proposals')
    .update({ status: 'declined', responded_at: new Date().toISOString() })
    .eq('id', proposal.id)
    .eq('status', 'sent')
    .select('id')
  if (declineError) return { error: "Couldn't decline the proposal. Please try again." }
  if (!flipped?.length) return {}

  await Promise.all([
    supabase.from('activities').insert({ action: 'proposal_declined', details: `Proposal declined for "${job.name}"`, job_id: proposal.job_id, client_id: job.client_id }),
    supabase.from('notifications').insert({ title: 'Proposal Declined', message: `Proposal for "${job.name}" was declined`, type: 'status_change', job_id: proposal.job_id, client_id: job.client_id }),
  ])

  // Losing one is worth knowing about promptly too, while the reasons are
  // still askable.
  emitAssistantEvent(supabase, {
    kind: 'client_action',
    key: `client_action:proposal_declined:${proposal.id}`,
    subject: `The proposal for ${job.name} was declined`,
    severity: 'normal',
    urgent: true,
    detail: { job_id: proposal.job_id },
  })

  revalidatePath(`/dashboard/jobs/${proposal.job_id}`)
}

// The public proposal page calls this once it has rendered, so Arlo can see
// when the client opened it (and how often). Arlo checking his own link is not
// a view: isAdminViewing() recognises his session, his IPs and the cookie the
// dashboard leaves. Only a sent or accepted proposal counts; a draft is never
// shown to a client.
export async function recordProposalView(token: string) {
  const admin = createAdminClient()
  if (!admin || !token) return
  if (await isAdminViewing()) return

  const { data: proposal } = await admin
    .from('proposals')
    .select('id, job_id, status, viewed_at, view_count, jobs(name, client_id, clients(name))')
    .eq('token', token)
    .single()
  if (!proposal || (proposal.status !== 'sent' && proposal.status !== 'accepted')) return

  const now = new Date().toISOString()
  const first = !proposal.viewed_at
  await admin.from('proposals').update({
    viewed_at: proposal.viewed_at ?? now,
    last_viewed_at: now,
    view_count: (proposal.view_count ?? 0) + 1,
  }).eq('id', proposal.id)

  // Only the first open is worth telling Arlo about; after that it is in the
  // proposal's timeline.
  if (first) {
    const job = proposal.jobs as unknown as { name: string; client_id: string; clients: { name: string } | null }
    await Promise.all([
      admin.from('activities').insert({ action: 'proposal_viewed', details: `${job.clients?.name ?? 'The client'} opened the proposal for "${job.name}"`, job_id: proposal.job_id, client_id: job.client_id }),
      admin.from('notifications').insert({ title: 'Proposal opened', message: `${job.clients?.name ?? 'The client'} opened the proposal for "${job.name}"`, type: 'proposal_viewed', job_id: proposal.job_id, client_id: job.client_id }),
    ])
  }
}
