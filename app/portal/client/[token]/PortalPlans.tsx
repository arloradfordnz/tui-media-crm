'use client'
/* eslint-disable @next/next/no-img-element -- R2 signed URLs and other sites' thumbnails; next/image would re-host every one */

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Check, ExternalLink, ImageIcon, MessageSquare, Play } from 'lucide-react'
import { approvePlan, commentOnPlan, setIdeaApproval } from '@/app/actions/planning-portal'
import { formatDuration, linkWithStart } from '@/lib/planning'
import type { PortalPlan } from '@/lib/portal-plans'
import './portal-plans.css'

type Comment = PortalPlan['comments'][number]

const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-NZ', { day: 'numeric', month: 'long', timeZone: 'Pacific/Auckland' })

// Planning boards Arlo has shared: a storyboard to approve, or a month of
// ideas to approve one by one. Read-only apart from the approvals and comments.
export default function PortalPlans({ plans, portalToken, ownerName }: { plans: PortalPlan[]; portalToken: string; ownerName: string }) {
  return (
    <div className="pp-list">
      {plans.map((p) => (p.kind === 'ideas'
        ? <IdeasPlan key={p.id} plan={p} portalToken={portalToken} ownerName={ownerName} />
        : <FilmPlan key={p.id} plan={p} portalToken={portalToken} ownerName={ownerName} />))}
    </div>
  )
}

function useComments(plan: PortalPlan) {
  const [comments, setComments] = useState<Comment[]>(plan.comments)
  return [comments, (c: Comment) => setComments((l) => [...l, c])] as const
}

