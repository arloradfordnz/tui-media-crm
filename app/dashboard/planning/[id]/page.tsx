import { notFound } from 'next/navigation'
import type { Metadata } from 'next'
import { createServerSupabaseClient } from '@/lib/supabase'
import { signedDownloadUrl } from '@/lib/r2'
import { normaliseDoc } from '@/lib/planning'
import { stripJobPrefix } from '@/lib/format'
import PlanningBoard from './PlanningBoard'
import type { BoardData, PlanComment } from './types'
import '../planning.css'

export const metadata: Metadata = { title: 'Planning — Tui Media' }

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://dashboard.tuimedia.nz'

export default async function PlanningBoardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createServerSupabaseClient()

  // One round trip: the board with its images, comments, job, the job's shoot
  // locations (for the shot cards' location field) and the client.
  const { data: row } = await supabase
    .from('plan_boards')
    .select(`
      id, title, kind, template, doc, version, shot_done, idea_status, shared_at, approval, approved_at, updated_at,
      plan_assets(id, file_name, original_name, width, height, status),
      plan_comments(id, item_id, author, body, created_at),
      jobs(id, name, shoot_location, job_locations(address, position)),
      clients(id, name, email, portal_token)
    `)
    .eq('id', id)
    .single()
  if (!row) notFound()

  const job = row.jobs as unknown as { id: string; name: string; shoot_location: string | null; job_locations: { address: string; position: number }[] | null }
  const client = row.clients as unknown as { id: string; name: string; email: string | null; portal_token: string | null } | null
  const rawAssets = ((row.plan_assets ?? []) as { id: string; file_name: string; original_name: string; width: number | null; height: number | null; status: string }[]).filter((a) => a.status === 'ready')
  // Signing is local (no network), so all of these together cost nothing.
  const assets = await Promise.all(rawAssets.map(async (a) => ({
    id: a.id,
    url: await signedDownloadUrl(a.file_name, 60 * 60 * 24).catch(() => null),
    width: a.width,
    height: a.height,
    name: a.original_name,
  })))
  const locations = [...new Set([
    ...(job.job_locations ?? []).sort((a, b) => a.position - b.position).map((l) => l.address),
    ...(job.shoot_location ? [job.shoot_location] : []),
  ])]
  const comments: PlanComment[] = ((row.plan_comments ?? []) as { id: string; item_id: string | null; author: 'client' | 'arlo'; body: string; created_at: string }[])
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((c) => ({ id: c.id, itemId: c.item_id, author: c.author, body: c.body, createdAt: c.created_at }))

  const board: BoardData = {
    id: row.id,
    title: row.title || stripJobPrefix(job.name),
    kind: row.kind as 'film' | 'ideas',
    template: row.template,
    doc: normaliseDoc(row.doc),
    version: row.version,
    shotDone: (row.shot_done ?? {}) as Record<string, string>,
    ideaStatus: (row.idea_status ?? {}) as BoardData['ideaStatus'],
    sharedAt: row.shared_at,
    approval: row.approval as BoardData['approval'],
    approvedAt: row.approved_at,
    updatedAt: row.updated_at,
    job: { id: job.id, name: stripJobPrefix(job.name) },
    client: client ? { id: client.id, name: client.name, hasEmail: !!client.email, portalUrl: client.portal_token ? `${APP_URL}/portal/client/${client.portal_token}` : null } : null,
    locations,
    assets,
    comments,
  }

  return <PlanningBoard board={board} />
}
