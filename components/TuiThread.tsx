'use client'

import { useState, useRef, useEffect, useCallback, useSyncExternalStore } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowUp, X, Clock, ExternalLink, Check, AlertTriangle, ShieldAlert, Search, ListChecks, Send, ChevronDown, Paperclip, Play, FileText, ImageIcon, Upload } from 'lucide-react'
import Image from 'next/image'
import Link from 'next/link'
import type { ThreadMessage } from '@/lib/tui/thread'
import { nzToday } from '@/lib/tui/day'
import { decodeEvents, type AskQuestion } from '@/lib/tui/receipts'
import AskSheet, { formatAnswers } from './AskSheet'
import { renderMarkdown } from './chat-markup'
import InvoiceCard from './InvoiceCard'
import type { InvoicePreview } from '@/lib/tui/invoice-preview'
import { formatBytes, formatDuration, type AttachmentKind, type ChatAttachment } from '@/lib/tui/attachments'
import { stageFiles, composerItems, removeStaged, clearComposer, settleForSend, toChatAttachment, rememberedFrames, getStaged, useAttachmentStore, type Staged } from '@/lib/tui/attachment-client'

// The one Tui surface. Before this component there were two — an AiChat widget
// behind ⌘K with its own empty in-memory history, and a TuiPanel on the home
// screen seeded from the Telegram thread — so the same assistant answered
// differently depending on which box you typed into, and anything you asked
// via ⌘K was invisible to Telegram and to the next page load.
//
// There is now one component with three mounts, and two behaviours:
//
//  - **/dashboard/tui and the ⌘K overlay** read and write sms_messages, the
//    same table the Telegram brain uses, so those two and Telegram are
//    genuinely one continuous conversation.
//  - **The Today panel** now reads and writes the same thread as the
//    Assistant page (November 2026), so the two always match. The `ephemeral`
//    option below still exists for a box that should start empty and log
//    nothing, but nothing uses it at the moment.
//
// Every mount survives navigation. A client component unmounts when you leave
// the route, so the panel used to lose a conversation the moment you clicked
// through to the job it was about, and the two shared mounts came back with
// the words but without their receipts or their approve buttons. State is
// mirrored into sessionStorage instead: it outlives a route change and a hard
// reload, it is per tab, and it is gone when the tab closes, which is exactly
// the lifetime a scratch pad should have.
//
// A turn also survives navigation, not just the words. The conversation lives
// in a module-level store (liveStore, below), not in component state: a route
// change unmounts this component but not the module, so a reply that is still
// streaming keeps writing into the store while Arlo is on another page, and
// whichever mount is showing that conversation picks it up live. It used to
// write into an unmounted component's state, where it went nowhere, and the
// next mount restored an empty "Thinking" bubble from mid-turn.

type Receipt = { id: string; name?: string; label: string; state: 'running' | 'done' | 'failed'; detail?: string }
type LinkOut = { path: string; label: string }
type Confirm = { fingerprint: string; action: string; tone?: 'go' | 'danger' }

type Ask = { id: string; questions: AskQuestion[]; answered?: boolean }

/** A file sent with a message: what the model was told, plus a thumbnail. */
type MsgFile = Omit<ChatAttachment, 'frames'> & { localId?: string; thumb?: string }

type Message = {
  role: 'user' | 'assistant'
  content: string
  receipts?: Receipt[]
  links?: LinkOut[]
  confirms?: Confirm[]
  /** Questions Tui asked with tap-to-answer options (ask_arlo). */
  ask?: Ask
  /** Xero invoices as they stand after this turn, drawn as cards. */
  invoices?: InvoicePreview[]
  /** Files Arlo dropped in with this message. */
  files?: MsgFile[]
}

export type TuiVariant = 'panel' | 'page' | 'overlay'

const SUGGESTIONS = [
  'What needs attention today?',
  'Who owes me money?',
  "What's on this week?",
  'Which jobs are in review?',
]

// How much history to send back to the model per turn — enough for continuity,
// bounded so the payload stays small and the turn stays fast.
const HISTORY_CAP = 20

// "/clear" on its own, in any case, starts the conversation again.
const isClear = (text: string) => text.trim().toLowerCase() === '/clear'

// Per-tab conversation memory. Two keys, because the two behaviours are two
// conversations: the shared thread (the Tui AI page and the ⌘K overlay, which
// Telegram also writes into) and the dashboard scratch pad. sessionStorage,
// not localStorage, so closing the tab is still a clean slate.
const STORE_PREFIX = 'tui-thread:'
// Bounded: receipts make a message fat and sessionStorage throws when it fills.
// Only the tail is worth keeping anyway.
const STORE_CAP = 60

// Stamped with the NZ day, so a tab left open overnight starts fresh like the
// server thread does. A copy from another day (or the old unstamped format) is
// ignored.
function readStore(key: string): Message[] | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.sessionStorage.getItem(STORE_PREFIX + key)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || Array.isArray(parsed) || parsed.day !== nzToday()) return null
    return Array.isArray(parsed.messages) && parsed.messages.length > 0 ? (parsed.messages as Message[]) : null
  } catch {
    return null
  }
}

function writeStore(key: string, messages: Message[]) {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.setItem(STORE_PREFIX + key, JSON.stringify({ day: nzToday(), messages: messages.slice(-STORE_CAP) }))
  } catch {
    // Quota, or a browser with storage switched off. Losing the mirror is not
    // worth taking the chat down for.
  }
}

// Collapse consecutive same-role messages into one. The thread can hold
// several assistant bubbles in a row now, and the Messages API requires the
// roles to alternate.
type OutMessage = { role: 'user' | 'assistant'; content: string; files?: MsgFile[] }
function mergeRoles(msgs: Message[]): OutMessage[] {
  const out: OutMessage[] = []
  for (const m of msgs) {
    // A turn that only asked questions has no prose, but the model still needs
    // to see what it asked, or the tapped answers arrive with no context.
    const asked = m.ask
      ? m.ask.questions.map((q) => `${q.question} (options: ${q.options.map((o) => o.label).join(' / ')})`).join('\n')
      : ''
    const content = [m.content.trim(), asked].filter(Boolean).join('\n\n')
    const files = m.role === 'user' && m.files?.length ? m.files : undefined
    if (!content && !files) continue
    const last = out[out.length - 1]
    if (last && last.role === m.role) {
      last.content = [last.content, content].filter(Boolean).join('\n\n')
      if (files) last.files = [...(last.files ?? []), ...files]
    } else out.push({ role: m.role, content, ...(files ? { files } : {}) })
  }
  return out
}