function FilmPlan({ plan, portalToken, ownerName }: { plan: PortalPlan; portalToken: string; ownerName: string }) {
  const router = useRouter()
  const [tab, setTab] = useState<'story' | 'script' | 'mood'>('story')
  const [approval, setApproval] = useState(plan.approval)
  const [comments, addComment] = useComments(plan)
  const [pending, start] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const hasMood = plan.mood.length > 0 || plan.palettes.length > 0 || plan.links.length > 0

  function approve() {
    setError(null)
    start(async () => {
      const r = await approvePlan(plan.id, portalToken)
      if ('error' in r) setError(r.error)
      else { setApproval('approved'); router.refresh() }
    })
  }

  return (
    <article className="pp-plan">
      <header className="pp-head">
        <div>
          <h3 className="pp-title">{plan.title}</h3>
          <p className="pp-sub">{plan.shots.length} shot{plan.shots.length === 1 ? '' : 's'}{plan.runningTime ? ` · about ${formatDuration(plan.runningTime)} long` : ''}</p>
        </div>
        <Status approval={approval} at={plan.approvedAt} />
      </header>

      <div className="pp-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'story'} className={tab === 'story' ? 'is-on' : ''} onClick={() => setTab('story')}>Storyboard</button>
        {plan.script.length > 0 && <button type="button" role="tab" aria-selected={tab === 'script'} className={tab === 'script' ? 'is-on' : ''} onClick={() => setTab('script')}>Script</button>}
        {hasMood && <button type="button" role="tab" aria-selected={tab === 'mood'} className={tab === 'mood' ? 'is-on' : ''} onClick={() => setTab('mood')}>Look and feel</button>}
      </div>

      {tab === 'story' && (
        <div className="pp-shots">
          {plan.shots.map((s) => (
            <div key={s.id} className="pp-shot">
              <div className="pp-shot-frame">
                {s.frame ? <img src={s.frame} alt="" loading="lazy" /> : <ImageIcon className="w-5 h-5" />}
                <span className="pp-shot-no">{s.number}</span>
              </div>
              <div className="pp-shot-body">
                <div className="pp-shot-title">{s.title || s.size}</div>
                <div className="pp-shot-meta">{[s.size, s.movement, formatDuration(s.duration)].filter(Boolean).join(' · ')}</div>
                {s.audio && <div className="pp-shot-audio">♪ {s.audio}</div>}
                {s.location && <div className="pp-shot-meta">{s.location}</div>}
              </div>
            </div>
          ))}
          {plan.shots.length === 0 && <p className="pp-sub">No shots on this one yet.</p>}
        </div>
      )}

      {tab === 'script' && (
        <div className="pp-script">
          <div className="pp-script-row pp-script-head"><span>Time</span><span>On screen</span><span>What you hear</span></div>
          {plan.script.map((r) => (
            <div key={r.id} className="pp-script-row">
              <span className="pp-script-time">{formatDuration(r.start)}{r.shots.length ? <small>Shot {r.shots.join(', ')}</small> : null}</span>
              <span>{r.visual}</span>
              <span className="pp-script-audio">{r.audio}</span>
            </div>
          ))}
        </div>
      )}

      {tab === 'mood' && (
        <div className="pp-mood">
          {plan.mood.length > 0 && (
            <div className="pp-mood-grid">
              {plan.mood.map((m) => (
                <figure key={m.id}><img src={m.url!} alt={m.caption} loading="lazy" />{m.caption && <figcaption>{m.caption}</figcaption>}</figure>
              ))}
            </div>
          )}
          {plan.palettes.map((p) => (
            <div key={p.id} className="pp-palette">
              {p.colors.map((c, i) => <span key={i} style={{ background: c }} title={c} />)}
              {p.label && <em>{p.label}</em>}
            </div>
          ))}
          {plan.links.length > 0 && (
            <div className="pp-links">
              {plan.links.map((l) => (
                <a key={l.id} href={linkWithStart(l.url, l.start)} target="_blank" rel="noreferrer" className="pp-ref">
                  <span className="pp-ref-thumb">{l.thumb ? <img src={l.thumb} alt="" referrerPolicy="no-referrer" loading="lazy" /> : <ExternalLink className="w-4 h-4" />}{l.start ? <span className="pp-ref-start"><Play className="w-3 h-3" /> {formatDuration(l.start)}</span> : null}</span>
                  <span className="pp-ref-text"><span className="pp-ref-provider">{l.provider}</span><span className="pp-ref-title">{l.title}</span>{l.note && <span className="pp-sub">{l.note}</span>}</span>
                </a>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="pp-actions">
        {approval !== 'approved' && (
          <button type="button" className="pp-btn is-primary" disabled={pending} onClick={approve}><Check className="w-4 h-4" /> {pending ? 'Approving…' : 'Approve the storyboard'}</button>
        )}
        {error && <p className="pp-error">{error}</p>}
      </div>
      <Comments
        boardId={plan.id}
        itemId={null}
        portalToken={portalToken}
        ownerName={ownerName}
        comments={comments.filter((c) => !c.itemId)}
        onAdded={(c, changes) => { addComment(c); if (changes) setApproval('changes') }}
        allowChanges={approval !== 'changes'}
        placeholder="Anything you'd change, add or take out?"
      />
    </article>
  )
}

function IdeasPlan({ plan, portalToken, ownerName }: { plan: PortalPlan; portalToken: string; ownerName: string }) {
  const router = useRouter()
  const [status, setStatus] = useState<Record<string, 'approved' | 'changes' | null>>(() => Object.fromEntries(plan.ideas.map((i) => [i.id, i.status as 'approved' | 'changes' | null])))
  const [comments, addComment] = useComments(plan)
  const [pending, start] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const approvedCount = plan.ideas.filter((i) => status[i.id] === 'approved').length
  const allApproved = plan.ideas.length > 0 && approvedCount === plan.ideas.length

  function toggle(id: string) {
    const next = status[id] !== 'approved'
    setStatus((s) => ({ ...s, [id]: next ? 'approved' : null }))
    setError(null)
    start(async () => {
      const r = await setIdeaApproval(plan.id, id, next, portalToken)
      if ('error' in r) { setError(r.error); setStatus((s) => ({ ...s, [id]: next ? null : 'approved' })) }
      else router.refresh()
    })
  }
  function approveAll() {
    setError(null)
    start(async () => {
      const r = await approvePlan(plan.id, portalToken)
      if ('error' in r) setError(r.error)
      else { setStatus(Object.fromEntries(plan.ideas.map((i) => [i.id, 'approved' as const]))); router.refresh() }
    })
  }

  return (
    <article className="pp-plan">
      <header className="pp-head">
        <div>
          <h3 className="pp-title">{plan.title}</h3>
          <p className="pp-sub">{plan.ideas.length} idea{plan.ideas.length === 1 ? '' : 's'} · {approvedCount} approved. Approve the ones you like, or tell us what you&apos;d change.</p>
        </div>
        {allApproved ? <Status approval="approved" at={plan.approvedAt} /> : (
          <button type="button" className="pp-btn" disabled={pending} onClick={approveAll}><Check className="w-4 h-4" /> Approve all</button>
        )}
      </header>
      {error && <p className="pp-error">{error}</p>}

      <div className="pp-ideas">
        {plan.ideas.map((idea) => {
          const st = status[idea.id]
          const mine = comments.filter((c) => c.itemId === idea.id)
          return (
            <div key={idea.id} className={`pp-idea${st === 'approved' ? ' is-approved' : ''}`}>
              {idea.image && <div className="pp-idea-img"><img src={idea.image} alt="" loading="lazy" /></div>}
              <div className="pp-idea-body">
                <div className="pp-idea-top">
                  <span className="pp-idea-format">{idea.format}</span>
                  {st === 'approved' && <span className="pp-pill is-approved"><Check className="w-3 h-3" /> Approved</span>}
                  {st === 'changes' && <span className="pp-pill is-changes">Changes asked</span>}
                </div>
                <div className="pp-idea-title">{idea.title}</div>
                {idea.hook && <div className="pp-idea-hook">“{idea.hook}”</div>}
                {idea.notes && <div className="pp-idea-notes">{idea.notes}</div>}
                {idea.refUrl && <a className="pp-inline-link" href={idea.refUrl} target="_blank" rel="noreferrer"><ExternalLink className="w-3 h-3" /> See the reference</a>}
                <div className="pp-idea-actions">
                  <button type="button" className={`pp-btn${st === 'approved' ? ' is-on' : ' is-primary'}`} disabled={pending} onClick={() => toggle(idea.id)}>
                    <Check className="w-4 h-4" /> {st === 'approved' ? 'Approved' : 'Approve'}
                  </button>
                </div>
                <Comments
                  compact
                  boardId={plan.id}
                  itemId={idea.id}
                  portalToken={portalToken}
                  ownerName={ownerName}
                  comments={mine}
                  onAdded={(c, changes) => { addComment(c); if (changes) setStatus((s) => ({ ...s, [idea.id]: 'changes' })) }}
                  allowChanges
                  placeholder="What would you change?"
                />
              </div>
            </div>
          )
        })}
      </div>

      <Comments
        boardId={plan.id}
        itemId={null}
        portalToken={portalToken}
        ownerName={ownerName}
        comments={comments.filter((c) => !c.itemId)}
        onAdded={(c) => addComment(c)}
        placeholder="Anything else for this month? Something on, something you'd like to push?"
      />
    </article>
  )
}

function Status({ approval, at }: { approval: 'approved' | 'changes' | null; at: string | null }) {
  if (approval === 'approved') return <span className="pp-pill is-approved"><Check className="w-3 h-3" /> Approved{at ? ` ${shortDate(at)}` : ''}</span>
  if (approval === 'changes') return <span className="pp-pill is-changes">Changes asked for</span>
  return <span className="pp-pill">Waiting on you</span>
}

function Comments({ boardId, itemId, portalToken, ownerName, comments, onAdded, allowChanges, placeholder, compact }: {
  boardId: string
  itemId: string | null
  portalToken: string
  ownerName: string
  comments: Comment[]
  onAdded: (c: Comment, changes: boolean) => void
  allowChanges?: boolean
  placeholder: string
  compact?: boolean
}) {
  const [open, setOpen] = useState(!compact)
  const [text, setText] = useState('')
  const [pending, start] = useTransition()
  const [error, setError] = useState<string | null>(null)

  function send(changes: boolean) {
    if (!text.trim()) return
    setError(null)
    start(async () => {
      const r = await commentOnPlan(boardId, itemId, text, changes, portalToken)
      if ('error' in r) { setError(r.error); return }
      if (r.comment) onAdded(r.comment, changes)
      setText('')
      if (compact) setOpen(false)
    })
  }

  return (
    <div className={`pp-comments${compact ? ' is-compact' : ''}`}>
      {comments.map((c) => (
        <div key={c.id} className={`pp-comment is-${c.author}`}>
          <span className="pp-comment-who">{c.author === 'arlo' ? ownerName : 'You'}</span>
          <span className="pp-comment-body">{c.body}</span>
        </div>
      ))}
      {!open ? (
        <button type="button" className="pp-text-btn" onClick={() => setOpen(true)}><MessageSquare className="w-3.5 h-3.5" /> {comments.length ? 'Reply' : 'Suggest a change'}</button>
      ) : (
        <div className="pp-compose">
          <textarea rows={compact ? 2 : 3} value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} />
          <div className="pp-compose-actions">
            {allowChanges && <button type="button" className="pp-btn" disabled={pending || !text.trim()} onClick={() => send(true)}>Ask for changes</button>}
            <button type="button" className={`pp-btn${allowChanges ? '' : ' is-primary'}`} disabled={pending || !text.trim()} onClick={() => send(false)}>{pending ? 'Sending…' : 'Send comment'}</button>
            {compact && <button type="button" className="pp-text-btn" onClick={() => { setOpen(false); setText('') }}>Cancel</button>}
          </div>
          {error && <p className="pp-error">{error}</p>}
        </div>
      )}
    </div>
  )
}
