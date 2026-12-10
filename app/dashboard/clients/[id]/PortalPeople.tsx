'use client'

import { useState, useTransition } from 'react'
import { UserPlus, Send, Trash2 } from 'lucide-react'
import { addPortalPerson, resendPortalPersonInvite, removePortalPerson, type PortalPerson } from '@/app/actions/portal-people'
import { useToast } from '@/components/Toast'
import ConfirmSheet, { type ConfirmSpec } from '@/components/ConfirmSheet'
import Field from '@/components/Field'
import { timeAgo } from '@/lib/format'

// Everyone besides the main contact who can open this client's portal: watch,
// download and ask for revisions on the same work, under their own login.
export default function PortalPeople({ clientId, clientName, people }: { clientId: string; clientName: string; people: PortalPerson[] }) {
  const toast = useToast()
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, start] = useTransition()
  const [busyId, setBusyId] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<ConfirmSpec | null>(null)

  function add(e: React.FormEvent) {
    e.preventDefault()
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
      body: `Their login is deleted and they can no longer open the ${clientName} portal. Changes they asked for stay in the revision history.`,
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
    <div className="card">
      <div className="flex items-center justify-between gap-3 mb-1">
        <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>Portal people</h3>
        {!adding && (
          <button type="button" className="btn-secondary btn-sm" onClick={() => setAdding(true)}>
            <UserPlus className="w-3.5 h-3.5" /> Add person
          </button>
        )}
      </div>
      <p className="text-xs mb-4" style={{ color: 'var(--text-tertiary)' }}>
        Others at {clientName} who can watch, download and ask for changes, with their own login. The main contact is sent theirs from the button at the top.
      </p>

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
        <form onSubmit={add} className="space-y-3 mt-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Name">
              <input className="field-input" value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
            </Field>
            <Field label="Email">
              <input className="field-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </Field>
          </div>
          {error && <p className="text-sm" style={{ color: 'var(--danger)' }}>{error}</p>}
          <div className="flex gap-2">
            <button type="submit" className="btn-primary btn-sm" disabled={pending}>{pending ? 'Sending…' : 'Send invite'}</button>
            <button type="button" className="btn-ghost btn-sm" onClick={() => { setAdding(false); setError(null) }}>Cancel</button>
          </div>
        </form>
      )}

      {people.length === 0 && !adding && (
        <p className="text-sm" style={{ color: 'var(--text-tertiary)' }}>Nobody else yet.</p>
      )}

      <ConfirmSheet spec={confirm} onClose={() => setConfirm(null)} />
    </div>
  )
}
