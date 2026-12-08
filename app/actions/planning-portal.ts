'use server'

import { createAdminClient } from '@/lib/supabase-admin'
import { isAdminViewing } from '@/lib/admin-ip'
import { sendAdminPlanActivityEmail } from '@/lib/email'
import { emitAssistantEvent } from '@/lib/tui/events'
import { ideasInOrder, normaliseDoc } from '@/lib/planning'

// The client's side of a planning board: approve it, approve or knock back an
// idea, leave a comment. Same rules as app/actions/portal.ts: the portal is
// authenticated only by its token, so every action matches the token to a
// client, then checks the board belongs to that client AND is shared, before
// it touches anything with the service role.

type Admin = NonNullable<ReturnType<typeof createAdminClient>>
type Result = { ok: true } | { error: string }

async function authorise(admin: Admin, boardId: string, portalToken: string) {
  if (!portalToken || !boardId) return null
  const { data: client } = await admin.from('clients').select('id, name, contact_person').eq('portal_token', portalToken).single()
  if (!client) return null
  const { data: board } = await admin
    .from('plan_boards')
    .select('id, title, kind, doc, job_id, client_id, idea_status, approval, shared_at')
    .eq('id', boardId)
    .single()
  if (!board || board.client_id !== client.id || !board.shared_at) return null
  return { client, board }
}

// Logged the way delivery approvals are: an activity on the job, a
// notification, a line in Your week, and an email to Arlo unless he is the
// one looking at the portal.
async function record(admin: Admin, ctx: NonNullable<Awaited<ReturnType<typeof authorise>>>, { action, details, what, comment, key, severity = 'normal' }: {
  action: string
  details: string
  what: string
  comment?: string | null
  key: string
  severity?: 'low' | 'normal' | 'high'
}) {
  const { client, board } = ctx
  await Promise.all([
    admin.from('activities').insert({ action, details, job_id: board.job_id, client_id: client.id }),
    admin.from('notifications').insert({
      title: action.includes('approved') ? 'Plan Approved' : 'Plan Feedback',
      message: `${client.name} ${what} on "${board.title}"`,
      type: action.includes('approved') ? 'approved' : 'plan_feedback',
      link_url: `/dashboard/planning/${board.id}`,
      job_id: board.job_id,
      client_id: client.id,
    }),
  ])
  emitAssistantEvent(admin, {
    kind: 'client_action',
    key,
    subject: `${client.name} ${what} on the ${board.kind === 'ideas' ? 'ideas board' : 'storyboard'} "${board.title}"`,
    severity,
    detail: { job_id: board.job_id, board_id: board.id, comment: comment ?? undefined },
  })
  if (!(await isAdminViewing())) {
    await sendAdminPlanActivityEmail({ clientName: client.name, boardTitle: board.title, boardId: board.id, what, comment, jobId: board.job_id, clientId: client.id }).catch((e) => console.error('[planning-portal email]', e))
  }
}

/** The whole board. For an ideas board this approves every idea on it too. */
export async function approvePlan(boardId: string, portalToken: string): Promise<Result> {
  const admin = createAdminClient()
  if (!admin) return { error: 'Server misconfigured.' }
  const ctx = await authorise(admin, boardId, portalToken)
  if (!ctx) return { error: 'Not authorised.' }
  const now = new Date().toISOString()
  const update: Record<string, unknown> = { approval: 'approved', approved_at: now }
  if (ctx.board.kind === 'ideas') {
    const status = { ...((ctx.board.idea_status ?? {}) as Record<string, unknown>) }
    for (const idea of ideasInOrder(normaliseDoc(ctx.board.doc))) status[idea.id] = { status: 'approved', at: now }
    update.idea_status = status
  }
  const { error } = await admin.from('plan_boards').update(update).eq('id', boardId)
  if (error) return { error: 'Could not save that. Please try again.' }
  if (ctx.board.approval !== 'approved') {
    await record(admin, ctx, {
      action: 'plan_approved',
      details: ctx.board.kind === 'ideas' ? `Client approved all the ideas on "${ctx.board.title}"` : `Client approved the storyboard "${ctx.board.title}"`,
      what: ctx.board.kind === 'ideas' ? 'approved all the ideas' : 'approved the storyboard',
      key: `client_action:plan_approved:${boardId}`,
      severity: 'low',
    })
  }
  return { ok: true }
}

