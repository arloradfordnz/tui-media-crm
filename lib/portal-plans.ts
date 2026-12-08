import { signedDownloadUrl } from '@/lib/r2'
import { normaliseDoc, shotsInOrder, ideasInOrder, scriptTimings, runningTime, SHOT_SIZES, type IdeaStatus, type PlanItem } from '@/lib/planning'

/**
 * What a client sees of a planning board in their portal.
 *
 * A read-only, linear version rather than the canvas: the storyboard (shot
 * cards in story order), the moodboard (images, palettes, reference links)
 * and the script, or for a social client the month's ideas. Notes, text and
 * frames are left out on purpose: they are Arlo's working notes. So are a
 * shot's lens and notes, which are crew detail.
 */

export type PortalPlanRow = {
  id: string
  title: string
  kind: string
  doc: unknown
  idea_status: Record<string, IdeaStatus> | null
  approval: string | null
  approved_at: string | null
  shared_at: string
  plan_assets: { id: string; file_name: string; status: string }[] | null
  plan_comments: { id: string; item_id: string | null; author: string; body: string; created_at: string }[] | null
}

const SIZE_LABEL = new Map(SHOT_SIZES.map((s) => [s.value, s.label]))

export async function buildPortalPlans(rows: PortalPlanRow[]) {
  return Promise.all(rows.map(async (b) => {
    const doc = normaliseDoc(b.doc)
    const keys = new Map((b.plan_assets ?? []).filter((a) => a.status === 'ready').map((a) => [a.id, a.file_name]))
    const urls = new Map<string, string | null>()
    const url = async (assetId?: string | null) => {
      if (!assetId || !keys.has(assetId)) return null
      if (!urls.has(assetId)) urls.set(assetId, await signedDownloadUrl(keys.get(assetId)!).catch(() => null))
      return urls.get(assetId) ?? null
    }
    // Top to bottom, then left to right: roughly the order Arlo laid them out.
    const byPosition = (a: PlanItem, c: PlanItem) => (Math.abs(a.y - c.y) > 80 ? a.y - c.y : a.x - c.x)

    const shots = shotsInOrder(doc)
    const numbers = new Map(shots.map((s, i) => [s.id, i + 1]))
    const timings = new Map(scriptTimings(doc).map((t) => [t.id, t]))
    const comments = (b.plan_comments ?? [])
      .sort((x, y) => x.created_at.localeCompare(y.created_at))
      .map((c) => ({ id: c.id, itemId: c.item_id, author: c.author as 'client' | 'arlo', body: c.body, createdAt: c.created_at }))

    return {
      id: b.id,
      title: b.title,
      kind: (b.kind === 'ideas' ? 'ideas' : 'film') as 'film' | 'ideas',
      approval: (b.approval as 'approved' | 'changes' | null) ?? null,
      approvedAt: b.approved_at,
      sharedAt: b.shared_at,
      runningTime: runningTime(doc),
      comments,
      shots: await Promise.all(shots.map(async (s) => ({
        id: s.id,
        number: numbers.get(s.id)!,
        title: s.title,
        size: SIZE_LABEL.get(s.shotSize) ?? s.shotSize,
        movement: s.movement,
        duration: Number(s.duration) || 0,
        audio: s.audio,
        location: s.location,
        frame: await url(s.frameAssetId),
      }))),
      script: doc.script.map((r) => ({
        id: r.id,
        visual: r.visual,
        audio: r.audio,
        shots: r.shotIds.map((id) => numbers.get(id)).filter((n): n is number => !!n),
        start: timings.get(r.id)?.start ?? 0,
      })),
      mood: await Promise.all(doc.items.filter((i) => i.type === 'image').sort(byPosition).map(async (i) => ({
        id: i.id,
        url: i.type === 'image' ? await url(i.assetId) : null,
        caption: i.type === 'image' ? i.caption ?? '' : '',
      }))).then((l) => l.filter((m) => m.url)),
      palettes: doc.items.filter((i) => i.type === 'palette').sort(byPosition).map((p) => ({ id: p.id, colors: p.type === 'palette' ? p.colors : [], label: p.type === 'palette' ? p.label ?? '' : '' })),
      links: doc.items.filter((i) => i.type === 'link').sort(byPosition).map((l) => l.type === 'link' ? { id: l.id, url: l.url, title: l.title, provider: l.provider, thumb: l.thumb, start: l.start ?? null, note: l.note ?? '' } : null).filter((l) => l !== null),
      ideas: await Promise.all(ideasInOrder(doc).map(async (i) => ({
        id: i.id,
        title: i.title,
        format: i.format,
        hook: i.hook,
        notes: i.notes,
        refUrl: i.refUrl || null,
        image: await url(i.assetId),
        status: b.idea_status?.[i.id]?.status ?? null,
      }))),
    }
  }))
}

export type PortalPlan = Awaited<ReturnType<typeof buildPortalPlans>>[number]
