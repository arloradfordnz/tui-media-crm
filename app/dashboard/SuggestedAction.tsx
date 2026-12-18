'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { runEmailAction, undoEmailAction } from '@/app/actions/client-emails'

/** The one-tap action on a Your week row, suggested from a client email
 *  (lib/email-actions.ts). It takes the place of the row's usual controls
 *  (snooze, done, Open client): one button that does the thing. What it will
 *  do is written under the sentence by the row itself. Once used it says so,
 *  with View and Undo. */
export default function SuggestedAction({
  emailId,
  label,
  doneLabel,
  href,
  done: initiallyDone,
}: {
  emailId: string
  label: string
  doneLabel: string
  href: string
  done: boolean
}) {
  const [done, setDone] = useState(initiallyDone)
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  const call = (fn: typeof runEmailAction, next: boolean) => {
    setError(null)
    startTransition(async () => {
      const res = await fn(emailId)
      if (res.ok) setDone(next)
      else setError(res.error ?? 'That did not work')
    })
  }

  return (
    <div className="suggest">
      {done ? (
        <>
          <span className="suggest-done">{doneLabel}</span>
          <Link href={href} className="suggest-link">View</Link>
          <button type="button" className="suggest-link" onClick={() => call(undoEmailAction, false)} disabled={pending}>
            Undo
          </button>
        </>
      ) : (
        <button type="button" className="btn-ghost suggest-btn" onClick={() => call(runEmailAction, true)} disabled={pending}>
          {pending ? 'Working…' : label}
        </button>
      )}
      {error && <span className="suggest-error">{error}</span>}
    </div>
  )
}
