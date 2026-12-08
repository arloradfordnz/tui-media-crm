'use client'
/* eslint-disable @next/next/no-img-element -- R2 signed URLs and other sites' thumbnails; next/image would re-host every one */

import { useState } from 'react'
import { ArrowDown, ArrowUp, Check, ImageIcon, MapPin, Plus } from 'lucide-react'
import type { PlanDoc, ShotItem } from '@/lib/planning'
import { SHOT_SIZES, formatDuration, shotsInOrder } from '@/lib/planning'
import type { BoardAsset } from '../upload'
import type { UpdateFn } from './PlanCanvas'

type Sort = 'story' | 'location' | 'setup'

// The shot list, built from the shot cards. Story order is how the film runs;
// by location (then setup) is how you actually shoot it, so you aren't
// walking back across a site for one insert. Ticks are saved on their own so
// the list works on a phone on set while the laptop has the board open.
// Clicking a row opens its details (size, lens, movement, audio, notes),
// which the canvas card deliberately leaves out.
export default function ShotListView({ doc, update, assets, shotDone, onToggleDone, onSelect, selectedId, numbers, onAddShot, details }: {
  doc: PlanDoc
  update: UpdateFn
  assets: Record<string, BoardAsset>
  shotDone: Record<string, string>
  onToggleDone: (id: string, done: boolean) => void
  onSelect: (id: string) => void
  selectedId: string | null
  numbers: Map<string, number>
  onAddShot: () => void
  details: (shot: ShotItem) => React.ReactNode
}) {
  const [sort, setSort] = useState<Sort>('story')
  const story = shotsInOrder(doc)
  const sizeRank = new Map(SHOT_SIZES.map((s, i) => [s.value, i]))
  const sorted = sort === 'story' ? story : [...story].sort((a, b) => {
    const la = (a.location || '~').toLowerCase()
    const lb = (b.location || '~').toLowerCase()
    if (sort === 'location' && la !== lb) return la < lb ? -1 : 1
    // Same place: group by lens, then shot size, so a setup is shot together.
    const lens = (a.lens || '').localeCompare(b.lens || '')
    if (lens) return lens
    return (sizeRank.get(a.shotSize) ?? 99) - (sizeRank.get(b.shotSize) ?? 99) || a.order - b.order
  })
  const done = story.filter((s) => shotDone[s.id]).length

  function move(shot: ShotItem, dir: -1 | 1) {
    const i = story.findIndex((s) => s.id === shot.id)
    const other = story[i + dir]
    if (!other) return
    update((d) => ({ ...d, items: d.items.map((it) => (it.id === shot.id ? { ...it, order: other.order } : it.id === other.id ? { ...it, order: shot.order } : it)) as PlanDoc['items'] }))
  }

  // Location headings: shown above the first shot of each place.
  const heads = new Set(sorted.filter((s, i) => sort === 'location' && (i === 0 || (sorted[i - 1].location || '') !== (s.location || ''))).map((s) => s.id))
  return (
    <div className="pl-doc-view">
      <div className="pl-doc-head">
        <div>
          <h2 className="pl-doc-title">Shot list</h2>
          <p className="pl-hint">{done} of {story.length} shot{story.length === 1 ? '' : 's'} done · {formatDuration(story.reduce((t, s) => t + (Number(s.duration) || 0), 0))} on screen</p>
        </div>
        <div className="pl-seg" role="group" aria-label="Order">
          <button type="button" className={sort === 'story' ? 'is-on' : ''} onClick={() => setSort('story')}>Story order</button>
          <button type="button" className={sort === 'location' ? 'is-on' : ''} onClick={() => setSort('location')}>By location</button>
          <button type="button" className={sort === 'setup' ? 'is-on' : ''} onClick={() => setSort('setup')}>By setup</button>
        </div>
      </div>

      {story.length > 0 && <div className="pl-progress"><div style={{ width: `${(done / story.length) * 100}%` }} /></div>}

      <div className="pl-shotlist">
        {sorted.map((s) => {
          const group = s.location || 'No location set'
          const head = heads.has(s.id)
          const isDone = !!shotDone[s.id]
          const frame = s.frameAssetId ? assets[s.frameAssetId]?.url : null
          return (
            <div key={s.id}>
              {head && <div className="pl-shot-group"><MapPin className="w-3.5 h-3.5" /> {group}</div>}
              <div className={`pl-shot-row${isDone ? ' is-done' : ''}${selectedId === s.id ? ' is-selected' : ''}`} onClick={() => onSelect(s.id)}>
                <button type="button" className={`pl-tick${isDone ? ' is-on' : ''}`} aria-label={isDone ? 'Mark not shot' : 'Mark shot'} onClick={(e) => { e.stopPropagation(); onToggleDone(s.id, !isDone) }}>
                  {isDone && <Check className="w-4 h-4" />}
                </button>
                <span className="pl-shot-row-no">{numbers.get(s.id)}</span>
                <div className="pl-shot-row-thumb">{frame ? <img src={frame} alt="" /> : <ImageIcon className="w-4 h-4" />}</div>
                <div className="pl-shot-row-main">
                  <div className="pl-shot-row-title">{s.title || <span className="pl-placeholder">Untitled shot</span>}</div>
                  <div className="pl-shot-row-tags">
                    <span>{s.shotSize}</span>
                    {s.movement && <span>{s.movement}</span>}
                    {s.lens && <span>{s.lens}</span>}
                    <span>{formatDuration(s.duration)}</span>
                    {s.location && sort !== 'location' && <span className="pl-shot-row-loc">{s.location}</span>}
                  </div>
                  {(s.audio || s.notes) && <div className="pl-shot-row-notes">{s.audio && <>♪ {s.audio}{s.notes ? ' · ' : ''}</>}{s.notes}</div>}
                </div>
                {sort === 'story' && (
                  <span className="pl-shot-row-ctl" onClick={(e) => e.stopPropagation()}>
                    <button type="button" className="pl-icon-btn" aria-label="Earlier" disabled={s.id === story[0].id} onClick={() => move(s, -1)}><ArrowUp className="w-3.5 h-3.5" /></button>
                    <button type="button" className="pl-icon-btn" aria-label="Later" disabled={s.id === story[story.length - 1].id} onClick={() => move(s, 1)}><ArrowDown className="w-3.5 h-3.5" /></button>
                  </span>
                )}
              </div>
              {selectedId === s.id && details(s)}
            </div>
          )
        })}
      </div>
      <button type="button" className="pl-btn" onClick={onAddShot}><Plus className="w-4 h-4" /> Add a shot</button>
    </div>
  )
}