// Pictures cost request size (Vercel stops a request at 4.5 MB), so they go
// newest first until the budget is spent: everything Arlo just dropped in,
// then the files from the last couple of exchanges so a follow-up question
// about them still has something to look at. Older files are named only.
const PICTURE_CHARS = 3_400_000
const PICTURE_COUNT = 60
const PICTURE_RECENT = 6
function withPictures(history: OutMessage[], fresh: Map<string, ChatAttachment>) {
  let chars = PICTURE_CHARS
  let count = PICTURE_COUNT
  const out = history.map((m) => ({ role: m.role, content: m.content, attachments: undefined as ChatAttachment[] | undefined }))
  for (let i = history.length - 1; i >= 0; i--) {
    const files = history[i].files
    if (!files?.length) continue
    const recent = history.length - i <= PICTURE_RECENT
    out[i].attachments = files.map((f) => {
      const { localId: _l, thumb: _t, ...meta } = f
      void _l; void _t
      const frames = recent ? (fresh.get(f.id)?.frames ?? rememberedFrames(f.id)) : undefined
      const size = (frames ?? []).reduce((n, fr) => n + fr.data.length, 0)
      if (frames?.length && size <= chars && frames.length <= count) {
        chars -= size
        count -= frames.length
        return { ...meta, frames }
      }
      return meta
    })
  }
  return out
}

function toMessages(thread: ThreadMessage[]): Message[] {
  return thread.map((m) => ({
    role: m.direction === 'inbound' ? ('user' as const) : ('assistant' as const),
    content: m.body,
  }))
}

// ── The live conversations ───────────────────────────────────────────────
// One per store key, for the life of the tab's JS (client-side navigation
// keeps it). Every write is mirrored to sessionStorage so a hard reload still
// gets the words back.
// queued: what Arlo sent while a turn was still running. It waits here and
// goes out as one message the moment the turn ends, so he never has to sit
// watching the dots before typing the next thing.
type Live = { messages: Message[]; loading: boolean; queued?: string[]; day?: string }
const liveState = new Map<string, Live>()
const liveListeners = new Map<string, Set<() => void>>()

function liveSet(key: string, patch: Partial<Live>) {
  const next = { ...(liveState.get(key) ?? { messages: [], loading: false }), ...patch, day: nzToday() }
  liveState.set(key, next)
  if (patch.messages) writeStore(key, next.messages)
  liveListeners.get(key)?.forEach((l) => l())
}

function liveSubscribe(key: string, listener: () => void) {
  let set = liveListeners.get(key)
  if (!set) liveListeners.set(key, (set = new Set()))
  set.add(listener)
  return () => { set.delete(listener) }
}

// A saved copy from before a hard reload can end mid-turn: the request died
// with the page. Steps still spinning are marked unconfirmed, and an empty
// placeholder bubble is dropped rather than left "Thinking" forever.
function settleSaved(saved: Message[]): Message[] {
  const out = saved.map((m) =>
    m.receipts?.some((r) => r.state === 'running')
      ? { ...m, receipts: m.receipts.map((r) => (r.state === 'running' ? { ...r, state: 'failed' as const, detail: 'not confirmed, check the record' } : r)) }
      : m
  )
  const last = out[out.length - 1]
  if (last && last.role === 'assistant' && !last.content.trim() && !last.receipts?.length && !last.ask && !last.confirms?.length) out.pop()
  return out
}

