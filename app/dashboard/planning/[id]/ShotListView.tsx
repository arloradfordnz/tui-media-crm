'use client'
/* eslint-disable @next/next/no-img-element -- R2 signed URLs; next/image would re-host every one */

import { ArrowDown, ArrowUp, Check, ImageIcon, Plus } from 'lucide-react'
import type { PlanDoc, ShotItem } from '@/lib/planning'
import { shotsInOrder } from '@/lib/planning'
import type { BoardAsset } from '../upload'
import type { UpdateFn } from './PlanCanvas'

// The shots as a checklist to tick off on the day. Ticks save on their own, so
// it works on a phone on set while the laptop has the board open. Click a row
// for its picture, location and notes; that's all a shot carries here.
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
  const shots = shotsInOrder(doc)
  const done = shots.filter((s) => shotDone[s.id]).length

  function move(shot: ShotItem, dir: -1 | 1) {
    const i = shots.findIndex((s) => s.id === shot.id)
    const other = shots[i + dir]
    if (!other) return
    update((d) => ({ ...d, items: d.items.map((it) => (it.id === shot.id ? { ...it, order: other.order } : it.id === other.id ? { ...it, order: shot.order } : it)) as PlanDoc['items'] }))
  }

  return (
    <div className="pl-doc-view">
      <div className="pl-doc-head">
        <div>
          <h2 className="pl-doc-title">Shots</h2>
          <p className="pl-hint">{shots.length ? `${done} of ${shots.length} done` : 'Add shot cards on the canvas, or here.'}</p>
        </div>
      </div>

      {shots.length > 0 && <div className="pl-progress"><div style={{ width: `${(done / shots.length) * 100}%` }} /></div>}

      <div className="pl-shotlist">
        {shots.map((s, i) => {
          const isDone = !!shotDone[s.id]
          const frame = s.frameAssetId ? assets[s.frameAssetId]?.url : null
          return (
            <div key={s.id}>
              <div className={`pl-shot-row${isDone ? ' is-done' : ''}${selectedId === s.id ? ' is-selected' : ''}`} onClick={() => onSelect(s.id)}>
                <button type="button" className={`pl-tick${isDone ? ' is-on' : ''}`} aria-label={isDone ? 'Mark not shot' : 'Mark shot'} onClick={(e) => { e.stopPropagation(); onToggleDone(s.id, !isDone) }}>
                  {isDone && <Check className="w-4 h-4" />}
                </button>
                <span className="pl-shot-row-no">{numbers.get(s.id)}</span>
                <div className="pl-shot-row-thumb">{frame ? <img src={frame} alt="" /> : <ImageIcon className="w-4 h-4" />}</div>
                <div className="pl-shot-row-main">
                  <div className="pl-shot-row-title">{s.title || <span className="pl-placeholder">Untitled shot</span>}</div>
                  {(s.location || s.notes) && <div className="pl-shot-row-notes">{[s.location, s.notes].filter(Boolean).join(' · ')}</div>}
                </div>
                <span className="pl-shot-row-ctl" onClick={(e) => e.stopPropagation()}>
                  <button type="button" className="pl-icon-btn" aria-label="Earlier" disabled={i === 0} onClick={() => move(s, -1)}><ArrowUp className="w-3.5 h-3.5" /></button>
                  <button type="button" className="pl-icon-btn" aria-label="Later" disabled={i === shots.length - 1} onClick={() => move(s, 1)}><ArrowDown className="w-3.5 h-3.5" /></button>
                </span>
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
