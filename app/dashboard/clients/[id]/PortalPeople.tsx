'use client'

import { useState, useTransition } from 'react'
import { Plus, Send, Trash2 } from 'lucide-react'
import { addPortalPerson, resendPortalPersonInvite, removePortalPerson, type PortalPerson } from '@/app/actions/portal-people'
import { useToast } from '@/components/Toast'
import ConfirmSheet, { type ConfirmSpec } from '@/components/ConfirmSheet'
import Field from '@/components/Field'
import { timeAgo } from '@/lib/format'

// Everyone besides the main contact who can open this client's portal. Each
// has their own login, sees and does everything the main contact can (watch,
// download, approve, ask for revisions, sign), and is sent the same emails.
//
// It sits inside the Details form, under the main contact, so it is not a
// <form> of its own: adding is a button, and Enter in its fields adds the
// person instead of submitting the client's details.
export default function PortalPeople({ clientId, clientName, people }: { clientId: string; clientName: string; people: PortalPerson[] }) {
  const toast = useToast()
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const [busyId, setBusyId] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<ConfirmSpec | null>(null)

  function add() {
    if (pending) return
    start(async () => {
      const res = await addPortalPerson(clientId, name, email)
      if (!res.ok) { setError(res.error); return }
      setError(null)
      setName('')
      setEmail('')
      setAdding(false)
      toast({ tone: 'success', title: `Invite sent to ${res.email}` })
    })
  }

  function onKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key !== 'Enter') return
    e.preventDefault()
    add()
  }

  async function resend(p: PortalPerson) {
    setBusyId(p.userId)
    const res = await resendPortalPersonInvite(clientId, p.userId)
    setBusyId(null)
    if (res.ok) toast({ tone: 'success', title: `Invite sent again to ${res.email}` })
    else toast({ tone: 'error', title: `Couldn't send to ${p.name}`, detail: res.error })
  }

  function remove(p: PortalPerson) {
    setConfirm({
      title: `Remove ${p.name}?`,
      body: `Their login is deleted, they stop getting ${clientName}'s emails and can no longer open the portal. Changes they asked for stay in the revision history.`,
      confirmLabel: 'Remove',
      destructive: true,
      onConfirm: async () => {
        setBusyId(p.userId)
        const res = await removePortalPerson(clientId, p.userId)
        setBusyId(null)
        if (!res.ok) toast({ tone: 'error', title: `Couldn't remove ${p.name}`, detail: res.error })
      },
    })
  }

  return (
    <div className="sm:col-span-2 portal-people-field">
      <div className="portal-people-head">
        <div className="min-w-0">
          <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>Other people</p>
          <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
            Same access as the main contact, with their own login, and the same emails.
          </p>
        </div>
        {!adding && (
          <button type="button" className="btn-icon portal-people-add" onClick={() => setAdding(true)} aria-label="Add a person">
            <Plus className="w-4 h-4" />
          </button>
        )}
      </div>

      {people.length > 0 && (
        <ul className="portal-people">
          {people.map((p) => (
            <li key={p.userId} className="portal-person" style={busyId === p.userId ? { opacity: 0.5 } : undefined}>
              <div className="min-w-0">
                <p className="text-sm font-medium truncate" style={{ color: 'var(--text-primary)' }}>{p.name}</p>
                <p className="text-xs truncate" style={{ color: 'var(--text-tertiary)' }}>
                  {p.email} · {p.lastSignInAt ? `Last in ${timeAgo(p.lastSignInAt)}` : 'Not signed in yet'}
                </p>
              </div>
              <div className="portal-person-actions">
                {!p.lastSignInAt && (
                  <button type="button" className="btn-ghost btn-sm" disabled={busyId !== null} onClick={() => resend(p)}>
                    <Send className="w-3.5 h-3.5" /> Resend
                  </button>
                )}
                <button type="button" className="btn-icon" disabled={busyId !== null} onClick={() => remove(p)} aria-label={`Remove ${p.name}`}>
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {adding && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Name">
              <input className="field-input" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={onKey} autoFocus />
            </Field>
            <Field label="Email">
              <input className="field-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={onKey} />
            </Field>
          </div>
          {error && <p className="text-sm" style={{ color: 'var(--danger)' }}>{error}</p>}
          <div className="flex gap-2">
            <button type="button" className="btn-primary btn-sm" disabled={pending} onClick={add}>{pending ? 'Sending…' : 'Send invite'}</button>
            <button type="button" className="btn-ghost btn-sm" onClick={() => { setAdding(false); setError(null) }}>Cancel</button>
          </div>
        </div>
      )}

      <ConfirmSheet spec={confirm} onClose={() => setConfirm(null)} />
    </div>
  )
}
