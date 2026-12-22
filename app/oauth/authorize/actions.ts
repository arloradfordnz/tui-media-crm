'use server'

import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { getAuthUser } from '@/lib/supabase-admin'
import { originOf, resourceFor } from '@/lib/mcp/config'
import { createAuthCode } from '@/lib/mcp/oauth'
import { validateAuthRequest } from './validate'

function backTo(redirectUri: string, params: Record<string, string>): never {
  const u = new URL(redirectUri)
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v)
  redirect(u.toString())
}

/** Approve or deny. Re-checks the session and the whole request: the form's hidden fields are not trusted. */
export async function decide(formData: FormData) {
  const params = Object.fromEntries([...formData.entries()].filter(([, v]) => typeof v === 'string')) as Record<string, string>
  const v = await validateAuthRequest(params)
  if (!v.ok) redirect(`/oauth/authorize/error?m=${encodeURIComponent(v.message)}`)

  const h = await headers()
  const origin = originOf(new Request('http://x', { headers: h }))
  const user = await getAuthUser() // verified admin or null: a client-portal account cannot approve
  if (!user) redirect('/login')

  if (params.decision !== 'approve') backTo(v.req.redirectUri, { error: 'access_denied', state: v.req.state, iss: origin })

  const code = await createAuthCode({ clientId: v.req.clientId, userId: user.id, redirectUri: v.req.redirectUri, codeChallenge: v.req.codeChallenge, resource: resourceFor(origin) })
  if (!code) backTo(v.req.redirectUri, { error: 'server_error', state: v.req.state, iss: origin })
  backTo(v.req.redirectUri, { code: code!, state: v.req.state, iss: origin })
}
