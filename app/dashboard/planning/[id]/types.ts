export type { PlanItem, ShotItem, IdeaItem, PlanDoc, ScriptRow, IdeaStatus } from '@/lib/planning'

export type PlanComment = { id: string; itemId: string | null; author: 'client' | 'arlo'; body: string; createdAt: string }

export type BoardData = {
  id: string
  title: string
  kind: 'film' | 'ideas'
  template: string | null
  doc: import('@/lib/planning').PlanDoc
  version: number
  shotDone: Record<string, string>
  ideaStatus: Record<string, import('@/lib/planning').IdeaStatus>
  sharedAt: string | null
  approval: 'approved' | 'changes' | null
  approvedAt: string | null
  updatedAt: string
  job: { id: string; name: string }
  client: { id: string; name: string; hasEmail: boolean; portalUrl: string | null } | null
  locations: string[]
  assets: import('../upload').BoardAsset[]
  comments: PlanComment[]
}
