/**
 * Planning boards: the shape of a board's document, the templates a new board
 * starts from, and the helpers the editor and the portal share.
 *
 * Pure data and functions, no imports: used by the editor in the browser, the
 * API routes, and the client portal.
 *
 * A board is one document (`plan_boards.doc`). Everything on the canvas is an
 * item with a position and size; shots and ideas are items too, so the Shots
 * checklist and the portal read the same cards the canvas shows. (Shots still
 * carry size, lens, movement and length, and the doc a script, from the first
 * version; nothing edits them now, so a board stays simple.)
 */

export type BoardKind = 'film' | 'ideas'

type Base = { id: string; x: number; y: number; w: number; h: number; z: number }

export type NoteItem = Base & { type: 'note'; text: string; color: string }
export type TextItem = Base & { type: 'text'; text: string; size: number }
export type ImageItem = Base & { type: 'image'; assetId: string; caption?: string; colors?: string[] }
export type LinkItem = Base & {
  type: 'link'
  url: string
  title: string
  provider: string
  thumb: string | null
  /** Seconds into the video the reference starts at. */
  start?: number | null
  note?: string
}
export type PaletteItem = Base & { type: 'palette'; colors: string[]; label?: string }
export type FrameItem = Base & { type: 'frame'; label: string; color: string }
export type ShotItem = Base & {
  type: 'shot'
  /** Story order. Numbers are worked out from this, never stored. */
  order: number
  title: string
  frameAssetId?: string | null
  shotSize: string
  lens: string
  movement: string
  /** Seconds on screen in the cut. */
  duration: number
  audio: string
  location: string
  notes: string
}
export type IdeaItem = Base & {
  type: 'idea'
  order: number
  title: string
  format: string
  hook: string
  notes: string
  refUrl?: string
  assetId?: string | null
}

export type PlanItem = NoteItem | TextItem | ImageItem | LinkItem | PaletteItem | FrameItem | ShotItem | IdeaItem
export type PlanItemType = PlanItem['type']

/** One line of the two-column script: what is seen beside what is heard. */
export type ScriptRow = { id: string; visual: string; audio: string; shotIds: string[] }

export type PlanDoc = { items: PlanItem[]; script: ScriptRow[] }

export type IdeaStatus = { status: 'approved' | 'changes'; at: string }

export const SHOT_SIZES = [
  { value: 'EWS', label: 'Extreme wide' },
  { value: 'WS', label: 'Wide' },
  { value: 'MWS', label: 'Medium wide' },
  { value: 'MS', label: 'Medium' },
  { value: 'MCU', label: 'Medium close-up' },
  { value: 'CU', label: 'Close-up' },
  { value: 'ECU', label: 'Extreme close-up' },
  { value: 'INS', label: 'Insert / detail' },
  { value: 'POV', label: 'POV' },
  { value: 'OTS', label: 'Over the shoulder' },
  { value: 'AER', label: 'Aerial' },
]

export const MOVEMENTS = ['Static', 'Handheld', 'Gimbal', 'Pan', 'Tilt', 'Push in', 'Pull out', 'Tracking', 'Orbit', 'Slider', 'Crane / jib', 'Drone', 'Whip', 'Rack focus']

export const IDEA_FORMATS = ['Reel', 'TikTok', 'Carousel', 'Story', 'YouTube Short', 'Photo post']

export const NOTE_COLORS = ['#F5C06B', '#A8C3FB', '#9BE3B4', '#F7A8C3', '#D6C7F7', '#EFF2F8']
export const FRAME_COLORS = ['#6E9BF7', '#45C97A', '#F5C06B', '#FF8A8A', '#B79CF2', '#8996B2']

export function newId(): string {
  // crypto.randomUUID is everywhere this runs (browsers, Node 20). Short ids
  // keep the document small; collisions inside one board are not a concern.
  return crypto.randomUUID().slice(0, 12)
}

export function emptyDoc(): PlanDoc {
  return { items: [], script: [] }
}

