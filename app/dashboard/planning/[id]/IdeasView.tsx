'use client'
/* eslint-disable @next/next/no-img-element -- R2 signed URLs and other sites' thumbnails; next/image would re-host every one */

import { ArrowDown, ArrowUp, ExternalLink, ImageIcon, Plus } from 'lucide-react'
import type { PlanDoc, IdeaItem, IdeaStatus } from '@/lib/planning'
import { ideasInOrder } from '@/lib/planning'
import type { BoardAsset } from '../upload'
import type { UpdateFn } from './PlanCanvas'
import type { PlanComment } from './types'

// The month's ideas as a list, in the order the client sees them, with where
// each one stands with the client.
export default function IdeasView({ doc, update, assets, ideaStatus, comments, onSelect, selectedId, onAddIdea, details }: {
  doc: PlanDoc
  update: UpdateFn
  assets: Record<string, BoardAsset>
  ideaStatus: Record<string, IdeaStatus>
  comments: PlanComment[]
  onSelect: (id: string) => void
  selectedId: string | null
  onAddIdea: () => void
  details: (idea: IdeaItem) => React.ReactNode
}) {
  const ideas = ideasInOrder(doc)
  const approved = ideas.filter((i) => ideaStatus[i.id]?.status === 'approved').length

  function move(idea: IdeaItem, dir: -1 | 1) {
    const i = ideas.findIndex((x) => x.id === idea.id)
    const other = ideas[i + dir]
    if (!other) return
    update((d) => ({ ...d, items: d.items.map((it) => (it.id === idea.id ? { ...it, order: other.order } : it.id === other.id ? { ...it, order: idea.order } : it)) as PlanDoc['items'] }))
  }

  return (
    <div className="pl-doc-view">
      <div className="pl-doc-head">
        <div>
          <h2 className="pl-doc-title">Ideas</h2>
          <p className="pl-hint">{ideas.length} idea{ideas.length === 1 ? '' : 's'} · {approved} approved by the client</p>
        </div>
      </div>
      <div className="pl-idea-list">
        {ideas.map((idea, i) => {
          const st = ideaStatus[idea.id]
          const n = comments.filter((c) => c.itemId === idea.id).length
          const img = idea.assetId ? assets[idea.assetId]?.url : null
          return (
            <div key={idea.id}>
            <div className={`pl-idea-row${selectedId === idea.id ? ' is-selected' : ''}`} onClick={() => onSelect(idea.id)}>
              <div className="pl-idea-row-img">{img ? <img src={img} alt="" /> : <ImageIcon className="w-4 h-4" />}</div>
              <div className="pl-idea-row-main">
                <div className="pl-idea-top">
                  <span className="pl-idea-format">{idea.format}</span>
                  {st && <span className={`pl-idea-status is-${st.status}`}>{st.status === 'approved' ? 'Approved' : 'Changes asked'}</span>}
                  {n > 0 && <span className="pl-hint">{n} comment{n === 1 ? '' : 's'}</span>}
                </div>
                <div className="pl-idea-title">{idea.title || <span className="pl-placeholder">New idea</span>}</div>
                {idea.hook && <div className="pl-idea-hook">“{idea.hook}”</div>}
                {idea.notes && <div className="pl-idea-notes">{idea.notes}</div>}
                {idea.refUrl && <a className="pl-link-inline" href={idea.refUrl} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}><ExternalLink className="w-3 h-3" /> Reference</a>}
              </div>
              <span className="pl-shot-row-ctl" onClick={(e) => e.stopPropagation()}>
                <button type="button" className="pl-icon-btn" aria-label="Earlier" disabled={i === 0} onClick={() => move(idea, -1)}><ArrowUp className="w-3.5 h-3.5" /></button>
                <button type="button" className="pl-icon-btn" aria-label="Later" disabled={i === ideas.length - 1} onClick={() => move(idea, 1)}><ArrowDown className="w-3.5 h-3.5" /></button>
              </span>
            </div>
            {selectedId === idea.id && details(idea)}
            </div>
          )
        })}
      </div>
      <button type="button" className="pl-btn" onClick={onAddIdea}><Plus className="w-4 h-4" /> Add an idea</button>
    </div>
  )
}
