import { redirect } from 'next/navigation'
import { getVerifiedUser } from '@/lib/supabase'
import { decide } from './actions'
import { validateAuthRequest } from './validate'

// Consent screen for the Claude connector. Only a signed-in admin (Arlo's own
// CRM account) gets past this; everyone else is sent to the sign-in page or
// told no. Nothing here issues a token: approving only mints a single-use,
// PKCE-bound code that the client trades at /oauth/token.
export const dynamic = 'force-dynamic'

const FIELDS = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource'] as const

export default async function Authorize({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams
  const v = await validateAuthRequest(params)
  if (!v.ok) redirect(`/oauth/authorize/error?m=${encodeURIComponent(v.message)}`)

  const user = await getVerifiedUser()
  if (!user) {
    const qs = new URLSearchParams()
    for (const f of FIELDS) { const x = params[f]; if (typeof x === 'string') qs.set(f, x) }
    redirect(`/login?next=${encodeURIComponent(`/oauth/authorize?${qs}`)}`)
  }
  const isOwner = user.app_metadata?.role === 'admin'
  const host = new URL(v.req.redirectUri).host

  return (
    <div className="min-h-screen flex items-center justify-center px-6" style={{ background: 'var(--bg-base)' }}>
      <div className="w-full max-w-md card p-6">
        <h1 className="text-xl font-semibold mb-2" style={{ color: 'var(--text-primary)' }}>Connect {v.req.clientName} to your CRM?</h1>
        {!isOwner ? (
          <div className="alert alert-danger">Only the CRM owner can authorise connectors. You are signed in as {user.email}.</div>
        ) : (
          <>
            <p className="text-sm mb-4" style={{ color: 'var(--text-secondary)' }}>
              Signed in as {user.email}. Approving lets <strong>{v.req.clientName}</strong> ({host}) act as you in the CRM:
            </p>
            <ul className="text-sm mb-4 list-disc pl-5 space-y-1" style={{ color: 'var(--text-secondary)' }}>
              <li>Read clients, leads, jobs and events</li>
              <li>Create and change events, jobs, clients and leads (events sync to your Google calendar)</li>
              <li>Send email to a client only through tools named &ldquo;sends to client&rdquo;</li>
              <li>Cannot delete clients or jobs</li>
            </ul>
            <p className="text-xs mb-5" style={{ color: 'var(--text-tertiary)' }}>Everything it does is logged in the mcp_tool_calls table. You can revoke access at any time in the database.</p>
            <form action={decide} className="flex gap-3">
              {FIELDS.map((f) => { const x = params[f]; return typeof x === 'string' ? <input key={f} type="hidden" name={f} value={x} /> : null })}
              <button type="submit" name="decision" value="approve" className="btn-primary flex-1">Approve</button>
              <button type="submit" name="decision" value="deny" className="btn-secondary flex-1">Deny</button>
            </form>
          </>
        )}
      </div>
    </div>
  )
}