/** Whatever is in the column, as a document the editor can trust. */
export function normaliseDoc(raw: unknown): PlanDoc {
  const d = (raw && typeof raw === 'object' ? raw : {}) as Partial<PlanDoc>
  return {
    items: Array.isArray(d.items) ? d.items.filter((i) => i && typeof i === 'object' && typeof i.id === 'string') : [],
    script: Array.isArray(d.script) ? d.script.filter((r) => r && typeof r.id === 'string').map((r) => ({ ...r, shotIds: Array.isArray(r.shotIds) ? r.shotIds : [] })) : [],
  }
}

export function shotsInOrder(doc: PlanDoc): ShotItem[] {
  return doc.items.filter((i): i is ShotItem => i.type === 'shot').sort((a, b) => a.order - b.order)
}

export function ideasInOrder(doc: PlanDoc): IdeaItem[] {
  return doc.items.filter((i): i is IdeaItem => i.type === 'idea').sort((a, b) => a.order - b.order)
}

/** Shot id -> its number in story order (1-based). */
export function shotNumbers(doc: PlanDoc): Map<string, number> {
  return new Map(shotsInOrder(doc).map((s, i) => [s.id, i + 1]))
}

/** The cut's length: every shot's duration, added up. */
export function runningTime(doc: PlanDoc): number {
  return shotsInOrder(doc).reduce((t, s) => t + (Number(s.duration) || 0), 0)
}

