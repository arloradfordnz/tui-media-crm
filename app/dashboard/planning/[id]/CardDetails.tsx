'use client'
/* eslint-disable @next/next/no-img-element -- R2 signed URLs and other sites' thumbnails; next/image would re-host every one */

import { useId, useRef, useState } from 'react'
import { ImageIcon, Upload } from 'lucide-react'
import type { PlanItem, ShotItem, IdeaItem, PlanComment } from './types'
import { SHOT_SIZES, MOVEMENTS, IDEA_FORMATS, formatDuration, parseDuration } from '@/lib/planning'
import type { BoardAsset } from '../upload'
import type { UpdateFn } from './PlanCanvas'
import CommentThread from './CommentThread'

// The full details of a shot or an idea: size, lens, movement, length,
// audio, location and notes for a shot; format, hook and reference for an
// idea; and the client's comments. These open under a row in the shot list or
// the ideas list. The canvas keeps only a picture and a line, so throwing
// ideas around there never means filling in a form.

type Props = {
  item: ShotItem | IdeaItem
  assets: Record<string, BoardAsset>
  update: UpdateFn
  onUploadFor: (itemId: string, field: 'frameAssetId' | 'assetId', file: File) => void
  locations: string[]
  comments: PlanComment[]
  onReply: (itemId: string | null, body: string) => Promise<void>
}

export default function CardDetails({ item, assets, update, onUploadFor, locations, comments, onReply }: Props) {
  function set(key: string, value: unknown, coalesce = true) {
    update((d) => ({ ...d, items: d.items.map((i) => (i.id === item.id ? ({ ...i, [key]: value } as PlanItem) : i)) }), coalesce ? { coalesce: `${key}:${item.id}` } : undefined)
  }
  return (
    <div className="pl-details" onClick={(e) => e.stopPropagation()}>
      {item.type === 'shot'
        ? <ShotFields shot={item} assets={assets} set={set} onUpload={(f) => onUploadFor(item.id, 'frameAssetId', f)} locations={locations} />
        : <IdeaFields idea={item} assets={assets} set={set} onUpload={(f) => onUploadFor(item.id, 'assetId', f)} />}
      <CommentThread comments={comments} onReply={(body) => onReply(item.id, body)} empty="No comments from the client on this one." />
    </div>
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
