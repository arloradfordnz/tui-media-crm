'use client'
/* eslint-disable @next/next/no-img-element -- R2 signed URLs and other sites' thumbnails; next/image would re-host every one */

import { useId, useRef, useState } from 'react'
import { ExternalLink, ImageIcon, Palette, Trash2, Upload, X, Copy, ArrowUp, ArrowDown } from 'lucide-react'
import type { PlanItem, ShotItem, IdeaItem, PlanComment } from './types'
import { SHOT_SIZES, MOVEMENTS, IDEA_FORMATS, NOTE_COLORS, FRAME_COLORS, formatDuration, parseDuration, linkWithStart } from '@/lib/planning'
import type { BoardAsset } from '../upload'
import type { UpdateFn } from './PlanCanvas'
import CommentThread from './CommentThread'

// The panel beside the canvas (a sheet on a phone) for whatever is selected.
// Every field writes straight into the document; typing coalesces into one
// undo step per field rather than one per key.

type Props = {
  item: PlanItem
  assets: Record<string, BoardAsset>
  update: UpdateFn
  onClose: () => void
  onDelete: () => void
  onDuplicate: () => void
  onUploadFor: (itemId: string, field: 'frameAssetId' | 'assetId', file: File) => void
  onMakePalette: (item: PlanItem) => void
  onBringFront: (dir: 1 | -1) => void
  shotNumber?: number
  locations: string[]
  comments: PlanComment[]
  onReply: (itemId: string | null, body: string) => Promise<void>
}

export default function PlanInspector({ item, assets, update, onClose, onDelete, onDuplicate, onUploadFor, onMakePalette, onBringFront, shotNumber, locations, comments, onReply }: Props) {
  function set<K extends string>(key: K, value: unknown, coalesce = true) {
    update((d) => ({ ...d, items: d.items.map((i) => (i.id === item.id ? ({ ...i, [key]: value } as PlanItem) : i)) }), coalesce ? { coalesce: `${key}:${item.id}` } : undefined)
  }

  const title = { note: 'Note', text: 'Text', image: 'Image', link: 'Reference link', palette: 'Colour palette', frame: 'Frame', shot: `Shot ${shotNumber ?? ''}`, idea: 'Idea' }[item.type]

  return (
    <aside className="pl-inspector" aria-label="Selected card">
      <div className="pl-insp-head">
        <span className="pl-insp-title">{title}</span>
        <div className="pl-insp-actions">
          <button type="button" className="pl-icon-btn" title="Bring forward" onClick={() => onBringFront(1)}><ArrowUp className="w-4 h-4" /></button>
          <button type="button" className="pl-icon-btn" title="Send backward" onClick={() => onBringFront(-1)}><ArrowDown className="w-4 h-4" /></button>
          <button type="button" className="pl-icon-btn" title="Duplicate (⌘D)" onClick={onDuplicate}><Copy className="w-4 h-4" /></button>
          <button type="button" className="pl-icon-btn is-danger" title="Delete" onClick={onDelete}><Trash2 className="w-4 h-4" /></button>
          <button type="button" className="pl-icon-btn" title="Close" onClick={onClose}><X className="w-4 h-4" /></button>
        </div>
      </div>

      <div className="pl-insp-body">
        {item.type === 'note' && (
          <>
            <Area label="Text" value={item.text} onChange={(v) => set('text', v)} rows={5} />
            <Swatches label="Colour" colors={NOTE_COLORS} value={item.color} onChange={(c) => set('color', c, false)} />
          </>
        )}

        {item.type === 'text' && (
          <>
            <Area label="Text" value={item.text} onChange={(v) => set('text', v)} rows={3} />
            <div className="pl-field">
              <span className="pl-label">Size</span>
              <div className="pl-seg">
                {[16, 24, 36, 56, 80].map((s) => (
                  <button key={s} type="button" className={item.size === s ? 'is-on' : ''} onClick={() => set('size', s, false)}>{s}</button>
                ))}
              </div>
            </div>
          </>
        )}

        {item.type === 'image' && (
          <>
            <Input label="Caption" value={item.caption ?? ''} onChange={(v) => set('caption', v)} />
            <button type="button" className="pl-btn" onClick={() => onMakePalette(item)}><Palette className="w-4 h-4" /> Pull out its colours</button>
            {assets[item.assetId]?.url && <a className="pl-btn" href={assets[item.assetId].url!} target="_blank" rel="noreferrer"><ExternalLink className="w-4 h-4" /> Open full size</a>}
          </>
        )}

        {item.type === 'link' && (
          <>
            <Input label="Link" value={item.url} onChange={(v) => set('url', v)} />
            <Input label="Title" value={item.title} onChange={(v) => set('title', v)} />
            <DurationInput label="Starts at" hint="For a video reference: the moment to watch from." value={item.start ?? 0} onChange={(s) => set('start', s || null)} />
            <Area label="Why it's here" value={item.note ?? ''} onChange={(v) => set('note', v)} rows={3} />
            <a className="pl-btn" href={linkWithStart(item.url, item.start)} target="_blank" rel="noreferrer"><ExternalLink className="w-4 h-4" /> Open{item.start ? ` at ${formatDuration(item.start)}` : ''}</a>
          </>
        )}

        {item.type === 'palette' && (
          <>
            <Input label="Label" value={item.label ?? ''} onChange={(v) => set('label', v)} />
            <div className="pl-field">
              <span className="pl-label">Colours</span>
              <div className="pl-palette-edit">
                {item.colors.map((c, i) => (
                  <label key={i} className="pl-palette-chip" style={{ background: c }}>
                    <input type="color" value={c} onChange={(e) => set('colors', item.colors.map((x, j) => (j === i ? e.target.value.toUpperCase() : x)))} />
                    <button type="button" aria-label="Remove colour" onClick={(e) => { e.preventDefault(); set('colors', item.colors.filter((_, j) => j !== i), false) }}><X className="w-3 h-3" /></button>
                  </label>
                ))}
                <button type="button" className="pl-palette-add" onClick={() => set('colors', [...item.colors, '#8996B2'], false)}>+</button>
              </div>
            </div>
          </>
        )}

        {item.type === 'frame' && (
          <>
            <Input label="Label" value={item.label} onChange={(v) => set('label', v)} />
            <Swatches label="Colour" colors={FRAME_COLORS} value={item.color} onChange={(c) => set('color', c, false)} />
            <p className="pl-hint">Moving a frame moves everything inside it.</p>
          </>
        )}

        {item.type === 'shot' && <ShotFields shot={item} assets={assets} set={set} onUpload={(f) => onUploadFor(item.id, 'frameAssetId', f)} locations={locations} />}
        {item.type === 'idea' && <IdeaFields idea={item} assets={assets} set={set} onUpload={(f) => onUploadFor(item.id, 'assetId', f)} />}

        {(item.type === 'shot' || item.type === 'idea') && (
          <CommentThread comments={comments} onReply={(body) => onReply(item.id, body)} empty="No comments from the client on this one." />
        )}
      </div>
    </aside>
  )
}

