'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import LocationInput from '@/components/LocationInput'
import { answerShoot, locateShoot } from '@/app/actions/shoots'
import { putAwayAttention } from '@/app/actions/client-emails'
import type { ShootCheck, ShootOutcome } from '@/lib/shoot-check'

type Step = 'outcome' | 'location' | 'done' | 'missed'

/** A shoot that should be over, on Your week. Asks whether it happened, then
 *  where it was if the CRM has no address (lib/shoot-check.ts). The whole row
 *  lives here because the question changes in place: the page is not refreshed
 *  between the two. */
export default function ShootCheckRow({ shoot, meta }: { shoot: ShootCheck; meta?: string }) {
  const [step, setStep] = useState<Step>(shoot.ask)
  // Whether Undo has an answer from this visit to take back.
  const [answered, setAnswered] = useState(false)
  const [saved, setSaved] = useState('Logged')
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  const name = shoot.clientName ? `the ${shoot.clientName} shoot` : `“${shoot.title}”`
  const sentence = step === 'outcome' ? `Did ${name} happen?`
    : step === 'location' ? `Where was ${name}?`
    : `${name.charAt(0).toUpperCase()}${name.slice(1)}${step === 'missed' ? ' didn’t happen' : ''}`

  const run = (fn: () => Promise<{ error?: string }>, then: () => void) => {
    setError(null)
    startTransition(async () => {
      try {
        const res = await fn()
        if (res.error) setError(res.error)
        else then()
      } catch {
        setError('That did not save. Try again.')
      }
    })
  }

  const answer = (outcome: ShootOutcome) => run(() => answerShoot(shoot.eventId, outcome), () => {
    setAnswered(true)
    setSaved('Logged')
    setStep(outcome === 'missed' ? 'missed' : shoot.hasLocation ? 'done' : 'location')
  })
  const undo = () => run(() => answerShoot(shoot.eventId, null), () => { setAnswered(false); setStep('outcome') })
  const skip = () => run(
    async () => (await putAwayAttention(`shoot-location:${shoot.eventId}@${shoot.day}`)).ok ? {} : { error: 'That did not save. Try again.' },
    () => { setSaved('Logged, no location'); setStep('done') },
  )

  return (
    <div className="attention-row">
      <span className={`attention-dot attention-${step === 'done' || step === 'missed' ? 'watch' : 'due'}`} aria-hidden="true" />
      <div className="attention-body">
        <span className="attention-sentence">{sentence}</span>
        {meta && <span className="attention-meta">{meta}</span>}
        {step === 'location' && (
          <div className="shoot-where">
            <LocationInput
              placeholder="Address or place"
              disabled={pending}
              onPick={(pick, token) => run(() => locateShoot(shoot.eventId, pick, token), () => { setSaved('Location saved'); setStep('done') })}
            />
          </div>
        )}
      </div>
      <div className="attention-actions">
        <div className="suggest">
          {step === 'outcome' && (
            <>
              <button type="button" className="btn-ghost suggest-btn" disabled={pending} onClick={() => answer('happened')}>Yes</button>
              <button type="button" className="btn-ghost suggest-btn" disabled={pending} onClick={() => answer('missed')}>No</button>
            </>
          )}
          {step === 'location' && (
            <button type="button" className="suggest-link" disabled={pending} onClick={skip}>{pending ? 'Saving…' : 'Skip'}</button>
          )}
          {step === 'done' && <span className="suggest-done">{saved}</span>}
          {step === 'missed' && shoot.jobId && (
            <Link href={`/dashboard/jobs/${shoot.jobId}`} className="suggest-link">Pick a new date</Link>
          )}
          {step !== 'outcome' && answered && (
            <button type="button" className="suggest-link" disabled={pending} onClick={undo}>Undo</button>
          )}
          {error && <span className="suggest-error">{error}</span>}
        </div>
      </div>
    </div>
  )
}