export default function TuiThread({
  initialThread,
  variant = 'panel',
  ephemeral = false,
  fill = false,
}: {
  // Server-rendered mounts pass the thread straight in. The overlay has no
  // server parent, so it passes nothing and fetches it on mount instead.
  initialThread?: ThreadMessage[]
  variant?: TuiVariant
  /**
   * Keep this conversation out of the shared Telegram thread entirely: start
   * empty, and tell the server not to log either side of it. Used by the
   * dashboard panel.
   */
  ephemeral?: boolean
  /**
   * Stretch to whatever the parent gives it instead of the panel's default
   * 420px. The dashboard uses this to run the chat down the full height of
   * its column — a composer that stops halfway down the screen reads as a
   * widget you glance at rather than something you type into.
   */
  fill?: boolean
}) {
  const [input, setInput] = useState('')
  const [hasChatted, setHasChatted] = useState(false)
  // The ask_arlo popup that is open, by its tool-call id.
  const [openAsk, setOpenAsk] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const router = useRouter()
  // Files: re-render as uploads move, and show the drop overlay while files
  // are dragged over the chat (a counter, because dragleave fires for every
  // child the pointer crosses).
  useAttachmentStore()
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)

  // An ephemeral mount is seeded by definition — with nothing.
  const seeded = ephemeral || initialThread !== undefined
  const storeKey = ephemeral ? 'panel' : 'shared'

  // What the server rendered. Also the hydration snapshot, so the first client
  // render matches the server's markup exactly.
  const [seed] = useState<Live>(() => ({ messages: toMessages(initialThread ?? []), loading: false }))

  // The live conversation for this key. Created on first client read from the
  // tab's saved copy when that is at least as long as the server's seed
  // (it is the same messages plus the receipts, links and pending approvals
  // the server thread cannot carry), else from the seed. A genuinely longer
  // server thread (something said on Telegram since) wins instead.
  const getSnapshot = useCallback((): Live => {
    let live = liveState.get(storeKey)
    // A conversation from yesterday, still held by a tab left open overnight.
    if (live && !live.loading && live.day && live.day !== nzToday()) live = undefined
    if (!live) {
      const saved = readStore(storeKey)
      const settled = saved ? settleSaved(saved) : null
      live = { messages: settled && settled.length >= seed.messages.length ? settled : seed.messages, loading: false, day: nzToday() }
      liveState.set(storeKey, live)
    }
    return live
  }, [storeKey, seed])
  const subscribe = useCallback((l: () => void) => liveSubscribe(storeKey, l), [storeKey])
  const live = useSyncExternalStore(subscribe, getSnapshot, () => seed)
  const { messages, loading } = live
  const queued = live.queued ?? []

  // Writes go to the store, never to this component, so a turn that is still
  // streaming after a route change lands where the next mount can see it.
  function setMessages(next: Message[] | ((prev: Message[]) => Message[])) {
    const prev = getSnapshot().messages
    liveSet(storeKey, { messages: typeof next === 'function' ? next(prev) : next })
  }
  function setLoading(value: boolean) {
    liveSet(storeKey, { loading: value })
  }

  // A conversation already alive in this tab is newer than the server's copy,
  // unless the server has strictly more (Telegram), and nothing is mid-turn.
  useEffect(() => {
    const current = getSnapshot()
    if (!current.loading && seed.messages.length > current.messages.length) liveSet(storeKey, { messages: seed.messages })
  }, [getSnapshot, seed, storeKey])

  // Overlay-only: pull the shared thread once so ⌘K opens mid-conversation
  // rather than on a blank slate.
  useEffect(() => {
    if (seeded) return
    let cancelled = false
    fetch('/api/ai/thread')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data?.thread) return
        const fetched = toMessages(data.thread)
        setMessages((prev) => (fetched.length > prev.length ? fetched : prev))
      })
      .catch(() => { /* an empty thread is a fine fallback */ })
    return () => { cancelled = true }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seeded])

  // Stay glued to the bottom of the thread. Scrolling only when `messages`
  // changed was not enough: receipts resolving, the thinking dots collapsing,
  // a confirm card or link chips appearing and fonts settling all change the
  // height AFTER that effect ran, which left the newest text just below the
  // fold. A MutationObserver re-pins on every one of those, and it stands down
  // while Arlo has deliberately scrolled up to read something older.
  const stickRef = useRef(true)
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    let frame = 0
    const pin = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (stickRef.current) el.scrollTop = el.scrollHeight
      })
    }
    const onScroll = () => {
      stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    const mo = new MutationObserver(pin)
    mo.observe(el, { childList: true, subtree: true, characterData: true, attributes: true })
    pin()
    return () => {
      cancelAnimationFrame(frame)
      el.removeEventListener('scroll', onScroll)
      mo.disconnect()
    }
  }, [])

  useEffect(() => {
    // A new message from Arlo always jumps to the bottom, even if he had
    // scrolled up before typing.
    if (messages[messages.length - 1]?.role === 'user') stickRef.current = true
    const el = scrollRef.current
    if (el && stickRef.current) el.scrollTop = el.scrollHeight
  }, [messages])

  // The turn has ended (finished, failed, or stopped on a question or a
  // Confirm card): send whatever was queued, as one message. Whatever Arlo is
  // typing right now stays in the box.
  const queuedText = queued.join('\n\n')
  useEffect(() => {
    if (loading || !queuedText) return
    const items = getSnapshot().queued ?? []
    liveSet(storeKey, { queued: [] })
    // A /clear typed mid-turn runs once the turn ends; anything queued after
    // it is sent into the fresh conversation, anything before it is dropped.
    const lastClear = items.map((q) => isClear(q)).lastIndexOf(true)
    if (lastClear >= 0) {
      const after = items.slice(lastClear + 1).join('\n\n')
      void clearChat().then(() => { if (after) void sendMessage(after, [], true) })
      return
    }
    void sendMessage(queuedText, [], true)
    // sendMessage is re-created every render; this should only fire when a
    // turn ends with something waiting.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, queuedText, storeKey])

  // Mutate only the in-flight assistant message, which is always the last one.
  function patchLast(fn: (m: Message) => Message) {
    setMessages((prev) => {
      const updated = [...prev]
      updated[updated.length - 1] = fn(updated[updated.length - 1])
      return updated
    })
  }

  // A turn can now span several bubbles (see the segmenting note in
  // sendMessage), so a receipt finishing does not necessarily belong to the
  // last one. Find the message that actually carries that id and patch there.
  function patchReceipt(id: string, fn: (r: Receipt) => Receipt) {
    setMessages((prev) => {
      for (let i = prev.length - 1; i >= 0; i--) {
        const receipts = prev[i].receipts
        if (!receipts?.some((r) => r.id === id)) continue
        const updated = [...prev]
        updated[i] = { ...prev[i], receipts: receipts.map((r) => (r.id === id ? fn(r) : r)) }
        return updated
      }
      return prev
    })
  }

  // A turn that dies mid-stream (the phone dropped signal, Safari suspended
  // the tab, the app went to the background) used to replace the whole bubble
  // with "Something went wrong there. Try again." — wiping the receipts for
  // work that had already saved. Tui once created a client and a job, lost the
  // connection on the final sentence, and told Arlo to try again, which would
  // have made duplicates. Now the bubble keeps everything it already showed,
  // any step still spinning is marked unconfirmed rather than left spinning
  // forever, and the note says plainly whether anything was saved.
  function settleRunningReceipts() {
    setMessages((prev) =>
      prev.map((m) =>
        m.receipts?.some((r) => r.state === 'running')
          ? {
              ...m,
              receipts: m.receipts.map((r) =>
                r.state === 'running' ? { ...r, state: 'failed', detail: 'not confirmed, check the record' } : r
              ),
            }
          : m
      )
    )
  }

  function appendNote(note: string) {
    patchLast((m) => ({ ...m, content: m.content.trim() ? `${m.content.trim()}\n\n${note}` : note }))
  }

  function interruptedNote(saved: boolean) {
    return saved
      ? "Lost the connection before I finished, but the ticked steps above went through. Don't resend it or you'll get doubles."
      : 'Lost the connection before I could finish. Try again.'
  }

  // Sending while Tui is still working queues the message instead of
  // dropping it; it is sent as soon as the current turn finishes.
  function submit(text: string) {
    const t = text.trim()
    const hasFiles = composerItems(storeKey).some((s) => s.status !== 'failed')
    if (!t && !hasFiles) return
    if (isClear(t) && !getSnapshot().loading) {
      setInput('')
      void clearChat()
      return
    }
    if (getSnapshot().loading) {
      // Files stay in the composer and go with the queued message.
      liveSet(storeKey, { queued: [...(getSnapshot().queued ?? []), t || 'See attached.'] })
      setInput('')
      return
    }
    void sendMessage(t)
  }

  // /clear wipes every Tui chat box in this tab and tells the server to start
  // the conversation again from now, so Tui forgets it too.
  async function clearChat() {
    for (const key of ['shared', 'panel']) liveSet(key, { messages: [], queued: [] })
    setOpenAsk(null)
    setHasChatted(false)
    try {
      await fetch('/api/ai/thread', { method: 'DELETE' })
    } catch { /* the screen is already clear; the server resets at midnight anyway */ }
  }

  function unqueue(index: number) {
    liveSet(storeKey, { queued: (getSnapshot().queued ?? []).filter((_, i) => i !== index) })
  }

  async function sendMessage(text: string, approvals: string[] = [], keepInput = false) {
    if (loading) return
    // Whatever is sitting in the composer goes with this message.
    const staged = composerItems(storeKey).filter((s) => s.status !== 'failed')
    if (!text.trim() && !staged.length) return
    if (staged.length || composerItems(storeKey).length) clearComposer(storeKey)

    const toFile = (s: Staged): MsgFile => ({ ...toChatAttachment({ ...s, id: s.id ?? s.localId }, false), localId: s.localId, thumb: s.thumb })
    const userMsg: Message = { role: 'user', content: text.trim(), ...(staged.length ? { files: staged.map(toFile) } : {}) }
    // Anything typed answers (or moves past) any question still open, so its
    // Answer button should not linger above the new turn.
    setOpenAsk(null)
    setMessages((prev) => [
      ...prev.map((m) => (m.ask && !m.ask.answered ? { ...m, ask: { ...m.ask, answered: true } } : m)),
      userMsg,
      { role: 'assistant', content: '' },
    ])
    if (!keepInput) setInput('')
    setLoading(true)
    setHasChatted(true)

    // Files need their server id (a moment) and their pictures (a second or
    // two for a long video) before the message can go. Not the upload: that
    // carries on in the background and only matters for upload_to_portal.
    const fresh = new Map<string, ChatAttachment>()
    let sentMsg = userMsg
    if (staged.length) {
      const settled = (await settleForSend(staged)).filter((s) => s.id && s.status !== 'failed')
      for (const s of settled) fresh.set(s.id!, toChatAttachment(s, true))
      const files = settled.map(toFile)
      sentMsg = { ...userMsg, files }
      const firstLocal = staged[0].localId
      setMessages((prev) => prev.map((m) => (m.role === 'user' && m.files?.[0]?.localId === firstLocal ? { ...m, files } : m)))
    }

    // One turn can be several bubbles here but is one assistant turn to the
    // API, which requires the roles to alternate — so consecutive bubbles are
    // rejoined before they go back out. The placeholder bubble is left off.
    const msgs = getSnapshot().messages
    const before = msgs.slice(0, msgs.length - 2)
    const history = withPictures(mergeRoles([...before, sentMsg].slice(-HISTORY_CAP)), fresh)

    // Pending buffer + rAF-driven typewriter so streamed text reveals smoothly
    // instead of jumping in bursts. Only prose goes through here — receipts and
    // links apply immediately, because a receipt that lags behind the work it
    // describes is worse than no receipt.
    let pending = ''
    let streamDone = false
    let rafId: number | null = null

    // ── One turn, several messages ────────────────────────────────────────
    // Tui used to answer in a single bubble with every receipt stacked above
    // it, so a turn that looked up three things showed nothing at all until
    // the work was finished and then dropped the lot in at once. What it says
    // before it reaches for a tool is a real message ("looking for that job
    // now"), and what it says afterwards is a different one — the answer.
    //
    // So a segment is closed the moment a tool is announced AFTER some text
    // has been written, and the receipts plus everything said after them go
    // into a fresh bubble. Several rounds of tools make several bubbles, in
    // the order the work actually happened.
    let segmentHasText = false

    // Reveal everything still buffered right now. Needed before closing a
    // segment: text already streamed belongs to the bubble it was written
    // into, not the one about to be opened.
    const flushPendingNow = () => {
      if (pending.length === 0) return
      const rest = pending
      pending = ''
      patchLast((m) => ({ ...m, content: m.content + rest }))
    }

    const flushTick = () => {
      if (pending.length === 0) {
        if (streamDone) { rafId = null; return }
        rafId = requestAnimationFrame(flushTick)
        return
      }
      // Reveal a slice proportional to buffer size so big dumps don't lag,
      // but small chunks still animate. Floor of 2 chars/frame ≈ ~120 cps.
      const sliceLen = Math.max(2, Math.ceil(pending.length / 20))
      const emit = pending.slice(0, sliceLen)
      pending = pending.slice(sliceLen)
      patchLast((m) => ({ ...m, content: m.content + emit }))
      rafId = requestAnimationFrame(flushTick)
    }

    rafId = requestAnimationFrame(flushTick)

    // Saved anything this turn? Lives outside the try so the catch can see it.
    let didMutate = false

    function fail(message: string) {
      streamDone = true
      if (rafId !== null) cancelAnimationFrame(rafId)
      // Reveal what had streamed, then add the note under it — never replace.
      if (pending) { const rest = pending; pending = ''; patchLast((m) => ({ ...m, content: m.content + rest })) }
      settleRunningReceipts()
      appendNote(message)
      if (didMutate) router.refresh()
      setLoading(false)
    }

    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: history, approvals, persist: !ephemeral }),
      })

      if (!res.ok) {
        let errorMsg = 'Something went wrong.'
        try {
          const data = await res.json()
          errorMsg = data.error || errorMsg
        } catch { /* not JSON */ }
        fail(`Error: ${errorMsg}`)
        return
      }

      const reader = res.body!.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let failed: string | null = null
      let askId: string | null = null

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const { events, rest } = decodeEvents(buffer)
        buffer = rest

        for (const ev of events) {
          switch (ev.t) {
            case 'text':
              pending += ev.v
              segmentHasText = true
              break
            case 'tool':
              if (segmentHasText) {
                flushPendingNow()
                // A one-liner written just before a tool ("Checking Xero.")
                // is narration the activity line already does, so it is
                // dropped rather than left as a bubble of its own. Anything
                // longer is real text and keeps its bubble.
                setMessages((prev) => {
                  const last = prev[prev.length - 1]
                  const text = last?.content.trim() ?? ''
                  if (last?.role === 'assistant' && text.length <= 90 && !text.includes('\n')) {
                    return [...prev.slice(0, -1), { ...last, content: '' }]
                  }
                  return [...prev, { role: 'assistant', content: '' }]
                })
                segmentHasText = false
              }
              patchLast((m) => ({
                ...m,
                receipts: [...(m.receipts ?? []), { id: ev.id, name: ev.name, label: ev.label, state: 'running' }],
              }))
              break
            case 'tool_done':
              patchReceipt(ev.id, (r) => ({ ...r, state: ev.ok ? 'done' : 'failed', detail: ev.detail }))
              break
            case 'confirm':
              patchLast((m) => ({
                ...m,
                confirms: [...(m.confirms ?? []), { fingerprint: ev.fingerprint, action: ev.action, tone: ev.tone }],
              }))
              break
            case 'invoice': {
              // One card per invoice: a draft edited later in the same turn
              // moves to the newest bubble with its new lines, rather than
              // leaving the stale version above it.
              const inv = ev.invoice
              setMessages((prev) => prev.map((m, idx) => {
                const others = (m.invoices ?? []).filter((x) => x.id !== inv.id)
                return idx === prev.length - 1
                  ? { ...m, invoices: [...others, inv] }
                  : m.invoices ? { ...m, invoices: others } : m
              }))
              break
            }
            case 'link':
              patchLast((m) => ({ ...m, links: [...(m.links ?? []), { path: ev.path, label: ev.label }] }))
              break
            case 'ask':
              patchLast((m) => ({ ...m, ask: { id: ev.id, questions: ev.questions } }))
              askId = ev.id
              break
            case 'mutated':
              // Refresh the moment the write lands rather than waiting for the
              // turn to finish. The page behind this panel is the thing Arlo
              // is looking at, and a job that has already moved should not
              // still read "review" while Tui types a sentence about it.
              // router.refresh() is a no-op on unchanged output, so the
              // occasional second call in one turn costs nothing visible.
              didMutate = true
              router.refresh()
              break
            case 'error':
              failed = ev.v
              break
            case 'done':
              break
          }
        }
      }

      streamDone = true
      if (failed) { fail(failed); return }

      // Let the typewriter drain before releasing the input.
      while (pending.length > 0) {
        await new Promise((r) => setTimeout(r, 16))
      }

      // One more at the end: the mid-turn refresh above can land before a
      // later write in the same turn does.
      if (didMutate) router.refresh()
      // Questions pop straight up once the turn has finished streaming.
      if (askId) setOpenAsk(askId)
    } catch {
      // The server logs every failure it catches, and this one never reaches
      // it: the reply was cut off in transit. Almost always the connection.
      fail(interruptedNote(didMutate))
      return
    }
    setLoading(false)
  }

  // Approving is a fresh turn carrying the fingerprint. The fingerprint is
  // bound to the exact tool arguments server-side, so it can only unlock the
  // action that was actually shown here.
  // Confirming runs the parked action server-side (/api/ai/confirm) rather
  // than posting "Yes — go ahead." into the chat and hoping the model reissues
  // the identical tool call. It did not reliably do that: it would reply
  // "sending it now" as plain text, no tool ran, no receipt appeared, and the
  // invoice was never sent. The fingerprint is bound server-side to the exact
  // arguments Arlo was shown, so this can only ever run what was on the card.
  async function approve(c: Confirm) {
    if (loading) return
    setMessages((prev) => [
      ...prev.map((m) =>
        m.confirms?.some((x) => x.fingerprint === c.fingerprint)
          ? { ...m, confirms: m.confirms.filter((x) => x.fingerprint !== c.fingerprint) }
          : m
      ),
      { role: 'assistant', content: '' },
    ])
    setLoading(true)
    let didMutate = false

    try {
      const res = await fetch('/api/ai/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fingerprint: c.fingerprint }),
      })

      if (!res.ok) {
        let errorMsg = 'That confirmation could not be run.'
        try {
          const data = await res.json()
          errorMsg = data.error || errorMsg
        } catch { /* not JSON */ }
        patchLast(() => ({ role: 'assistant', content: errorMsg }))
        setLoading(false)
        return
      }

      const reader = res.body!.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const { events, rest } = decodeEvents(buffer)
        buffer = rest

        for (const ev of events) {
          switch (ev.t) {
            case 'text':
              patchLast((m) => ({ ...m, content: m.content + ev.v }))
              break
            case 'tool':
              patchLast((m) => ({
                ...m,
                receipts: [...(m.receipts ?? []), { id: ev.id, name: ev.name, label: ev.label, state: 'running' }],
              }))
              break
            case 'tool_done':
              patchReceipt(ev.id, (r) => ({ ...r, state: ev.ok ? 'done' : 'failed', detail: ev.detail }))
              break
            case 'mutated':
              didMutate = true
              router.refresh()
              break
            case 'error':
              settleRunningReceipts()
              appendNote(ev.v)
              break
            case 'done':
              break
          }
        }
      }

      if (didMutate) router.refresh()
    } catch {
      // "Nothing was sent" was a guess, and the wrong one when the connection
      // dropped after the send had already gone out.
      settleRunningReceipts()
      appendNote(
        didMutate
          ? 'Lost the connection, but the ticked step above went through.'
          : "Lost the connection before I heard back, so I can't confirm it ran. Check the record before trying again."
      )
      router.refresh()
    }
    setLoading(false)
  }

  function answerAsk(ask: Ask, answers: string[]) {
    setMessages((prev) => prev.map((m) => (m.ask?.id === ask.id ? { ...m, ask: { ...m.ask, answered: true } } : m)))
    setOpenAsk(null)
    void sendMessage(formatAnswers(ask.questions, answers))
  }

  const openAskData = openAsk ? messages.find((m) => m.ask?.id === openAsk && !m.ask.answered)?.ask : undefined

  function dismiss(c: Confirm) {
    setMessages((prev) =>
      prev.map((m) =>
        m.confirms?.some((x) => x.fingerprint === c.fingerprint)
          ? { ...m, confirms: m.confirms.filter((x) => x.fingerprint !== c.fingerprint) }
          : m
      )
    )
  }

  const staged = composerItems(storeKey)
  const hasDraggedFiles = (e: React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')
  function addFiles(list: FileList | File[] | null | undefined) {
    const files = Array.from(list ?? [])
    if (!files.length) return
    stageFiles(storeKey, files)
    inputRef.current?.focus()
  }

  const containerStyle =
    variant === 'page'
      ? { height: '100%', width: '100%' }
      : variant === 'overlay'
        ? { height: 440, width: 360 }
        : fill
          ? { height: '100%', minHeight: 0 }
          : { height: 420 }

  return (
    <div
      className="tui-shell"
      // Read by the phone rules in globals.css: the Today panel folds down to
      // just its message box until there is a conversation to show.
      data-variant={variant}
      data-empty={messages.length === 0 && staged.length === 0 ? '' : undefined}
      onDragEnter={(e) => {
        if (!hasDraggedFiles(e)) return
        e.preventDefault()
        dragDepth.current++
        setDragging(true)
      }}
      onDragOver={(e) => {
        if (!hasDraggedFiles(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
      }}
      onDragLeave={(e) => {
        if (!hasDraggedFiles(e)) return
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (dragDepth.current === 0) setDragging(false)
      }}
      onDrop={(e) => {
        if (!hasDraggedFiles(e)) return
        e.preventDefault()
        dragDepth.current = 0
        setDragging(false)
        addFiles(e.dataTransfer.files)
      }}
      style={{
        ...containerStyle,
        /* The overlay floats over the page, so it keeps a hairline to separate
           it from whatever is behind. The panel and the page do not float and
           follow the card rules: surface fill, no border, no shadow. */
        ...(variant === 'overlay' ? { border: '1px solid var(--glass-card-border)' } : null),
      }}
    >
      {/* Thread */}
      <div ref={scrollRef} className="tui-scroll flex-1 overflow-y-auto px-5 py-4 space-y-2.5">
        {messages.length === 0 && (
          /* The mark alone. An empty chat is the one place in the app with
             room for it, and it says whose assistant this is faster than a
             sentence does. Dimmed well back so it reads as a watermark behind
             the composer rather than as content waiting to be clicked. */
          <div className="tui-empty">
            <Image
              src="/Logomark_White.svg"
              alt=""
              width={44}
              height={74}
              className="tui-empty-mark"
              aria-hidden="true"
              priority={false}
            />
            <p className="tui-empty-text">
              Ask about your clients, jobs, calendar or money. It can make changes for you too.
            </p>
          </div>
        )}
        {messages.map((m, i) => {
          // One activity line per turn, not one per bubble. A turn that runs
          // tools over several rounds is several assistant bubbles in a row;
          // the line sits at the top of the first and gathers every step from
          // the whole run, so "Thinking" turns into each step's name in place
          // and folds to one tick and count when the turn is over.
          const startsRun = m.role === 'assistant' && messages[i - 1]?.role !== 'assistant'
          let runReceipts: Receipt[] = []
          let runIsLive = false
          if (startsRun) {
            let k = i
            for (; k < messages.length && messages[k].role === 'assistant'; k++) {
              runReceipts = runReceipts.concat(messages[k].receipts ?? [])
            }
            runIsLive = loading && k === messages.length
          }

          // A turn with several rounds of tools is several bubbles, and a link
          // arrives attached to whichever one was open when the tool ran — so
          // "View September Content" used to land mid-turn, above the
          // deliverables still being added and the closing line. Links are
          // what you do once it is all finished, so they gather onto the last
          // bubble of the run of assistant messages.
          const endsRun = m.role === 'assistant' && messages[i + 1]?.role !== 'assistant'
          const runLinks: LinkOut[] = []
          if (endsRun) {
            for (let k = i; k >= 0 && messages[k].role === 'assistant'; k--) {
              for (const l of messages[k].links ?? []) {
                if (!runLinks.some((x) => x.path === l.path)) runLinks.unshift(l)
              }
            }
          }

          return (
            <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
              <div className="max-w-[85%] space-y-1.5">
                {startsRun && (runIsLive || runReceipts.length > 0) && <TuiActivity receipts={runReceipts} live={runIsLive} />}

                {m.files && m.files.length > 0 && (
                  <div className="tui-files">
                    {m.files.map((f, fi) => <SentFile key={f.id + fi} file={f} />)}
                  </div>
                )}

                {m.content && (
                  <div
                    className="rounded-2xl px-3.5 py-2 text-sm"
                    style={{
                      background: m.role === 'user' ? 'var(--accent)' : 'var(--bg-elevated)',
                      color: m.role === 'user' ? 'var(--on-accent)' : 'var(--text-primary)',
                      whiteSpace: 'pre-wrap',
                      borderBottomRightRadius: m.role === 'user' ? 6 : undefined,
                      borderBottomLeftRadius: m.role === 'assistant' ? 6 : undefined,
                    }}
                  >
                    {m.role === 'assistant' ? (
                      <span dangerouslySetInnerHTML={{ __html: renderMarkdown(m.content) || '&#8203;' }} />
                    ) : m.content}
                  </div>
                )}

                {m.ask && (
                  <div className="tui-ask-card">
                    <ListChecks className="tui-ask-icon" aria-hidden="true" />
                    <div className="tui-ask-text">
                      <span className="tui-ask-title">
                        {m.ask.questions.length === 1 ? 'A question for you' : `${m.ask.questions.length} questions for you`}
                      </span>
                      <span className="tui-ask-sub">
                        {m.ask.questions[0].question}
                        {m.ask.questions.length > 1 ? ` and ${m.ask.questions.length - 1} more` : ''}
                      </span>
                    </div>
                    {m.ask.answered ? (
                      <span className="tui-ask-done"><Check className="w-3.5 h-3.5" /> Answered</span>
                    ) : (
                      <button type="button" className="btn-primary btn-sm" disabled={loading} onClick={() => setOpenAsk(m.ask!.id)}>
                        Answer
                      </button>
                    )}
                  </div>
                )}

                {(m.invoices ?? []).map((inv) => (
                  <InvoiceCard key={inv.id} invoice={inv} />
                ))}

                {(m.confirms ?? []).map((c) => {
                  // Green for a forward step (sending an invoice), red for
                  // anything that destroys something.
                  const go = c.tone === 'go'
                  const tone = go ? 'var(--success)' : 'var(--danger)'
                  return (
                    <div
                      key={c.fingerprint}
                      className="rounded-xl px-3.5 py-3 space-y-3"
                      style={{ background: 'var(--bg-elevated)', border: `1px solid ${tone}` }}
                    >
                      <div className="flex gap-2.5 items-start">
                        {go
                          ? <Send className="w-4 h-4 shrink-0 mt-0.5" style={{ color: tone }} />
                          : <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" style={{ color: tone }} />}
                        <p className="text-sm leading-snug" style={{ color: 'var(--text-primary)' }}>{c.action}</p>
                      </div>
                      <div className="flex gap-2">
                        <button
                          onClick={() => approve(c)}
                          disabled={loading}
                          className="px-3.5 py-1.5 rounded-lg text-xs font-semibold"
                          style={{ background: tone, color: 'var(--bg-base)' }}
                        >
                          {go ? 'Send' : 'Confirm'}
                        </button>
                        <button
                          onClick={() => dismiss(c)}
                          className="px-3.5 py-1.5 rounded-lg text-xs"
                          style={{ background: 'transparent', color: 'var(--text-secondary)', border: '1px solid var(--bg-border)' }}
                        >
                          Not now
                        </button>
                      </div>
                    </div>
                  )
                })}

                {runLinks.length > 0 && !loading && (
                  <div className="flex flex-wrap gap-1.5 justify-start">
                    {runLinks.map((link, li) => (
                      <Link
                        key={li}
                        href={link.path}
                        className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium"
                        style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
                      >
                        <ExternalLink className="w-3 h-3" />
                        {link.label}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )
        })}
        {queued.map((q, qi) => (
          <div key={`q${qi}`} className="flex justify-end">
            <div className="max-w-[85%] space-y-1">
              <div
                className="rounded-2xl px-3.5 py-2 text-sm"
                style={{
                  background: 'var(--bg-elevated)',
                  color: 'var(--text-primary)',
                  border: '1px dashed var(--accent)',
                  whiteSpace: 'pre-wrap',
                  borderBottomRightRadius: 6,
                }}
              >
                {q}
              </div>
              <div className="flex items-center justify-end gap-1.5 text-xs" style={{ color: 'var(--text-tertiary)' }}>
                <Clock className="w-3 h-3" />
                <span>Sends when Tui finishes</span>
                <button
                  type="button"
                  onClick={() => unqueue(qi)}
                  className="inline-flex items-center rounded p-0.5"
                  aria-label="Cancel queued message"
                  style={{ color: 'var(--text-tertiary)' }}
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Suggestions are an empty-state affordance, so they only appear on an
          empty thread. Stacked above forty messages of real history they were
          four rows of clutter between the conversation and the composer. */}
      {!hasChatted && messages.length === 0 && (
        <div className="tui-suggestions flex flex-wrap gap-1.5 px-5 pb-3">
          {SUGGESTIONS.map((s) => (
            <button key={s} onClick={() => submit(s)} className="suggestion-chip">
              {s}
            </button>
          ))}
        </div>
      )}

      {/* Composer.
          The send button is sized off the field rather than off the button
          scale. btn-sm is 36px and .field-input is 12px of padding around a
          16px line, so the two never lined up: a round 36px button sat inside
          a 46px field with 5px of dead space above and below it. Both now read
          their height from one variable, so they are the same control height
          by construction. */}
      <div className="tui-composer">
        {staged.length > 0 && (
          <div className="tui-chips">
            {staged.map((it) => (
              <StagedChip key={it.localId} item={it} onRemove={() => removeStaged(storeKey, it.localId)} />
            ))}
          </div>
        )}
        <form onSubmit={(e) => { e.preventDefault(); submit(input) }} className="tui-composer-row">
          <input
            ref={fileRef}
            type="file"
            multiple
            hidden
            onChange={(e) => { addFiles(e.target.files); e.target.value = '' }}
          />
          <button
            type="button"
            className="tui-attach-btn"
            onClick={() => fileRef.current?.click()}
            aria-label="Attach photos, videos or files"
            title="Attach photos, videos or files (or drop them here)"
          >
            <Paperclip className="w-[18px] h-[18px]" />
          </button>
          <input
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onPaste={(e) => {
              if (e.clipboardData?.files?.length) {
                e.preventDefault()
                addFiles(e.clipboardData.files)
              }
            }}
            placeholder={loading ? 'Type your next message...' : staged.length ? 'Say what to do with them...' : 'Ask, or drop in photos and videos...'}
            className="field-input tui-composer-input"
          />
          <button
            type="submit"
            disabled={!input.trim() && !staged.some((x) => x.status !== 'failed')}
            className="btn-primary tui-composer-send"
            aria-label={loading ? 'Queue message' : 'Send'}
          >
            <ArrowUp className="w-4 h-4" />
          </button>
        </form>
      </div>

      {dragging && (
        <div className="tui-drop" aria-hidden="true">
          <Upload className="w-6 h-6" style={{ color: 'var(--accent)' }} />
          <span>Drop to attach</span>
          <span style={{ fontSize: 12, color: 'var(--text-tertiary)' }}>Tui can look at photos and video, or put them in a client&apos;s portal</span>
        </div>
      )}

      {openAskData && (
        <AskSheet
          key={openAskData.id}
          questions={openAskData.questions}
          onSubmit={(answers) => answerAsk(openAskData, answers)}
          onClose={() => setOpenAsk(null)}
        />
      )}
    </div>
  )
}

// What Tui is doing, in one line, in the manner of Claude's own working
// line: three morphing circles, the current step
// (or "Thinking") with light passing through the words, and the seconds
// elapsed once it has been a moment. The words slide over as each new step
// starts. Once every step has finished it folds to a tick and a count, and a
// tap opens the full list, so the evidence is still there without a stack of
// lines in the way. A step that failed keeps the line red until looked at.
function TuiActivity({ receipts, live }: { receipts: Receipt[]; live: boolean }) {
  const [open, setOpen] = useState(false)
  const running = receipts.filter((r) => r.state === 'running')
  const failed = receipts.filter((r) => r.state === 'failed').length
  const current = running[running.length - 1]

  // Between steps, while Tui is still working out what to do next, it goes
  // back to "Thinking" rather than folding early.
  if (live || current) {
    const label = current?.label ?? 'Thinking'
    return (
      <div className="tui-activity" role="status" aria-live="polite">
        <TuiDots />
        <span className="tui-activity-text">
          <span key={label} className="tui-activity-swap tui-live-label" data-text={`${label}…`}>{label}…</span>
        </span>
        <TuiElapsed />
      </div>
    )
  }

  const summary = failed
    ? `${failed} of ${receipts.length} didn't go through`
    : `${receipts.length} step${receipts.length === 1 ? '' : 's'}`
  return (
    <div>
      <button
        type="button"
        className={`tui-activity tui-activity--done${failed ? ' tui-activity--failed' : ''}`}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        {failed ? <AlertTriangle className="w-3 h-3 shrink-0" /> : <Check className="w-3 h-3 shrink-0 tui-check-pop" />}
        <span className="tui-activity-text">{summary}</span>
        <ChevronDown className="w-3 h-3 shrink-0 tui-activity-chev" style={{ transform: open ? 'rotate(180deg)' : undefined }} />
      </button>
      {open && (
        <div className="tui-activity-list">
          {receipts.map((r) => <ReceiptRow key={r.id} receipt={r} />)}
        </div>
      )}
    </div>
  )
}

// The working mark: three accent circles that gather into one, spread
// apart, swell and shrink out of step with each other while the group
// slowly turns. All CSS; holds still under reduced motion.
function TuiDots() {
  return (
    <span className="tui-dots" aria-hidden="true">
      <span /><span /><span />
    </span>
  )
}

// Seconds since Tui started on this, shown from 3s on so a quick answer
// never flashes a counter.
function TuiElapsed() {
  const [start] = useState(() => Date.now())
  const [now, setNow] = useState(start)
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const secs = Math.floor((now - start) / 1000)
  if (secs < 3) return null
  return <span className="tui-activity-time">{secs}s</span>
}

// One finished step, in the opened list.
function ReceiptRow({ receipt }: { receipt: Receipt }) {
  const running = receipt.state === 'running'
  const colour =
    receipt.state === 'failed' ? 'var(--danger)'
    : receipt.state === 'done' ? 'var(--text-tertiary)'
    : 'var(--accent)'

  return (
    <div className="flex items-center gap-2 text-xs tui-receipt-row" style={{ color: colour }}>
      {running && receipt.name === 'web_search' ? (
        // A lens that circles while a sonar ring pulses out from behind it.
        <span className="tui-search-icon" aria-hidden="true">
          <span className="tui-search-ring" />
          <Search className="w-3 h-3 tui-search-orbit" />
        </span>
      ) : running ? (
        <span className="tui-run-dot" aria-hidden="true" />
      ) : receipt.state === 'failed' ? (
        <AlertTriangle className="w-3 h-3 shrink-0" />
      ) : (
        <Check className="w-3 h-3 shrink-0 tui-check-pop" />
      )}
      <span className={`truncate${running ? ' tui-live-label' : ''}`} data-text={running ? receipt.label : undefined}>{receipt.label}</span>
      {receipt.detail && (
        <span className="truncate" style={{ color: 'var(--text-tertiary)', opacity: 0.75 }}>
          · {receipt.detail}
        </span>
      )}
    </div>
  )
}


// ── Files ───────────────────────────────────────────────────────────────

function KindIcon({ kind, className }: { kind: AttachmentKind; className?: string }) {
  if (kind === 'video') return <Play className={className} />
  if (kind === 'image') return <ImageIcon className={className} />
  return <FileText className={className} />
}

function uploadLine(it: Staged) {
  if (it.status === 'failed') return it.error || 'Upload failed'
  if (it.status === 'ready' && it.serverFrames) return 'Reading frames...'
  if (it.status === 'ready') return `${formatBytes(it.size)} · uploaded`
  if (it.status === 'registering') return 'Starting...'
  return `Uploading ${Math.round(it.progress * 100)}%`
}

// One file waiting in the composer: its picture, name, upload progress and a
// way to take it back out.
function StagedChip({ item, onRemove }: { item: Staged; onRemove: () => void }) {
  return (
    <div className="tui-chip" data-failed={item.status === 'failed' ? '' : undefined}>
      <div className="tui-chip-thumb">
        {item.thumb
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={item.thumb} alt="" />
          : <KindIcon kind={item.kind} className="w-4 h-4" />}
        {item.status !== 'ready' && item.status !== 'failed' && (
          <span className="tui-progress"><span style={{ width: `${Math.max(4, item.progress * 100)}%` }} /></span>
        )}
      </div>
      <div className="tui-chip-text">
        <span className="tui-chip-name" title={item.name}>{item.name}</span>
        <span className="tui-chip-sub" style={item.status === 'failed' ? { color: 'var(--danger)' } : undefined}>
          {item.kind === 'video' && item.duration ? `${formatDuration(item.duration)} · ` : ''}{uploadLine(item)}
        </span>
      </div>
      <button type="button" className="tui-chip-x" onClick={onRemove} aria-label={`Remove ${item.name}`}>
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  )
}

// A file in the thread, above the message it came with. While its upload is
// still going in this tab, the bar shows how far.
function SentFile({ file }: { file: MsgFile }) {
  const live = file.localId ? getStaged(file.localId) : undefined
  const thumb = live?.thumb ?? file.thumb
  const uploading = live && live.status !== 'ready' && live.status !== 'failed'
  return (
    <div className="tui-file" title={file.name}>
      {thumb ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={thumb} alt={file.name} />
      ) : (
        <>
          <KindIcon kind={file.kind} className="w-5 h-5" />
          <span className="tui-file-name">{file.name}</span>
        </>
      )}
      {file.kind === 'video' && (
        <span className="tui-file-badge"><Play className="w-2.5 h-2.5" fill="currentColor" />{file.duration ? formatDuration(file.duration) : ''}</span>
      )}
      {uploading && <span className="tui-progress"><span style={{ width: `${Math.max(4, live.progress * 100)}%` }} /></span>}
      {live?.status === 'failed' && (
        <span className="tui-file-badge" style={{ background: 'var(--danger)' }}><AlertTriangle className="w-2.5 h-2.5" />failed</span>
      )}
    </div>
  )
}