/** One idea on a monthly ideas board: approve it, or take the approval back. */
export async function setIdeaApproval(boardId: string, ideaId: string, approved: boolean, portalToken: string): Promise<Result> {
  const admin = createAdminClient()
  if (!admin) return { error: 'Server misconfigured.' }
  const ctx = await authorise(admin, boardId, portalToken)
  if (!ctx) return { error: 'Not authorised.' }
  const ideas = ideasInOrder(normaliseDoc(ctx.board.doc))
  const idea = ideas.find((i) => i.id === ideaId)
  if (!idea) return { error: 'That idea has gone.' }
  const status = { ...((ctx.board.idea_status ?? {}) as Record<string, { status: string; at: string }>) }
  if (approved) status[ideaId] = { status: 'approved', at: new Date().toISOString() }
  else delete status[ideaId]
  // Every idea approved one by one is the board approved.
  const all = ideas.length > 0 && ideas.every((i) => status[i.id]?.status === 'approved')
  const { error } = await admin.from('plan_boards').update({
    idea_status: status,
    ...(all ? { approval: 'approved', approved_at: new Date().toISOString() } : ctx.board.approval === 'approved' ? { approval: null, approved_at: null } : {}),
  }).eq('id', boardId)
  if (error) return { error: 'Could not save that. Please try again.' }
  if (approved) {
    await record(admin, ctx, {
      action: 'plan_idea_approved',
      details: `Client approved the idea "${idea.title || 'Untitled'}" on "${ctx.board.title}"`,
      what: `approved "${idea.title || 'an idea'}"`,
      key: `client_action:plan_idea_approved:${boardId}:${ideaId}`,
      severity: 'low',
    })
  }
  return { ok: true }
}

/**
 * A comment on the board (itemId null) or on one card. `changes` marks it as
 * asking for a change: on an idea, that idea; on the board, the whole board.
 */
export async function commentOnPlan(boardId: string, itemId: string | null, body: string, changes: boolean, portalToken: string): Promise<Result & { comment?: { id: string; itemId: string | null; author: 'client'; body: string; createdAt: string } }> {
  const admin = createAdminClient()
  if (!admin) return { error: 'Server misconfigured.' }
  const ctx = await authorise(admin, boardId, portalToken)
  if (!ctx) return { error: 'Not authorised.' }
  const text = (body ?? '').trim().slice(0, 4000)
  if (!text) return { error: 'Write something first.' }
  const doc = normaliseDoc(ctx.board.doc)
  const item = itemId ? doc.items.find((i) => i.id === itemId) : null
  if (itemId && !item) return { error: 'That card has gone.' }

  const { data: row, error } = await admin.from('plan_comments').insert({ board_id: boardId, item_id: itemId, author: 'client', body: text }).select('id, created_at').single()
  if (error || !row) return { error: 'Could not send that. Please try again.' }

  if (changes) {
    if (item?.type === 'idea') {
      const status = { ...((ctx.board.idea_status ?? {}) as Record<string, unknown>), [item.id]: { status: 'changes', at: new Date().toISOString() } }
      await admin.from('plan_boards').update({ idea_status: status, ...(ctx.board.approval === 'approved' ? { approval: null, approved_at: null } : {}) }).eq('id', boardId)
    } else if (!itemId) {
      await admin.from('plan_boards').update({ approval: 'changes', approved_at: null }).eq('id', boardId)
    }
  }

  const label = item?.type === 'idea' ? `"${item.title || 'an idea'}"` : item?.type === 'shot' ? `shot "${item.title || 'untitled'}"` : null
  await record(admin, ctx, {
    action: changes ? 'plan_changes_requested' : 'plan_comment',
    details: `${changes ? 'Client asked for changes' : 'Client commented'}${label ? ` on ${label}` : ''} on "${ctx.board.title}": ${text.slice(0, 300)}`,
    what: changes ? `asked for changes${label ? ` to ${label}` : ''}` : `commented${label ? ` on ${label}` : ''}`,
    comment: text,
    key: `client_action:plan_comment:${row.id}`,
    severity: changes ? 'high' : 'normal',
  })
  return { ok: true, comment: { id: row.id, itemId, author: 'client', body: text, createdAt: row.created_at } }
}