function ShotFields({ shot, assets, set, onUpload, locations }: { shot: ShotItem; assets: Record<string, BoardAsset>; set: (k: string, v: unknown, c?: boolean) => void; onUpload: (f: File) => void; locations: string[] }) {
  return (
    <>
      <FramePicker assetUrl={shot.frameAssetId ? assets[shot.frameAssetId]?.url ?? null : null} assets={assets} onPick={(id) => set('frameAssetId', id, false)} onUpload={onUpload} />
      <Input label="What's in it" value={shot.title} onChange={(v) => set('title', v)} />
      <div className="pl-grid2">
        <Select label="Shot size" value={shot.shotSize} options={SHOT_SIZES.map((s) => ({ value: s.value, label: `${s.value} · ${s.label}` }))} onChange={(v) => set('shotSize', v, false)} />
        <Select label="Movement" value={shot.movement} options={MOVEMENTS.map((m) => ({ value: m, label: m }))} onChange={(v) => set('movement', v, false)} />
        <Input label="Lens" value={shot.lens} placeholder="35mm" onChange={(v) => set('lens', v)} />
        <DurationInput label="Length" value={shot.duration} onChange={(s) => set('duration', s)} />
      </div>
      <Input label="Audio / voiceover" value={shot.audio} onChange={(v) => set('audio', v)} />
      <Input label="Location" value={shot.location} onChange={(v) => set('location', v)} list={locations} />
      <Area label="Notes" value={shot.notes} onChange={(v) => set('notes', v)} rows={3} />
    </>
  )
}

