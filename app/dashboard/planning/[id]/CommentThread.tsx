'use client'

import { useState } from 'react'
import { Send } from 'lucide-react'
import type { PlanComment } from './types'

const when = (iso: string) => new Date(iso).toLocaleString('en-NZ', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Pacific/Auckland' })

// What the client said about a card or the board, and Arlo's replies, which
// show in their portal under their comment.
export default function CommentThread({ comments, onReply, empty, clientName }: { comments: PlanComment[]; onReply: (body: string) => Promise<void>; empty?: string; clientName?: string }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  async function send() {
    if (!text.trim()) return
    setBusy(true)
    try { await onReply(text.trim()); setText('') } finally { setBusy(false) }
  }
  return (
    <div className="pl-comments">
      <span className="pl-label">Comments</span>
      {comments.length === 0 && empty && <p className="pl-hint">{empty}</p>}
      {comments.map((c) => (
        <div key={c.id} className={`pl-comment is-${c.author}`}>
          <div className="pl-comment-head">{c.author === 'arlo' ? 'You' : clientName || 'Client'} · {when(c.createdAt)}</div>
          <div className="pl-comment-body">{c.body}</div>
        </div>
      ))}
      <div className="pl-reply">
        <textarea className="pl-input" rows={2} placeholder={comments.length ? 'Reply' : 'Leave a note for the client'} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send() }} />
        <button type="button" className="pl-icon-btn" disabled={busy || !text.trim()} onClick={send} aria-label="Send"><Send className="w-4 h-4" /></button>
      </div>
    </div>
  )
}
