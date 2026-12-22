import { getClient, validChallenge } from '@/lib/mcp/oauth'
import { isAllowedRedirectUri } from '@/lib/mcp/redirect'

export type AuthRequest = {
  clientId: string
  clientName: string
  redirectUri: string
  codeChallenge: string
  state: string
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? ''

/**
 * Everything about an authorisation request that must hold before a person is
 * asked to approve it, and again when they do. A request that fails here is
 * shown as an error page and never redirected anywhere: the redirect URI is
 * not yet known to be safe.
 */
export async function validateAuthRequest(p: Record<string, string | string[] | undefined>): Promise<{ ok: true; req: AuthRequest } | { ok: false; message: string }> {
  const client = await getClient(one(p.client_id))
  if (!client) return { ok: false, message: 'Unknown client. Remove the connector in Claude and add it again.' }
  const redirectUri = one(p.redirect_uri)
  if (!client.redirect_uris.includes(redirectUri) || !isAllowedRedirectUri(redirectUri)) return { ok: false, message: 'The redirect address is not registered for this client.' }
  if (one(p.response_type) !== 'code') return { ok: false, message: 'Only response_type=code is supported.' }
  if (one(p.code_challenge_method) !== 'S256' || !validChallenge(one(p.code_challenge))) return { ok: false, message: 'PKCE with S256 is required.' }
  return { ok: true, req: { clientId: client.client_id, clientName: client.client_name, redirectUri, codeChallenge: one(p.code_challenge), state: one(p.state) } }
}
