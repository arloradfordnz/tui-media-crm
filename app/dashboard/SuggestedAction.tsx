'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { Check, Sparkles, Undo2 } from 'lucide-react'
import { runEmailAction, undoEmailAction } from '@/app/actions/client-emails'

/** The one-tap action on a Your week row, suggested from a client email
 *  (lib/email-actions.ts): "Add shoot to calendar" with what it will add
 *  written beside it, so the tap is never a surprise. Once used it says what
 *  happened, links to it, and offers Undo. */
export default function SuggestedAction({
  emailId,
  label,
  detail,
  doneLabel,
  href,
  done: initiallyDone,
}: {
  emailId: string
  label: string
  detail: string
  doneLabel: string
  href: string
  done: boolean
}) {
  const [done, setDone] = useState(initiallyDone)
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  const run = () => {
    setError(null)
    startTransition(async () => {
      const res = await runEmailAction(emailId)
      if (res.ok) {
        setDone(true)
      } else {
        setError(res.error ?? 'That did not work')
      }
    })
  }

  const undo = () => {
    setError(null)
    startTransition(async () => {
      const res = await undoEmailAction(emailId)
      if (res.ok) setDone(false)
      else setError(res.error ?? 'Could not undo')
    })
  }

  if (done) {
    return (
      <div className="suggest suggest-is-done">
        <span className="suggest-done">
          <Check className="w-3.5 h-3.5" aria-hidden="true" />
          {doneLabel}
        </span>
        <span className="suggest-detail">{detail}</span>
        <Link href={href} className="suggest-link">View</Link>
        <button type="button" className="suggest-link" onClick={undo} disabled={pending}>
          <Undo2 className="w-3 h-3" aria-hidden="true" /> Undo
        </button>
        {error && <span className="suggest-error">{error}</span>}
      </div>
    )
  }

  return (
    <div className="suggest">
      <button type="button" className="suggest-btn" onClick={run} disabled={pending} title={detail}>
        <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
        {pending ? 'Working…' : label}
      </button>
      <span className="suggest-detail">{detail}</span>
      {error && <span className="suggest-error">{error}</span>}
    </div>
  )
}
