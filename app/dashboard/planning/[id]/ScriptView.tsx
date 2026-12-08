'use client'

import { ArrowDown, ArrowUp, Plus, Trash2, X } from 'lucide-react'
import type { PlanDoc, ScriptRow, ShotItem } from '@/lib/planning'
import { formatDuration, newId, runningTime, scriptTimings, shotsInOrder } from '@/lib/planning'
import type { UpdateFn } from './PlanCanvas'

// The two-column script: what's seen beside what's heard. Each line links to
// the shot cards that cover it, so its length is those shots' lengths and the
// running time adds itself up. Lines are rows of the board document; the
// shots are the same cards that sit on the canvas.
export default function ScriptView({ doc, update, onSelectShot, numbers }: { doc: PlanDoc; update: UpdateFn; onSelectShot: (id: string) => void; numbers: Map<string, number> }) {
  const shots = shotsInOrder(doc)
  const byId = new Map(shots.map((s) => [s.id, s]))
  const timings = new Map(scriptTimings(doc).map((t) => [t.id, t]))
  const used = new Set(doc.script.flatMap((r) => r.shotIds))
  const unused = shots.filter((s) => !used.has(s.id))
  const scripted = [...used].reduce((t, id) => t + (Number(byId.get(id)?.duration) || 0), 0)

  function setRow(id: string, patch: Partial<ScriptRow>, coalesce?: string) {
    update((d) => ({ ...d, script: d.script.map((r) => (r.id === id ? { ...r, ...patch } : r)) }), coalesce ? { coalesce } : undefined)
  }
  function move(i: number, dir: -1 | 1) {
    update((d) => {
      const s = [...d.script]
      const j = i + dir
      if (j < 0 || j >= s.length) return d
      ;[s[i], s[j]] = [s[j], s[i]]
      return { ...d, script: s }
    })
  }
  function addRow() {
    update((d) => ({ ...d, script: [...d.script, { id: newId(), visual: '', audio: '', shotIds: [] }] }))
  }

  return (
    <div className="pl-doc-view">
      <div className="pl-doc-head">
        <div>
          <h2 className="pl-doc-title">Script</h2>
          <p className="pl-hint">On screen on the left, heard on the right. Link each line to its shots and the timings add up.</p>
        </div>
        <div className="pl-runtime">
          <span className="pl-runtime-figure">{formatDuration(runningTime(doc))}</span>
          <span className="pl-hint">running time, {shots.length} shot{shots.length === 1 ? '' : 's'}{scripted !== runningTime(doc) ? ` (${formatDuration(scripted)} scripted)` : ''}</span>
        </div>
      </div>

      <div className="pl-script">
        <div className="pl-script-row pl-script-headrow">
          <span>#</span><span>On screen</span><span>Heard</span><span>Shots</span><span>Time</span><span />
        </div>
        {doc.script.map((row, i) => {
          const t = timings.get(row.id)
          return (
            <div key={row.id} className="pl-script-row">
              <span className="pl-script-no">{i + 1}</span>
              <textarea className="pl-input pl-script-cell" placeholder="What we see" value={row.visual} rows={2} onChange={(e) => setRow(row.id, { visual: e.target.value }, `sv:${row.id}`)} />
              <textarea className="pl-input pl-script-cell" placeholder="Voiceover, dialogue, music" value={row.audio} rows={2} onChange={(e) => setRow(row.id, { audio: e.target.value }, `sa:${row.id}`)} />
              <div className="pl-script-shots">
                {row.shotIds.map((id) => {
                  const s = byId.get(id)
                  if (!s) return null
                  return (
                    <span key={id} className="pl-chip">
                      <button type="button" onClick={() => onSelectShot(id)} title={s.title}>{numbers.get(id)}. {s.title || s.shotSize}</button>
                      <button type="button" aria-label="Unlink" onClick={() => setRow(row.id, { shotIds: row.shotIds.filter((x) => x !== id) })}><X className="w-3 h-3" /></button>
                    </span>
                  )
                })}
                <ShotAdder shots={shots} numbers={numbers} exclude={row.shotIds} onAdd={(id) => setRow(row.id, { shotIds: [...row.shotIds, id] })} />
              </div>
              <span className="pl-script-time">{t && t.length ? <>{formatDuration(t.start)}<small>+{formatDuration(t.length)}</small></> : '—'}</span>
              <span className="pl-script-ctl">
                <button type="button" className="pl-icon-btn" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="w-3.5 h-3.5" /></button>
                <button type="button" className="pl-icon-btn" aria-label="Move down" disabled={i === doc.script.length - 1} onClick={() => move(i, 1)}><ArrowDown className="w-3.5 h-3.5" /></button>
                <button type="button" className="pl-icon-btn is-danger" aria-label="Delete line" onClick={() => update((d) => ({ ...d, script: d.script.filter((r) => r.id !== row.id) }))}><Trash2 className="w-3.5 h-3.5" /></button>
              </span>
            </div>
          )
        })}
      </div>
      <button type="button" className="pl-btn" onClick={addRow}><Plus className="w-4 h-4" /> Add a line</button>

      {unused.length > 0 && (
        <p className="pl-hint" style={{ marginTop: 16 }}>
          Not in the script yet: {unused.map((s) => `${numbers.get(s.id)}. ${s.title || s.shotSize}`).join(', ')}
        </p>
      )}
    </div>
  )
}

function ShotAdder({ shots, numbers, exclude, onAdd }: { shots: ShotItem[]; numbers: Map<string, number>; exclude: string[]; onAdd: (id: string) => void }) {
  const options = shots.filter((s) => !exclude.includes(s.id))
  if (!options.length) return null
  return (
    <select className="pl-chip-add" value="" onChange={(e) => { if (e.target.value) onAdd(e.target.value) }} aria-label="Link a shot">
      <option value="">+ shot</option>
      {options.map((s) => <option key={s.id} value={s.id}>{numbers.get(s.id)}. {s.title || s.shotSize}</option>)}
    </select>
  )
}