/** "1:05", or "0:00" for nothing. Hours only appear if a plan somehow runs that long. */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`
}

/** "1:23" or "83" or "1m 23s" -> seconds. Null when it isn't a time. */
export function parseDuration(input: string): number | null {
  const t = input.trim()
  if (!t) return null
  if (/^\d+(\.\d+)?$/.test(t)) return Math.round(Number(t))
  const colon = t.match(/^(\d+):(\d{1,2})$/)
  if (colon) return Number(colon[1]) * 60 + Number(colon[2])
  const words = t.match(/^(?:(\d+)\s*m)?\s*(?:(\d+)\s*s)?$/i)
  if (words && (words[1] || words[2])) return Number(words[1] || 0) * 60 + Number(words[2] || 0)
  return null
}

/**
 * Script rows with where each one starts in the cut. A row's length is the
 * length of the shots it uses; a row with no shots yet takes no time.
 */
export function scriptTimings(doc: PlanDoc): { id: string; start: number; length: number }[] {
  const byId = new Map(doc.items.filter((i): i is ShotItem => i.type === 'shot').map((s) => [s.id, s]))
  let t = 0
  return doc.script.map((r) => {
    const length = r.shotIds.reduce((sum, id) => sum + (Number(byId.get(id)?.duration) || 0), 0)
    const row = { id: r.id, start: t, length }
    t += length
    return row
  })
}

// ── Link references ──────────────────────────────────────────────────────

export function youtubeId(url: string): string | null {
  try {
    const u = new URL(url)
    if (u.hostname === 'youtu.be') return u.pathname.slice(1).split('/')[0] || null
    if (u.hostname.endsWith('youtube.com')) {
      if (u.pathname === '/watch') return u.searchParams.get('v')
      const m = u.pathname.match(/^\/(?:shorts|embed|live)\/([^/?]+)/)
      return m ? m[1] : null
    }
  } catch { /* not a URL */ }
  return null
}

/** t=1m20s, t=80, #t=80 -> seconds. */
export function startFromUrl(url: string): number | null {
  try {
    const u = new URL(url)
    const raw = u.searchParams.get('t') || u.searchParams.get('start') || (u.hash.match(/t=([^&]+)/)?.[1] ?? null)
    if (!raw) return null
    if (/^\d+s?$/.test(raw)) return parseInt(raw, 10)
    const m = raw.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/)
    if (m) return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0)
  } catch { /* not a URL */ }
  return null
}

/** The link to open: the reference URL with its start time applied, where the site supports one. */
export function linkWithStart(url: string, start?: number | null): string {
  if (!start) return url
  try {
    const u = new URL(url)
    if (youtubeId(url)) { u.searchParams.set('t', `${start}s`); return u.toString() }
    if (u.hostname.endsWith('vimeo.com')) { u.hash = `t=${start}s`; return u.toString() }
  } catch { /* leave it */ }
  return url
}

export function providerOf(url: string): string {
  try {
    const h = new URL(url).hostname.replace(/^www\./, '')
    if (h === 'youtu.be' || h.endsWith('youtube.com')) return 'YouTube'
    if (h.endsWith('vimeo.com')) return 'Vimeo'
    if (h.endsWith('instagram.com')) return 'Instagram'
    if (h.endsWith('pinterest.com') || h.endsWith('pin.it') || h.includes('pinterest.')) return 'Pinterest'
    if (h.endsWith('tiktok.com')) return 'TikTok'
    return h
  } catch {
    return 'Link'
  }
}

// ── Templates ────────────────────────────────────────────────────────────

export type TemplateId = 'brand_film' | 'wedding' | 'testimonial' | 'social_ideas' | 'blank'

export const TEMPLATES: { id: TemplateId; label: string; kind: BoardKind; blurb: string }[] = [
  { id: 'brand_film', label: 'Brand film', kind: 'film', blurb: 'Mood, story beats, a starter shot list and a script outline.' },
  { id: 'wedding', label: 'Wedding', kind: 'film', blurb: 'The day in sections, from getting ready to the speeches.' },
  { id: 'testimonial', label: 'Testimonial', kind: 'film', blurb: 'Interview setup, B-roll and the questions to ask.' },
  { id: 'social_ideas', label: 'Monthly ideas', kind: 'ideas', blurb: 'A month of content ideas the client can approve in their portal.' },
  { id: 'blank', label: 'Blank board', kind: 'film', blurb: 'An empty canvas.' },
]

/** Which template a job most likely wants. */
export function suggestTemplate(jobType: string | null, brand: string | null): TemplateId {
  if (jobType === 'social_media') return 'social_ideas'
  if (jobType === 'wedding') return 'wedding'
  if (brand === 'arlo_radford') return 'brand_film'
  return 'brand_film'
}

type Seed = { frames: { label: string; x: number; y: number; w: number; h: number; color?: string }[]; shots?: Partial<ShotItem>[]; notes?: { text: string; x: number; y: number; color?: string }[]; script?: { visual: string; audio: string }[]; ideas?: Partial<IdeaItem>[] }

const SEEDS: Record<TemplateId, Seed> = {
  blank: { frames: [] },
  brand_film: {
    frames: [
      { label: 'Mood', x: 0, y: 0, w: 900, h: 620, color: FRAME_COLORS[4] },
      { label: 'Story', x: 960, y: 0, w: 900, h: 620, color: FRAME_COLORS[0] },
      { label: 'Shots', x: 0, y: 680, w: 1860, h: 520, color: FRAME_COLORS[1] },
      { label: 'References', x: 1920, y: 0, w: 700, h: 1200, color: FRAME_COLORS[2] },
    ],
    notes: [
      { text: 'Who is this for, and what should they feel at the end?', x: 1000, y: 60 },
      { text: 'Hook: the first three seconds', x: 1240, y: 60, color: NOTE_COLORS[1] },
      { text: 'The turn: what changes', x: 1480, y: 60, color: NOTE_COLORS[2] },
    ],
    shots: [
      { title: 'Establishing', shotSize: 'WS', movement: 'Drone', duration: 4 },
      { title: 'Hands at work', shotSize: 'INS', movement: 'Slider', duration: 3 },
      { title: 'Founder to camera', shotSize: 'MCU', movement: 'Static', duration: 8, audio: 'Interview' },
    ],
    script: [
      { visual: 'Open on the place', audio: 'Hook line' },
      { visual: 'The people and the work', audio: 'What they do and why' },
      { visual: 'The result', audio: 'Call to action' },
    ],
  },
  wedding: {
    frames: [
      { label: 'Mood', x: 0, y: 0, w: 900, h: 620, color: FRAME_COLORS[4] },
      { label: 'Getting ready', x: 960, y: 0, w: 700, h: 620, color: FRAME_COLORS[2] },
      { label: 'Ceremony', x: 1720, y: 0, w: 700, h: 620, color: FRAME_COLORS[0] },
      { label: 'Portraits', x: 960, y: 680, w: 700, h: 560, color: FRAME_COLORS[1] },
      { label: 'Reception & speeches', x: 1720, y: 680, w: 700, h: 560, color: FRAME_COLORS[3] },
      { label: 'Run sheet & family', x: 0, y: 680, w: 900, h: 560, color: FRAME_COLORS[5] },
    ],
    notes: [
      { text: 'Timeline from the planner:\n', x: 40, y: 740 },
      { text: 'Family photo list:\n', x: 300, y: 740, color: NOTE_COLORS[1] },
      { text: 'Speeches: who, and in what order', x: 1760, y: 740, color: NOTE_COLORS[3] },
    ],
    shots: [
      { title: 'Dress and details', shotSize: 'INS', movement: 'Handheld', duration: 4, location: 'Getting ready' },
      { title: 'First look', shotSize: 'MS', movement: 'Gimbal', duration: 6, location: 'Ceremony' },
      { title: 'Vows', shotSize: 'MCU', movement: 'Static', duration: 10, audio: 'Vows audio (lav)', location: 'Ceremony' },
      { title: 'Couple walk', shotSize: 'WS', movement: 'Tracking', duration: 5, location: 'Portraits' },
    ],
    script: [
      { visual: 'Morning, details', audio: 'Letter or vow excerpt' },
      { visual: 'Ceremony', audio: 'Vows' },
      { visual: 'Portraits and party', audio: 'Speech highlight, music' },
    ],
  },
  testimonial: {
    frames: [
      { label: 'Mood', x: 0, y: 0, w: 800, h: 560, color: FRAME_COLORS[4] },
      { label: 'Interview setup', x: 860, y: 0, w: 700, h: 560, color: FRAME_COLORS[0] },
      { label: 'Questions', x: 1620, y: 0, w: 640, h: 560, color: FRAME_COLORS[2] },
      { label: 'B-roll', x: 0, y: 620, w: 2260, h: 520, color: FRAME_COLORS[1] },
    ],
    notes: [
      { text: 'What was going on before you worked with them?', x: 1660, y: 60 },
      { text: 'What made you choose them?', x: 1900, y: 60 },
      { text: 'What is different now?', x: 1660, y: 300 },
      { text: 'Who would you recommend them to?', x: 1900, y: 300 },
    ],
    shots: [
      { title: 'Interview, main angle', shotSize: 'MCU', movement: 'Static', duration: 20, audio: 'Interview (lav + boom)' },
      { title: 'Interview, second angle', shotSize: 'CU', movement: 'Static', duration: 10, audio: 'Interview' },
      { title: 'At work', shotSize: 'MS', movement: 'Gimbal', duration: 4 },
    ],
    script: [
      { visual: 'Interview', audio: 'The problem before' },
      { visual: 'B-roll of the work', audio: 'Why they chose them' },
      { visual: 'Interview, smiling', audio: 'The result, and the recommendation' },
    ],
  },
  social_ideas: {
    frames: [
      { label: 'Ideas for the month', x: 0, y: 0, w: 1500, h: 760, color: FRAME_COLORS[0] },
      { label: 'References', x: 1560, y: 0, w: 700, h: 760, color: FRAME_COLORS[2] },
    ],
    ideas: [
      { title: 'Before and after', format: 'Reel', hook: 'Wait for the reveal' },
      { title: 'Meet the team', format: 'Reel', hook: '' },
      { title: 'Day on site', format: 'TikTok', hook: '' },
    ],
  },
}

export const SHOT_W = 260
export const SHOT_H = 300
export const IDEA_W = 300
export const IDEA_H = 320

export function blankShot(order: number, x: number, y: number, z: number, over: Partial<ShotItem> = {}): ShotItem {
  return {
    id: newId(), type: 'shot', x, y, w: SHOT_W, h: SHOT_H, z, order,
    title: '', frameAssetId: null, shotSize: 'MS', lens: '', movement: 'Static', duration: 3, audio: '', location: '', notes: '',
    ...over,
  }
}

export function blankIdea(order: number, x: number, y: number, z: number, over: Partial<IdeaItem> = {}): IdeaItem {
  return { id: newId(), type: 'idea', x, y, w: IDEA_W, h: IDEA_H, z, order, title: '', format: 'Reel', hook: '', notes: '', refUrl: '', assetId: null, ...over }
}

export function templateDoc(id: TemplateId): PlanDoc {
  const seed = SEEDS[id] ?? SEEDS.blank
  const items: PlanItem[] = []
  let z = 1
  for (const f of seed.frames) items.push({ id: newId(), type: 'frame', label: f.label, color: f.color ?? FRAME_COLORS[0], x: f.x, y: f.y, w: f.w, h: f.h, z: 0 })
  for (const n of seed.notes ?? []) items.push({ id: newId(), type: 'note', text: n.text, color: n.color ?? NOTE_COLORS[0], x: n.x, y: n.y, w: 200, h: 160, z: z++ })

  // Shots go in the frame called Shots, or the one most like it, in a row.
  const shotFrame = seed.frames.find((f) => /shot|b-roll|portrait/i.test(f.label)) ?? seed.frames[0]
  const shots = (seed.shots ?? []).map((s, i) => blankShot(i, (shotFrame?.x ?? 0) + 40 + i * (SHOT_W + 30), (shotFrame?.y ?? 0) + 70, z++, s))
  items.push(...shots)

  const ideaFrame = seed.frames[0]
  for (const [i, idea] of (seed.ideas ?? []).entries()) items.push(blankIdea(i, (ideaFrame?.x ?? 0) + 40 + i * (IDEA_W + 30), (ideaFrame?.y ?? 0) + 70, z++, idea))

  // Each script line starts linked to the shot in the same position, so the
  // running time means something from the first minute.
  const script: ScriptRow[] = (seed.script ?? []).map((r, i) => ({ id: newId(), visual: r.visual, audio: r.audio, shotIds: shots[i] ? [shots[i].id] : [] }))
  return { items, script }
}

// ── Tidy up ─────────────────────────────────────────────────────────────
// The canvas is for throwing things down anywhere; this lines them up after.
// Each card belongs to the smallest frame its centre sits in. Inside a frame,
// cards flow into neat rows in roughly the order they were already in (top to
// bottom, left to right), and the frame shrinks or grows to fit them. Frames
// then sit side by side, and anything not in a frame goes in rows below.
// Shots and ideas keep their story order within the slots they take up.

const TIDY_GAP = 30
const FRAME_PAD = 40
const FRAME_TOP = 70
const FRAME_GAP = 80
const FRAMES_ROW_MAX = 3600

function centreInside(item: PlanItem, frame: PlanItem) {
  const cx = item.x + item.w / 2
  const cy = item.y + item.h / 2
  return cx >= frame.x && cx <= frame.x + frame.w && cy >= frame.y && cy <= frame.y + frame.h
}

// Top to bottom in loose bands, then left to right: how you'd read the board.
function readingOrder<T extends PlanItem>(list: T[], band: number): T[] {
  const sorted = [...list].sort((a, b) => Math.round((a.y + a.h / 2) / band) - Math.round((b.y + b.h / 2) / band) || a.x - b.x)
  // Shots (and ideas) keep their story order, in the slots they'd have had.
  for (const type of ['shot', 'idea'] as const) {
    const slots = sorted.map((it, i) => (it.type === type ? i : -1)).filter((i) => i >= 0)
    const inOrder = slots.map((i) => sorted[i]).sort((a, b) => ('order' in a && 'order' in b ? a.order - b.order : 0))
    slots.forEach((slot, k) => { sorted[slot] = inOrder[k] })
  }
  return sorted
}

// Rows no wider than about the square root of the cards' total area, so a
// group comes out roughly landscape rather than one long line.
function flow(list: PlanItem[]) {
  const pos = new Map<string, { x: number; y: number }>()
  if (!list.length) return { pos, w: 0, h: 0 }
  const area = list.reduce((t, i) => t + (i.w + TIDY_GAP) * (i.h + TIDY_GAP), 0)
  const widest = Math.max(...list.map((i) => i.w))
  const maxW = Math.max(widest, Math.min(3000, Math.sqrt(area) * 1.5))
  let x = 0, y = 0, rowH = 0, w = 0
  for (const it of list) {
    if (x > 0 && x + it.w > maxW) { x = 0; y += rowH + TIDY_GAP; rowH = 0 }
    pos.set(it.id, { x, y })
    x += it.w + TIDY_GAP
    rowH = Math.max(rowH, it.h)
    w = Math.max(w, x - TIDY_GAP)
  }
  return { pos, w, h: y + rowH }
}

export function tidyLayout(items: PlanItem[], grid = 20): PlanItem[] {
  if (!items.length) return items
  const snap = (v: number) => Math.round(v / grid) * grid
  const frames = items.filter((i) => i.type === 'frame')
  const cards = items.filter((i) => i.type !== 'frame')
  const band = Math.max(120, median(cards.map((c) => c.h)) * 0.6)

  const owner = new Map<string, string | null>()
  for (const c of cards) {
    let best: PlanItem | null = null
    for (const f of frames) if (centreInside(c, f) && (!best || f.w * f.h < best.w * best.h)) best = f
    owner.set(c.id, best?.id ?? null)
  }

  const out = new Map<string, PlanItem>()
  const originX = snap(Math.min(...items.map((i) => i.x)))
  const originY = snap(Math.min(...items.map((i) => i.y)))

  // Frames first: size each to its contents, then place them in rows.
  let fx = originX, fy = originY, rowH = 0
  for (const f of readingOrder(frames, 300)) {
    const inner = readingOrder(cards.filter((c) => owner.get(c.id) === f.id), band)
    const { pos, w, h } = flow(inner)
    const fw = inner.length ? snap(Math.max(300, w + FRAME_PAD * 2)) : f.w
    const fh = inner.length ? snap(Math.max(200, h + FRAME_TOP + FRAME_PAD)) : f.h
    if (fx > originX && fx - originX + fw > FRAMES_ROW_MAX) { fx = originX; fy += rowH + FRAME_GAP; rowH = 0 }
    out.set(f.id, { ...f, x: fx, y: fy, w: fw, h: fh })
    for (const c of inner) { const p = pos.get(c.id)!; out.set(c.id, { ...c, x: snap(fx + FRAME_PAD + p.x), y: snap(fy + FRAME_TOP + p.y) }) }
    fx += fw + FRAME_GAP
    rowH = Math.max(rowH, fh)
  }

  // Loose cards: below the frames, or where the board starts if there are none.
  const loose = readingOrder(cards.filter((c) => !owner.get(c.id)), band)
  const { pos } = flow(loose)
  const ly = frames.length ? fy + rowH + FRAME_GAP : originY
  for (const c of loose) { const p = pos.get(c.id)!; out.set(c.id, { ...c, x: snap(originX + p.x), y: snap(ly + p.y) }) }

  return items.map((i) => out.get(i.id) ?? i)
}

function median(ns: number[]) {
  if (!ns.length) return 200
  const s = [...ns].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}