function IdeaFields({ idea, assets, set, onUpload }: { idea: IdeaItem; assets: Record<string, BoardAsset>; set: (k: string, v: unknown, c?: boolean) => void; onUpload: (f: File) => void }) {
  return (
    <>
      <Input label="Idea" value={idea.title} onChange={(v) => set('title', v)} />
      <Select label="Format" value={idea.format} options={IDEA_FORMATS.map((f) => ({ value: f, label: f }))} onChange={(v) => set('format', v, false)} />
      <Input label="Hook" value={idea.hook} placeholder="The first line, or the first three seconds" onChange={(v) => set('hook', v)} />
      <Area label="What we'd film" value={idea.notes} onChange={(v) => set('notes', v)} rows={4} />
      <Input label="Reference link" value={idea.refUrl ?? ''} placeholder="https://" onChange={(v) => set('refUrl', v)} />
      <FramePicker label="Picture" assetUrl={idea.assetId ? assets[idea.assetId]?.url ?? null : null} assets={assets} onPick={(id) => set('assetId', id, false)} onUpload={onUpload} />
    </>
  )
}

function FramePicker({ label = 'Frame', assetUrl, assets, onPick, onUpload }: { label?: string; assetUrl: string | null; assets: Record<string, BoardAsset>; onPick: (id: string | null) => void; onUpload: (f: File) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [choosing, setChoosing] = useState(false)
  const all = Object.values(assets).filter((a) => a.url)
  return (
    <div className="pl-field">
      <span className="pl-label">{label}</span>
      <div className="pl-frame-pick">
        {assetUrl ? <img src={assetUrl} alt="" /> : <div className="pl-frame-empty"><ImageIcon className="w-5 h-5" /></div>}
        <div className="pl-frame-pick-actions">
          <button type="button" className="pl-btn" onClick={() => input.current?.click()}><Upload className="w-4 h-4" /> Upload</button>
          {all.length > 0 && <button type="button" className="pl-btn" onClick={() => setChoosing((v) => !v)}>From this board</button>}
          {assetUrl && <button type="button" className="pl-btn" onClick={() => onPick(null)}>Remove</button>}
        </div>
      </div>
      {choosing && (
        <div className="pl-asset-grid">
          {all.map((a) => (
            <button key={a.id} type="button" onClick={() => { onPick(a.id); setChoosing(false) }}><img src={a.url!} alt={a.name} /></button>
          ))}
        </div>
      )}
      <input ref={input} type="file" accept="image/*,.heic,.heif" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) onUpload(f); e.target.value = '' }} />
    </div>
  )
}

function Input({ label, value, onChange, placeholder, list }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; list?: string[] }) {
  const id = useId()
  return (
    <label className="pl-field">
      <span className="pl-label">{label}</span>
      <input className="pl-input" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} list={list?.length ? `${id}-list` : undefined} />
      {list?.length ? <datalist id={`${id}-list`}>{list.map((l) => <option key={l} value={l} />)}</datalist> : null}
    </label>
  )
}

function Area({ label, value, onChange, rows = 3 }: { label: string; value: string; onChange: (v: string) => void; rows?: number }) {
  return (
    <label className="pl-field">
      <span className="pl-label">{label}</span>
      <textarea className="pl-input" rows={rows} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  )
}

function Select({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) {
  return (
    <label className="pl-field">
      <span className="pl-label">{label}</span>
      <select className="pl-input" value={value} onChange={(e) => onChange(e.target.value)}>
        {!options.some((o) => o.value === value) && <option value={value}>{value || '—'}</option>}
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  )
}

// Typed as "1:20", "80" or "1m 20s"; shown back as m:ss once you leave it.
export function DurationInput({ label, value, onChange, hint }: { label: string; value: number; onChange: (s: number) => void; hint?: string }) {
  const [text, setText] = useState<string | null>(null)
  return (
    <label className="pl-field">
      <span className="pl-label">{label}</span>
      <input
        className="pl-input"
        inputMode="numeric"
        value={text ?? formatDuration(value)}
        onFocus={(e) => { setText(formatDuration(value)); e.target.select() }}
        onChange={(e) => { setText(e.target.value); const s = parseDuration(e.target.value); if (s !== null) onChange(s) }}
        onBlur={() => setText(null)}
      />
      {hint && <span className="pl-hint">{hint}</span>}
    </label>
  )
}

function Swatches({ label, colors, value, onChange }: { label: string; colors: string[]; value: string; onChange: (c: string) => void }) {
  return (
    <div className="pl-field">
      <span className="pl-label">{label}</span>
      <div className="pl-swatch-row">
        {colors.map((c) => (
          <button key={c} type="button" className={`pl-swatch-btn${c === value ? ' is-on' : ''}`} style={{ background: c }} onClick={() => onChange(c)} aria-label={c} />
        ))}
      </div>
    </div>
  )
}
