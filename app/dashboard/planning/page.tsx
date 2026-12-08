import Link from 'next/link'
import type { Metadata } from 'next'
import { Clapperboard, Lightbulb, PenTool } from 'lucide-react'
import { createServerSupabaseClient } from '@/lib/supabase'
import { formatDate, stripJobPrefix } from '@/lib/format'
import { normaliseDoc, shotsInOrder, ideasInOrder, runningTime, formatDuration } from '@/lib/planning'
import NewBoard from './NewBoard'
import './planning.css'

export const metadata: Metadata = { title: 'Planning — Tui Media' }

// Every planning board, newest work first, and a way to start one for a job.
export default async function PlanningPage() {
  const supabase = await createServerSupabaseClient()
  const [{ data: boards }, { data: jobs }] = await Promise.all([
    supabase
      .from('plan_boards')
      .select('id, title, kind, doc, shot_done, idea_status, shared_at, approval, updated_at, job_id, jobs(name, status), clients(name)')
      .order('updated_at', { ascending: false }),
    // Jobs that could have a board: anything not archived.
    supabase
      .from('jobs')
      .select('id, name, job_type, brand, shoot_date, created_at, clients(name, brand)')
      .neq('status', 'archived')
      .order('created_at', { ascending: false })
      .limit(200),
  ])

  const withBoard = new Set((boards ?? []).map((b) => b.job_id as string))
  const jobOptions = (jobs ?? []).filter((j) => !withBoard.has(j.id)).map((j) => {
    const client = j.clients as unknown as { name: string; brand: string | null } | null
    return {
      id: j.id as string,
      label: `${client?.name ?? 'No client'} · ${stripJobPrefix(j.name as string)}`,
      jobType: j.job_type as string | null,
      brand: (j.brand as string | null) ?? client?.brand ?? null,
    }
  })

  return (
    <div>
      <div className="page-header">
        <div className="page-header-left">
          <h1 className="page-title">Planning</h1>
        </div>
        <div className="page-header-actions">
          <NewBoard jobs={jobOptions} />
        </div>
      </div>

      {(boards ?? []).length === 0 ? (
        <div className="empty-state card">
          <PenTool className="w-10 h-10 empty-icon" />
          <p className="empty-title">No boards yet</p>
          <p className="empty-description">Start one for a job: a moodboard, storyboard, script and shot list for a film, or a month of ideas for a social client.</p>
        </div>
      ) : (
        <div className="pl-board-grid">
          {(boards ?? []).map((b) => {
            const doc = normaliseDoc(b.doc)
            const client = b.clients as unknown as { name: string } | null
            const shots = shotsInOrder(doc)
            const ideas = ideasInOrder(doc)
            const done = Object.keys((b.shot_done ?? {}) as object).filter((id) => shots.some((s) => s.id === id)).length
            const approvedIdeas = Object.values((b.idea_status ?? {}) as Record<string, { status: string }>).filter((s) => s.status === 'approved').length
            return (
              <Link key={b.id} href={`/dashboard/planning/${b.id}`} className="pl-board-card card">
                <div className="pl-board-card-top">
                  <span className="stat-icon-bubble bubble-sm">{b.kind === 'ideas' ? <Lightbulb className="w-4 h-4" /> : <Clapperboard className="w-4 h-4" />}</span>
                  {b.shared_at && (
                    <span className={`pl-idea-status is-${b.approval ?? 'shared'}`}>{b.approval === 'approved' ? 'Approved' : b.approval === 'changes' ? 'Changes asked' : 'On portal'}</span>
                  )}
                </div>
                <div className="pl-board-card-title">{b.title}</div>
                <div className="pl-board-card-sub">{client?.name ?? 'No client'}</div>
                <div className="pl-board-card-meta">
                  {b.kind === 'ideas'
                    ? <>{ideas.length} idea{ideas.length === 1 ? '' : 's'}{approvedIdeas ? ` · ${approvedIdeas} approved` : ''}</>
                    : <>{shots.length} shot{shots.length === 1 ? '' : 's'} · {formatDuration(runningTime(doc))}{done ? ` · ${done} shot` : ''}</>}
                  <span>Edited {formatDate(b.updated_at as string)}</span>
                </div>
              </Link>
            )
          })}
        </div>
      )}
    </div>
  )
}
